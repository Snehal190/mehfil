// Real inbound mail: polls an IMAP inbox (e.g. Gmail) and feeds each new
// message to the engine.
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';

export function startImapPoller(onMessage) {
  if (!process.env.IMAP_HOST || !(process.env.IMAP_PASS || process.env.SMTP_PASS)) return null;
  const every = Number(process.env.IMAP_POLL_SECONDS || 15) * 1000;
  console.log(`[imap] watching ${process.env.IMAP_USER || process.env.SMTP_USER} for replies every ${every / 1000}s`);
  let busy = false;
  let lastUid = 0;
  const poll = async () => {
    if (busy) return;
    busy = true;
    const client = new ImapFlow({
      host: process.env.IMAP_HOST,
      port: Number(process.env.IMAP_PORT || 993),
      secure: process.env.IMAP_SECURE !== 'false',
      auth: { user: process.env.IMAP_USER || process.env.SMTP_USER, pass: process.env.IMAP_PASS || process.env.SMTP_PASS },
      logger: false,
    });
    try {
      await client.connect();
      const lock = await client.getMailboxLock('INBOX');
      try {
        // Read by UID, not by "unseen": Gmail marks mail you send to yourself as read,
        // and the host may open a reply before we poll. Already-processed mail is
        // skipped by Message-ID in the engine, and we never change the inbox's flags.
        const query = lastUid ? { uid: `${lastUid + 1}:*` } : { since: new Date(Date.now() - 2 * 86400_000) };
        const uids = (await client.search(query, { uid: true }) || []).filter((u) => u > lastUid);
        for (const uid of uids) {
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
          lastUid = Math.max(lastUid, uid);
        }
      } finally {
        lock.release();
      }
      await client.logout();
    } catch (e) {
      console.warn('[imap]', e.message);
    } finally {
      busy = false;
    }
  };
  poll();
  return setInterval(poll, every);
}
