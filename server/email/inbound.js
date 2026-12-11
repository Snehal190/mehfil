// Real inbound mail: reads an IMAP inbox (e.g. Gmail) and feeds each new guest
// reply to the engine. Locally it polls on a timer; on Vercel (no background
// timers) it is polled from requests, at most once every IMAP_POLL_SECONDS.
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';

export const imapConfigured = () => Boolean(process.env.IMAP_HOST && (process.env.IMAP_PASS || process.env.SMTP_PASS));

// wanted(envelope) lets the caller skip unrelated mail (newsletters, personal email)
// before it is downloaded: only messages for a running event are read.
export function makeInboxPoller(onMessage, wanted = () => true, since = () => Date.now() - 2 * 86400_000) {
  let busy = null;
  let lastUid = 0;
  let lastRun = 0;
  const every = Number(process.env.IMAP_POLL_SECONDS || 15) * 1000;

  async function run() {
    const client = new ImapFlow({
      host: process.env.IMAP_HOST,
      port: Number(process.env.IMAP_PORT || 993),
      secure: process.env.IMAP_SECURE !== 'false',
      auth: { user: process.env.IMAP_USER || process.env.SMTP_USER, pass: process.env.IMAP_PASS || process.env.SMTP_PASS },
      logger: false,
      connectionTimeout: 8000,
      greetingTimeout: 8000,
      socketTimeout: 20000,
    });
    try {
      await client.connect();
      const lock = await client.getMailboxLock('INBOX');
      try {
        // Read by UID, not by "unseen": Gmail marks mail you send to yourself as read,
        // and the host may open a reply before we poll. Already-processed mail is
        // skipped by Message-ID in the engine, and we never change the inbox's flags.
        const query = lastUid ? { uid: `${lastUid + 1}:*` } : { since: new Date(since() - 86400_000) };
        const uids = ((await client.search(query, { uid: true })) || []).filter((u) => u > lastUid).sort((a, b) => a - b);
        if (!uids.length) return;
        const want = new Map();
        for await (const m of client.fetch(uids, { uid: true, envelope: true }, { uid: true })) {
          const env = m.envelope || {};
          want.set(m.uid, wanted({ subject: env.subject || '', from: env.from?.[0]?.address || '', date: env.date }));
        }
        // Move the bookmark forward only past mail that is fully handled, in order. If a
        // read is cut short (timeout, error), the next poll starts again from the first
        // unhandled message instead of skipping it for good.
        for (const uid of uids) {
          if (!want.get(uid)) { lastUid = uid; continue; }
          const { content } = await client.download(String(uid), undefined, { uid: true });
          const mail = await simpleParser(content);
          const headers = {};
          for (const [k, v] of mail.headers) headers[k] = typeof v === 'object' ? JSON.stringify(v) : String(v);
          await onMessage({
            from: mail.from?.value?.[0]?.address || mail.from?.text || '',
            to: mail.to?.text || '',
            subject: mail.subject || '',
            body: mail.text || '',
            headers,
            messageId: mail.messageId,
            inReplyTo: mail.inReplyTo,
            references: mail.references,
            date: mail.date ? mail.date.getTime() : undefined,
          });
          lastUid = uid;
        }
      } finally {
        lock.release();
      }
      await client.logout();
    } catch (e) {
      console.warn('[imap]', e.message);
      try { await client.logout(); } catch { /* already closed */ }
    }
  }

  // Runs at most once per interval; concurrent callers share the same run.
  return async function poll({ force = false } = {}) {
    if (busy) return busy;
    if (!force && Date.now() - lastRun < every) return;
    lastRun = Date.now();
    busy = run().finally(() => { busy = null; });
    return busy;
  };
}

export function startImapPoller(onMessage, wanted, since) {
  if (!imapConfigured()) return null;
  const poll = makeInboxPoller(onMessage, wanted, since);
  console.log(`[imap] watching ${process.env.IMAP_USER || process.env.SMTP_USER} for replies`);
  poll({ force: true });
  return setInterval(() => poll(), 5000);
}
