// Delivery. The first provider whose check passes is used:
//   resend — Resend's email API (RESEND_API_KEY). Easiest for testing.
//   smtp   — any SMTP server, e.g. Gmail with an App Password (SMTP_HOST + SMTP_PASS).
//   mock   — nothing leaves the machine; emails are only shown in the app.
// Each provider is tested at startup, like the Gemini keys: a provider that
// fails its check is never used, so a bad key means practice mode, not failed sends.
//
// TEST_RECIPIENT: in test mode every email (guest or host) is delivered to this one
// inbox instead, with a line saying who it was really for. The app still records the
// real recipient. Resend's shared test sender (onboarding@resend.dev) can only send
// to the account owner's own address, so this is how a 20-guest demo can be tried.
import nodemailer from 'nodemailer';

let transporter;
let checks = { resend: { status: 'unchecked' }, smtp: { status: 'unchecked' } };

// MAIL_PROVIDER=smtp (or resend) picks one provider even if both are configured.
const provider = () => String(process.env.MAIL_PROVIDER || '').toLowerCase();
const resendConfigured = () => Boolean(process.env.RESEND_API_KEY) && provider() !== 'smtp';
const smtpConfigured = () => Boolean(process.env.SMTP_HOST && process.env.SMTP_PASS) && provider() !== 'resend';
// TEST_RECIPIENT=off (or empty) means real mode: every guest gets their own email.
export const testRecipient = () => {
  const t = (process.env.TEST_RECIPIENT || '').trim().toLowerCase();
  return !t || ['off', 'none', 'false', 'no'].includes(t) ? null : t;
};

// 'pending' whenever a provider is configured but not (yet) signed in: emails are HELD
// in the queue and retried, never thrown away as practice. A slow or failed Gmail
// sign-in on one copy of the site must not lose a guest's email.
// 'mock' (practice mode) only when no email provider is configured at all.
export const mailMode = () => {
  if (checks.resend.status === 'ok') return 'resend';
  if (checks.smtp.status === 'ok') return 'smtp';
  if (resendConfigured() || smtpConfigured()) return 'pending';
  return 'mock';
};
export const mailStatus = () => ({ mode: mailMode(), testRecipient: testRecipient(), resend: checks.resend, smtp: checks.smtp });

// The From line. Resend can't send "from" a gmail.com address, so it has its own
// setting; its shared test sender works without verifying a domain.
export const fromHeader = () => (mailMode() === 'resend' || (resendConfigured() && mailMode() !== 'smtp')
  ? process.env.RESEND_FROM || 'Mehfil <onboarding@resend.dev>'
  : process.env.MAIL_FROM || 'Mehfil <rsvp@mehfil.local>');
export const fromAddress = () => (fromHeader().match(/<([^>]+)>/)?.[1] || fromHeader()).trim().toLowerCase();

async function checkResend() {
  if (!resendConfigured()) return { status: 'off' };
  try {
    const r = await fetch('https://api.resend.com/domains', { headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}` }, signal: AbortSignal.timeout(15_000) });
    if (r.ok) return { status: 'ok', detail: 'Resend key accepted' };
    const body = await r.json().catch(() => ({}));
    // A "sending access" key can't list domains, but it is a valid key.
    if (body?.name === 'restricted_api_key') return { status: 'ok', detail: 'Resend key accepted (sending only)' };
    return { status: 'failed', detail: body?.message || `HTTP ${r.status}` };
  } catch (e) {
    return { status: 'failed', detail: `Network: ${e.message}` };
  }
}

function getTransporter() {
  if (!transporter) {
    transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT || 465),
      secure: process.env.SMTP_SECURE !== 'false',
      auth: { user: process.env.SMTP_USER || fromAddress(), pass: process.env.SMTP_PASS },
    });
  }
  return transporter;
}

async function checkSmtp() {
  if (!smtpConfigured()) return { status: 'off' };
  try {
    await getTransporter().verify();
    return { status: 'ok', detail: `Signed in as ${process.env.SMTP_USER || fromAddress()}` };
  } catch (e) {
    transporter = undefined;
    return { status: 'failed', detail: String(e.response || e.message).split('\n')[0] };
  }
}

let lastCheck = 0;
let checking = null;
export function verifyMail() {
  if (checking) return checking; // one sign-in check at a time
  checking = (async () => {
    checks = { resend: await checkResend(), smtp: await checkSmtp() };
    lastCheck = Date.now();
    return mailStatus();
  })().finally(() => { checking = null; });
  return checking;
}
// While a configured provider isn't signed in, keep retrying: every 15 s after a network or
// timeout problem, every 60 s after a rejected password (so Gmail isn't hammered).
export async function ensureMail() {
  if (mailMode() !== 'pending' || checking) return mailStatus();
  const authFail = [checks.resend, checks.smtp].some((c) => c.status === 'failed' && /\b(535|534|invalid|not accepted|unauthori[sz]ed|api key)\b/i.test(c.detail || ''));
  if (Date.now() - lastCheck > (authFail ? 60_000 : 15_000)) await verifyMail();
  return mailStatus();
}

class RetryLater extends Error { constructor(m) { super(m); this.retryLater = true; } }

export async function deliver(msg) {
  const mode = mailMode();
  if (mode === 'pending') throw new RetryLater('mail provider still being checked');
  if (mode === 'mock') return { ok: true, practice: true }; // nothing leaves the machine
  const realTo = msg.to_addr;
  const to = testRecipient() || realTo;
  const text = testRecipient() && to !== realTo
    ? `[Mehfil test mode: this email is for ${realTo}]\n\n${msg.body}`
    : msg.body;

  if (mode === 'resend') {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json', 'Idempotency-Key': msg.message_id.slice(0, 256) },
      body: JSON.stringify({ from: fromHeader(), to: [to], subject: msg.subject, text, ...(msg.html ? { html: msg.html } : {}), headers: { 'X-Mehfil-Message-Id': msg.message_id } }),
      signal: AbortSignal.timeout(20_000),
    });
    if (r.status === 429) throw new RetryLater('Resend rate limit, will retry');
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(body?.message || `Resend HTTP ${r.status}`);
    await new Promise((res) => setTimeout(res, 550)); // stay under Resend's 2 requests/second
    return { ok: true, id: body?.id };
  }

  await getTransporter().sendMail({
    from: fromHeader(),
    to,
    subject: msg.subject,
    text,
    html: msg.html || undefined,
    messageId: msg.message_id,
    inReplyTo: msg.in_reply_to || undefined,
    references: msg.in_reply_to || undefined,
  });
  return { ok: true };
}
