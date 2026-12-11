import 'dotenv/config';
import express from 'express';
import multer from 'multer';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { openDb, getDb, J } from './db.js';
import { validateWorkbook } from './validate.js';
import { createEvent, tick, dispatch, handleInbound, advanceEvent, closeEvent, clock, setPaused } from './engine.js';
import { mailMode, verifyMail, ensureMail, mailStatus } from './email/transport.js';
import { startImapPoller, makeInboxPoller, imapConfigured } from './email/inbound.js';
import { parserName } from './parser/index.js';
import { checkGeminiKeys, geminiStatus, geminiConfigured } from './parser/gemini.js';
import { buildWorkbook, sampleGuests } from './template.js';
import { seedSampleIfEmpty } from './sample.js';
import { blobEnabled, pull, push, acquire } from './dbsync.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
// On Vercel only /tmp is writable, and it is wiped when the function goes cold.
const ON_VERCEL = Boolean(process.env.VERCEL);
openDb(process.env.DB_FILE || (ON_VERCEL ? '/tmp/rsvp.db' : path.join(root, 'data/rsvp.db')));

// Provider checks (Resend/SMTP, Gemini) run once per server start; every request waits for them,
// so nothing is ever sent through an unchecked provider.
// Only mail about a running event is read: its [EV-xx] tag in the subject, a reply from
// one of its guests, or a delivery-failure notice.
function wantedMail({ subject, from }) {
  const d = getDb();
  const running = d.prepare(`SELECT id, event_code FROM events WHERE status = 'running'`).all();
  if (!running.length) return false;
  if (/mailer-daemon|postmaster/i.test(from)) return true;
  if (running.some((e) => e.event_code && subject.includes(`[${e.event_code}]`))) return true;
  return Boolean(d.prepare(`SELECT 1 FROM guests g JOIN events e ON e.id = g.event_id WHERE e.status = 'running' AND g.email = ?`).get(String(from).toLowerCase()));
}
const onMail = (m) => handleInbound(m).then(() => dispatch());
// Only look at mail from the day before the earliest running event started.
const mailSince = () => getDb().prepare(`SELECT MIN(started_at) AS t FROM events WHERE status = 'running'`).get().t || Date.now();
const pollInbox = makeInboxPoller(onMail, wantedMail, mailSince);

const mailReady = verifyMail().then((s) => {
  console.log(`[mail] sending via ${s.mode}${s.testRecipient && s.mode !== 'mock' ? ` (test mode: every email goes to ${s.testRecipient})` : ''}` +
    ` | resend: ${s.resend.status}${s.resend.detail ? ' - ' + s.resend.detail : ''} | smtp: ${s.smtp.status}${s.smtp.detail ? ' - ' + s.smtp.detail : ''}`);
  if (s.smtp.status === 'ok' && !ON_VERCEL) startImapPoller(onMail, wantedMail, mailSince);
  if (geminiConfigured()) return checkGeminiKeys({ force: true }).then((g) => console.log('[gemini] key check:', g.keys.map((k) => `${k.key}: ${k.status}`).join(', ')));
}).catch((e) => console.error('[startup]', e));
// The sample event doesn't depend on the checks above, so pages never wait for them.
// On Vercel, load the shared database first; seed the sample only if none exists yet.
const ready = (async () => {
  const hadShared = await pull().catch((e) => { console.error('[dbsync] first load failed:', e.message); return true; });
  const seeded = await seedSampleIfEmpty();
  if (blobEnabled() && (seeded || !hadShared)) await push({ force: true });
})().catch((e) => console.error('[startup]', e));

const app = express();
app.use(express.json({ limit: '1mb' }));
// Serverless has no background timer, so the scheduler also runs on every API request
// (the open dashboard polls every 1.5 s, which keeps reminders and follow-ups moving).
app.use(async (req, res, next) => {
  await ready;
  if (!(req.path.startsWith('/api/') || req.path.startsWith('/rsvp/'))) return next();

  // Vercel: one request at a time per copy, starting from the latest shared database,
  // and saving it back before the response is sent.
  let release = () => {};
  if (blobEnabled()) {
    release = await acquire();
    try { await pull(); } catch (e) { console.error('[dbsync] load failed:', e.message); }
    const end = res.end.bind(res);
    let ended = false;
    res.end = (...args) => {
      if (ended) return res;
      ended = true;
      push().catch((e) => console.error('[dbsync] save failed:', e.message)).finally(() => { end(...args); release(); });
      return res;
    };
  }
  try {
    // The guest reply page only needs to read its invitation: keep it instant.
    const light = req.method === 'GET' && (req.path.startsWith('/api/rsvp/') || req.path === '/api/config');
    if (!light) {
      try { tick(); } catch (e) { console.error('[tick]', e); }
      // Send queued email once a provider is signed in (retrying the sign-in if needed).
      await ensureMail();
      if (mailMode() !== 'pending') await dispatch();
      // Vercel has no background timer: read guest replies from the inbox on every visit
      // (any page, the heartbeat, uploads, replies), throttled to once every IMAP_POLL_SECONDS.
      // Reading doesn't depend on the sending check: a slow SMTP sign-in mustn't hide replies.
      if (ON_VERCEL && imapConfigured()) await pollInbox();
    }
  } catch (e) {
    console.error('[request]', e);
  }
  next();
});
app.use(express.static(path.join(root, 'public')));
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });
const demoControls = () => mailMode() === 'mock' || process.env.DEMO_CONTROLS === 'true';

app.get('/api/config', (_req, res) => {
  res.json({
    mailMode: mailMode(),
    mail: mailStatus(),
    parser: parserName(),
    ai: geminiConfigured() ? geminiStatus() : null,
    defaultMinuteMs: Number(process.env.MINUTE_MS || 60000),
    demoControls: demoControls(),
    now: clock.now(),
  });
});

// Key health check: a free metadata call per key. Real calls only use keys that pass.
app.post('/api/ai/test', async (_req, res) => {
  if (!geminiConfigured()) return res.json({ configured: false });
  res.json({ configured: true, ...(await checkGeminiKeys({ force: true })) });
});

app.post('/api/upload', upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ status: 'rejected', errors: ['No file was uploaded.'], warnings: [] });
  const v = await validateWorkbook(req.file.buffer, req.file.originalname);
  const r = createEvent(v, req.file.originalname, { minuteMs: req.body.minuteMs });
  await mailReady; // invitations go out with the checked provider
  await dispatch(); // serverless can freeze after the response, so send first
  res.status(v.ok ? 201 : 422).json({
    ...r,
    errors: v.errors,
    warnings: v.warnings,
    // V5 — if we can't email the host, the screen is the only place to say so.
    hostEmailUsable: v.hostEmailUsable,
  });
});

function summarize(e, d) {
  const guests = d.prepare('SELECT * FROM guests WHERE event_id = ? ORDER BY row_order').all(e.id);
  const tally = { invited: guests.length, attending: 0, declined: 0, unclear: 0, pending: 0, seatsWanted: 0,
    finalSeats: guests.reduce((s, g) => s + (g.final_status === 'ATTENDING' ? g.final_count : 0), 0) };
  for (const g of guests) {
    if (g.state === 'attending') { tally.attending++; tally.seatsWanted += g.party_size; }
    else if (g.state === 'declined') tally.declined++;
    else if (g.state === 'unclear') tally.unclear++;
    else tally.pending++;
  }
  return { ...e, errors: J.parse(e.errors, []), warnings: J.parse(e.warnings, []), host_notes: J.parse(e.host_notes, []), tally, guests };
}

app.get('/api/events', (_req, res) => {
  const d = getDb();
  // Rejected uploads are shown once on the upload screen (and emailed to the host),
  // not kept as gatherings on the dashboard.
  const events = d.prepare(`SELECT * FROM events WHERE status != 'rejected' ORDER BY id DESC LIMIT 50`).all();
  res.json(events.map((e) => { const s = summarize(e, d); delete s.guests; delete s.report; return s; }));
});

app.get('/api/events/:id', (req, res) => {
  const d = getDb();
  const e = d.prepare('SELECT * FROM events WHERE id = ?').get(req.params.id);
  if (!e) return res.status(404).json({ error: 'Not found' });
  const s = summarize(e, d);
  s.messages = d.prepare('SELECT * FROM messages WHERE event_id = ? ORDER BY id').all(e.id)
    .map((m) => ({ ...m, parsed: J.parse(m.parsed, null) }));
  // The guest's latest reply and how it was read, so the dashboard can say *why* someone is unclear.
  const lastReply = {};
  for (const m of s.messages) if (m.direction === 'in' && m.kind === 'reply' && m.parsed) lastReply[m.guest_id] = { text: m.parsed.text, reason: m.parsed.reason, attendance: m.parsed.attendance, at: m.created_at };
  s.guests = s.guests.map((g) => ({ ...g, dietary: J.parse(g.dietary, []), notes: J.parse(g.notes, []), last_reply: lastReply[g.id] || null }));
  s.now = clock.now();
  res.json(s);
});

app.post('/api/events/:id/advance', (req, res) => {
  if (!demoControls()) return res.status(403).json({ error: 'Demo controls are off' });
  const ok = advanceEvent(Number(req.params.id), Number(req.body.minutes || 0));
  tick(); dispatch();
  res.json({ ok });
});

// Kill switch: pause or resume every email for one event.
app.post('/api/events/:id/pause', (req, res) => {
  setPaused(Number(req.params.id), req.body?.paused !== false);
  if (req.body?.paused === false) dispatch();
  res.json({ ok: true, paused: req.body?.paused !== false });
});

app.post('/api/events/:id/close-now', (req, res) => {
  if (!demoControls()) return res.status(403).json({ error: 'Demo controls are off' });
  const r = closeEvent(Number(req.params.id));
  dispatch();
  res.json({ ok: Boolean(r), ...r });
});

// Inbound replies: the Mail Simulator posts here in mock mode. With real mail,
// either IMAP polling is used, or a provider webhook posts here with INBOUND_TOKEN.
app.post('/api/inbound', async (req, res) => {
  const token = process.env.INBOUND_TOKEN;
  if (mailMode() !== 'mock' && (!token || req.get('x-inbound-token') !== token)) return res.status(403).json({ error: 'Forbidden' });
  const { from, subject, body, inReplyTo, references, headers, messageId } = req.body || {};
  if (!from) return res.status(400).json({ error: '"from" is required' });
  try {
    const r = await handleInbound({ from, subject, body, inReplyTo, references, headers, messageId: messageId || `<in.${Date.now()}.${Math.random().toString(36).slice(2)}@guest>` });
    dispatch();
    res.json(r);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/template', async (_req, res) => {
  res.setHeader('Content-Disposition', 'attachment; filename="guest_template.xlsx"');
  res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(await buildWorkbook());
});

app.get('/api/sample', async (req, res) => {
  const cap = Number(req.query.capacity || 12);
  const n = Math.min(Number(req.query.guests || 20), 120);
  res.setHeader('Content-Disposition', `attachment; filename="demo_${n}_guests.xlsx"`);
  res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    .send(await buildWorkbook({ guests: sampleGuests(n), event: ['EV-01', 'Annual Client Dinner', cap, 'host@example.com', 15, 45] }));
});

// Preview any guest email design in the browser, e.g. /preview/invite, /preview/clarify
app.get('/preview/:kind', async (req, res) => {
  const T = await import('./email/templates.js');
  const e = { event_code: 'EV-01', name: 'Mehfil Test Dinner' };
  const g = { guest_code: 'G001', name: 'Neha Joshi', rsvp_token: 'preview' };
  const make = { invite: () => T.inviteEmail(e, g, Date.now() + 3600e3), clarify: () => T.clarifyEmail(e, g, 'attendance'), howmany: () => T.clarifyEmail(e, g, 'party_size'),
    reminder: () => T.reminderEmail(e, g, 1), nudge: () => T.reminderEmail(e, g, 1, { unclear: true }), thanks: () => T.ackEmail(e, g, 2), waitlist: () => T.waitlistEmail(e, g, 2) }[req.params.kind];
  if (!make) return res.status(404).send('Try /preview/invite, clarify, howmany, reminder, nudge, thanks or waitlist');
  res.type('html').send(make().html);
});

// ---------- Personal RSVP page (linked from every guest email) ----------
const guestByToken = (token) => getDb().prepare(`SELECT g.*, e.name AS event_name, e.event_code, e.status AS event_status, e.closes_at, e.capacity AS event_capacity FROM guests g JOIN events e ON e.id = g.event_id WHERE g.rsvp_token = ?`).get(String(token || ''));

app.get('/rsvp/:token', (_req, res) => res.sendFile(path.join(root, 'public/rsvp.html')));

app.get('/api/rsvp/:token', (req, res) => {
  const g = guestByToken(req.params.token);
  if (!g) return res.status(404).json({ error: 'This invitation link is not valid.' });
  res.json({ firstName: (g.name || '').split(' ')[0], eventName: g.event_name || g.event_code, open: g.event_status === 'running', closesAt: g.closes_at, state: g.state, partySize: g.party_size, awaiting: g.awaiting_clarify ? g.clarify_reason : null });
});

app.post('/api/rsvp/:token', async (req, res) => {
  const g = guestByToken(req.params.token);
  if (!g) return res.status(404).json({ error: 'This invitation link is not valid.' });
  const text = String(req.body?.text || '').slice(0, 2000);
  if (!text.trim()) return res.status(400).json({ error: 'Please write a few words first.' });
  if (g.event_status !== 'running') return res.json({ kind: 'late', message: 'RSVPs for this event have closed. Please get in touch with your host directly.' });
  await mailReady;
  const r = await handleInbound({ from: g.email, subject: `[${g.event_code}] [${g.guest_code}] RSVP page`, body: text, guestId: g.id, messageId: `<rsvp.${Date.now()}.${Math.random().toString(36).slice(2)}@mehfil>` });
  await dispatch();
  const a = r.outcome?.action;
  const msg = {
    attending: !g.vip && r.outcome?.party_size > (g.event_capacity || Infinity)
      ? `Thank you! We've noted all ${r.outcome.party_size} of you, but the venue has ${g.event_capacity} seats, so we can't promise everyone a place. Seats are given when RSVPs close, and we'll let you know clearly.`
      : r.outcome?.party_size > 1 ? `Yay! We've noted all ${r.outcome.party_size} of you. Your seats are confirmed once RSVPs close.` : "Yay! We're so happy you're coming. Your seat is confirmed once RSVPs close.",
    clarify_party_size: "Wonderful, your seat is saved! We'll check back with you soon about whoever else might join you.",
    clarify_attendance: "Thank you for letting us know! Take your time. We'll check back with you soon for a simple yes or no.",
    followup_scheduled: "Thank you! We'll check back with you soon.",
    declined: "We'll miss you! Thank you for letting us know. We won't email you about this again.",
    opted_out: "Understood. We won't email you again.",
    unclear_final: "Thank you. As we couldn't get a clear answer, we won't be able to hold a seat this time.",
    count_guest_only: "Thank you! We've saved a seat for you.",
    kept_previous_answer: 'Thank you for your note. Your earlier answer still stands.',
  }[a] || 'Thank you, we have your reply.';
  res.json({ kind: r.kind, action: a, message: msg, ask: false });
});

app.get(/^\/(?!api).*/, (_req, res) => res.sendFile(path.join(root, 'public/index.html')));

// Scheduler + outbox: state lives in SQLite, so a restart resumes safely (M9).
if (!ON_VERCEL) setInterval(() => { try { tick(); } catch (e) { console.error('[tick]', e); } dispatch(); }, 1000);

const port = Number(process.env.PORT || 3000);
export default app;
if (!ON_VERCEL) app.listen(port, () => {
  console.log(`Mehfil running on http://localhost:${port}  (mail: ${mailMode()}, parser: ${parserName()})`);
  if (!fs.existsSync(path.join(root, '.env'))) console.log('Tip: copy .env.example to .env to configure SMTP/IMAP and the Claude API key.');
});
