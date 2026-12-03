// The RSVP engine: scheduling, the per-guest state machine, seat allocation
// at close, escalations and the final report. All decisions live here.
import crypto from 'node:crypto';
import { getDb, tx, J } from './db.js';
import { interpretReply, stripQuoted, isAutoReply, isBounce } from './parser/index.js';
import * as T from './email/templates.js';
import { deliver, fromAddress } from './email/transport.js';

export const clock = { now: () => Date.now() };
const MINUTE_MS_DEFAULT = Number(process.env.MINUTE_MS || 60_000);
const HOST_KINDS = new Set(['report', 'escalation', 'started', 'rejection', 'vip_alert']);

const mid = (ev, kind) => `<${kind}.${ev ?? 'x'}.${crypto.randomBytes(6).toString('hex')}@${fromAddress().split('@')[1] || 'mehfil.local'}>`;
const getEvent = (d, id) => d.prepare('SELECT * FROM events WHERE id = ?').get(id);
const getGuest = (d, id) => d.prepare('SELECT * FROM guests WHERE id = ?').get(id);
const guestsOf = (d, eventId) => d.prepare('SELECT * FROM guests WHERE event_id = ? ORDER BY row_order').all(eventId);

function addGuestNote(d, g, note) {
  const notes = J.parse(g.notes, []);
  if (!notes.includes(note)) notes.push(note);
  d.prepare('UPDATE guests SET notes = ? WHERE id = ?').run(J.str(notes), g.id);
  g.notes = J.str(notes);
}
function addEventNote(d, eventId, note) {
  const e = getEvent(d, eventId);
  const notes = J.parse(e.host_notes, []);
  notes.push(note);
  d.prepare('UPDATE events SET host_notes = ? WHERE id = ?').run(J.str(notes), eventId);
}

// Central guard for every guest-bound email (T4, O1, O2, M2).
export function canEmailGuest(g, kind) {
  if (g.do_not_email || g.opted_out || g.bounced) return false;
  if (g.no_reminders && kind !== 'waitlist') return false;
  return true;
}

function queue(d, { eventId, guestId = null, kind, to, subject, body, html = null, inReplyTo = null, dedupe = null }) {
  const message_id = mid(eventId, kind);
  const r = d.prepare(`INSERT OR IGNORE INTO messages (event_id, guest_id, direction, kind, to_addr, from_addr, subject, body, html, message_id, in_reply_to, status, dedupe_key, created_at)
    VALUES (?, ?, 'out', ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?)`)
    .run(eventId, guestId, kind, to, fromAddress(), subject, body, html, message_id, inReplyTo, dedupe, clock.now());
  return r.changes > 0;
}

function queueGuest(d, e, g, kind, mail, dedupe) {
  if (!canEmailGuest(g, kind)) return false;
  const lastIn = d.prepare(`SELECT message_id FROM messages WHERE guest_id = ? AND direction = 'in' AND message_id IS NOT NULL ORDER BY id DESC LIMIT 1`).get(g.id);
  return queue(d, { eventId: e.id, guestId: g.id, kind, to: g.email, ...mail, inReplyTo: lastIn?.message_id || null, dedupe });
}

function queueHost(d, e, kind, mail, dedupe) {
  return queue(d, { eventId: e.id, kind, to: e.host_email, ...mail, dedupe });
}

// ---------- Upload ----------
export function createEvent(validation, fileName, { minuteMs, followupSeconds } = {}) {
  const now = clock.now();
  const ms = Number(minuteMs) > 0 ? Number(minuteMs) : MINUTE_MS_DEFAULT;
  const ev = validation.event || {};
  return tx((d) => {
    if (!validation.ok) {
      const r = d.prepare(`INSERT INTO events (event_code, name, capacity, host_email, gap_minutes, window_minutes, minute_ms, status, file_name, errors, warnings, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'rejected', ?, ?, ?, ?)`)
        .run(ev.event_code || null, ev.name || null, Number.isInteger(ev.capacity) ? ev.capacity : null, ev.host_email || null,
          Number.isInteger(ev.gap) ? ev.gap : null, Number.isInteger(ev.window) ? ev.window : null, ms, fileName,
          J.str(validation.errors), J.str(validation.warnings), now);
      const id = Number(r.lastInsertRowid);
      let hostEmailed = false;
      if (validation.hostEmailUsable) {
        const mail = T.rejectionEmail(ev.event_code, fileName, validation.errors, validation.warnings);
        hostEmailed = queue(d, { eventId: id, kind: 'rejection', to: ev.host_email, ...mail, dedupe: `rejection:${id}` });
      }
      return { id, status: 'rejected', hostEmailed };
    }
    const closesAt = now + ev.window * ms;
    const fs = Number.isInteger(ev.followupSeconds) ? ev.followupSeconds : Number.isInteger(followupSeconds) ? followupSeconds : null;
    const r = d.prepare(`INSERT INTO events (event_code, name, capacity, host_email, gap_minutes, window_minutes, minute_ms, status, file_name, warnings, started_at, closes_at, created_at, followup_seconds)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'running', ?, ?, ?, ?, ?, ?)`)
      .run(ev.event_code, ev.name, ev.capacity, ev.host_email, ev.gap, ev.window, ms, fileName, J.str(validation.warnings), now, closesAt, now, fs);
    const id = Number(r.lastInsertRowid);
    const e = getEvent(d, id);
    const ins = d.prepare('INSERT INTO guests (event_id, guest_code, name, email, vip, row_order, rsvp_token) VALUES (?, ?, ?, ?, ?, ?, ?)');
    for (const g of validation.guests) ins.run(id, g.guest_code, g.name, g.email, g.vip ? 1 : 0, g.row_order, crypto.randomBytes(16).toString('hex'));
    for (const g of guestsOf(d, id)) {
      if (queueGuest(d, e, g, 'invite', T.inviteEmail(e, g, closesAt), `invite:${g.id}`))
        d.prepare('UPDATE guests SET invite_sent = 1 WHERE id = ?').run(g.id);
    }
    return { id, status: 'running', closesAt };
  });
}

// ---------- Outbox dispatcher ----------
export const MAX_EMAILS_PER_GUEST = 6;   // invite + 2 reminders + 1 clarification + 1 thank-you + 1 waitlist note
const MAX_ATTEMPTS = 3;
const AFTER_CLOSE_KINDS = new Set(['waitlist', 'report', 'escalation', 'vip_alert', 'report_alert']);

// Every rule is checked again at the moment of sending, not only when the email was
// queued: a guest can decline between a reminder being queued and it going out.
// Returns null if the email may go, or the reason it must not.
export function sendBlocker(d, m) {
  const e = m.event_id ? getEvent(d, m.event_id) : null;
  if (!e) return 'no event';
  if (e.is_sample) return 'sample event: nothing is ever sent';
  // Recipient allowlist: only this event's host and its guests, ever (never a caterer,
  // never an address someone typed into a reply).
  const allowed = new Set([e.host_email, ...guestsOf(d, e.id).map((g) => g.email)].filter(Boolean));
  if (!allowed.has(String(m.to_addr).toLowerCase())) return `recipient ${m.to_addr} is not the host or a guest on this list`;
  if (!String(m.subject || '').startsWith(`[${e.event_code || 'NO-EVENT-ID'}]`)) return 'subject does not start with the event ID';
  if (e.status === 'rejected') return m.kind === 'rejection' ? null : 'upload was rejected';
  if (e.status === 'closed' && !AFTER_CLOSE_KINDS.has(m.kind)) return `RSVPs closed: no "${m.kind}" emails after close`;
  if (!m.guest_id) return null; // host email
  const g = getGuest(d, m.guest_id);
  if (!g) return 'guest not found';
  if (!canEmailGuest(g, m.kind)) return 'guest declined, opted out, bounced or asked for no reminders';
  if (m.kind === 'reminder' && !(g.state === 'pending' || (g.state === 'unclear' && g.awaiting_clarify))) return 'guest has already given a clear answer';
  if (m.kind === 'clarify' && !g.awaiting_clarify) return 'guest already answered the clarification';
  const sent = d.prepare(`SELECT count(*) c FROM messages WHERE guest_id = ? AND direction = 'out' AND status = 'sent'`).get(g.id).c;
  if (sent >= MAX_EMAILS_PER_GUEST) return `safety cap: guest already received ${sent} emails`;
  return null;
}

let dispatching = false;
export async function dispatch() {
  if (dispatching) return;
  dispatching = true;
  try {
    const d = getDb();
    const now = clock.now();
    const pending = d.prepare(`SELECT m.* FROM messages m LEFT JOIN events e ON e.id = m.event_id
      WHERE m.direction = 'out' AND m.status = 'queued' AND COALESCE(e.paused, 0) = 0 AND COALESCE(m.next_attempt_at, 0) <= ?
      ORDER BY m.id LIMIT 200`).all(now);
    for (const m of pending) {
      const blocked = sendBlocker(d, m);
      if (blocked) {
        d.prepare(`UPDATE messages SET status = 'cancelled', error = ? WHERE id = ?`).run(blocked, m.id);
        continue;
      }
      try {
        const r = await deliver(m);
        // Practice mode (no email provider connected) is recorded honestly as 'practice', never as 'sent'.
        d.prepare(`UPDATE messages SET status = ?, sent_at = ?, provider_id = ? WHERE id = ?`).run(r?.practice ? 'practice' : 'sent', clock.now(), r?.id || null, m.id);
      } catch (err) {
        if (err.retryLater) break; // rate limited: stays queued, next tick tries again
        const attempts = (m.attempts || 0) + 1;
        if (attempts < MAX_ATTEMPTS) {
          d.prepare(`UPDATE messages SET attempts = ?, error = ?, next_attempt_at = ? WHERE id = ?`).run(attempts, String(err.message || err), clock.now() + attempts * 30_000, m.id);
        } else {
          d.prepare(`UPDATE messages SET status = 'failed', attempts = ?, error = ? WHERE id = ?`).run(attempts, String(err.message || err), m.id);
          if (m.event_id && getEvent(d, m.event_id)?.status === 'running')
            addEventNote(d, m.event_id, `Could not deliver "${m.subject}" to ${m.to_addr} after ${attempts} tries: ${err.message}`);
        }
      }
    }
  } finally {
    dispatching = false;
  }
}

// Kill switch: pause / resume every email for one event. Queued emails wait.
export function setPaused(eventId, paused) {
  getDb().prepare('UPDATE events SET paused = ? WHERE id = ?').run(paused ? 1 : 0, eventId);
}

// ---------- Scheduler ----------
export function tick() {
  const d = getDb();
  const now = clock.now();
  for (const e of d.prepare(`SELECT * FROM events WHERE status = 'running'`).all()) {
    if (now >= e.closes_at) { closeEvent(e.id); continue; }
    sendDueFollowups(e, now);
    const elapsedMin = (now - e.started_at) / e.minute_ms;
    // Highest reminder number that is due and falls strictly before close (T2, max 2).
    let due = 0;
    for (let n = 1; n <= 2; n++) if (n * e.gap_minutes < e.window_minutes && elapsedMin >= n * e.gap_minutes) due = n;
    if (!due) continue;
    tx((dd) => {
      // Reminders go to guests with no answer yet: silent guests, and guests whose reply
      // was ambiguous and who haven't answered the clarification. Never more than 2.
      const silent = dd.prepare(`SELECT * FROM guests WHERE event_id = ? AND reminders_sent < ?
         AND ((state = 'pending' AND reply_count = 0) OR (state = 'unclear' AND awaiting_clarify = 1 AND clarify_sent = 1 AND clarify_sent_at < ?))
         AND bounced = 0 AND do_not_email = 0 AND no_reminders = 0`).all(e.id, due, e.started_at + due * e.gap_minutes * e.minute_ms);
      // (an unclear guest's reminder only goes if their follow-up went out before this reminder slot,
      //  so a follow-up and a reminder never arrive at the same moment)
      for (const g of silent) {
        // After a crash we may be past both reminder times: send only the latest one, never a third.
        queueGuest(dd, e, g, 'reminder', T.reminderEmail(e, g, due, { unclear: g.state === 'unclear' }), `reminder:${g.id}:${due}`);
        dd.prepare('UPDATE guests SET reminders_sent = ? WHERE id = ?').run(due, g.id);
      }
    });
  }
}

// ---------- Follow-ups for unclear replies ----------
// An unclear reply ("maybe", or "coming, not sure about my husband") gets ONE follow-up,
// sent the reminder gap after the reply (or the sheet's followup_delay_seconds). If that
// would land at or after close, it goes straight away so the guest is still asked.
function followupDelay(e) {
  return Number.isInteger(e.followup_seconds) ? e.followup_seconds * 1000 : e.gap_minutes * e.minute_ms;
}
function scheduleFollowup(d, e, g, reason, at, { about = null, question = null } = {}) {
  let when = at + followupDelay(e);
  if (when >= e.closes_at) when = at;
  d.prepare('UPDATE guests SET awaiting_clarify = 1, clarify_reason = ?, followup_at = ?, followup_about = ?, followup_question = ? WHERE id = ?')
    .run(reason, when, about, question, g.id);
  Object.assign(g, { awaiting_clarify: 1, clarify_reason: reason, followup_at: when, followup_about: about, followup_question: question });
  if (when <= at) sendFollowupNow(d, e, g);
}
function sendFollowupNow(d, e, g) {
  queueGuest(d, e, g, 'clarify', T.clarifyEmail(e, g, g.clarify_reason, g.followup_question, g.followup_about), `clarify:${g.id}`);
  d.prepare('UPDATE guests SET clarify_sent = 1, clarify_sent_at = ?, followup_at = NULL WHERE id = ?').run(clock.now(), g.id);
  Object.assign(g, { clarify_sent: 1, followup_at: null });
}
export function sendDueFollowups(e, now = clock.now()) {
  tx((d) => {
    const due = d.prepare(`SELECT * FROM guests WHERE event_id = ? AND awaiting_clarify = 1 AND clarify_sent = 0 AND followup_at IS NOT NULL AND followup_at <= ?`).all(e.id, now);
    for (const g of due) sendFollowupNow(d, e, g);
  });
}

// Who they were unsure about, in the guest's words: "my husband" -> "your husband".
const COMPANION = /\b(?:my|our)\s+(husband|wife|partner|spouse|fianc[eé]e?|better half|friend|sister|brother|mother|father|mom|mum|dad|son|daughter|kids|children|family|parents|colleague|boss|plus[- ]?one|cousin)\b/i;
const HINGLISH = { pati: 'husband', patni: 'wife', biwi: 'wife', bachche: 'kids', parivaar: 'family' };
export function companionAbout(text = '') {
  const m = String(text).match(COMPANION);
  if (m) return `your ${m[1].toLowerCase()}`;
  const h = String(text).toLowerCase().match(/\b(pati|patni|biwi|bachche|parivaar)\b/);
  return h ? `your ${HINGLISH[h[1]]}` : null;
}

// ---------- Inbound ----------
let chain = Promise.resolve();
export function handleInbound(msg) {
  const p = chain.then(() => processInbound(msg));
  chain = p.catch(() => {});
  return p;
}

function storeInbound(d, { eventId = null, guestId = null, kind, msg, parsed = null }) {
  d.prepare(`INSERT INTO messages (event_id, guest_id, direction, kind, to_addr, from_addr, subject, body, message_id, in_reply_to, status, parsed, created_at)
    VALUES (?, ?, 'in', ?, ?, ?, ?, ?, ?, ?, 'received', ?, ?)`)
    .run(eventId, guestId, kind, msg.to || fromAddress(), msg.from, msg.subject || '', msg.body || '', msg.messageId || null,
      msg.inReplyTo || null, parsed ? J.str(parsed) : null, clock.now());
}

const extractAddr = (s = '') => (String(s).match(/<([^>]+)>/)?.[1] || String(s)).trim().toLowerCase();

function matchGuest(d, msg) {
  // Replies typed on a guest's personal RSVP page are already identified.
  if (msg.guestId) { const g = getGuest(d, msg.guestId); if (g) return { guest: g, via: 'rsvp page' }; }
  const refs = [msg.inReplyTo, ...(Array.isArray(msg.references) ? msg.references : String(msg.references || '').split(/\s+/))].filter(Boolean);
  for (const ref of refs) {
    const orig = d.prepare(`SELECT * FROM messages WHERE message_id = ? AND direction = 'out'`).get(ref);
    if (orig) {
      if (HOST_KINDS.has(orig.kind)) return { hostThread: true, eventId: orig.event_id };
      if (orig.guest_id) return { guest: getGuest(d, orig.guest_id), via: 'thread' };
    }
  }
  const tags = [...String(msg.subject || '').matchAll(/\[([^\]]+)\]/g)].map((m) => m[1].trim());
  if (tags.length >= 2) {
    const e = d.prepare(`SELECT * FROM events WHERE event_code = ? AND status IN ('running','closed') ORDER BY id DESC LIMIT 1`).get(tags[0]);
    if (e) {
      if (tags.includes('ESCALATION') || /final headcount|invitations are out|rsvps started|upload rejected|vip not coming/i.test(msg.subject)) return { hostThread: true, eventId: e.id };
      for (const t of tags.slice(1)) {
        const g = d.prepare('SELECT * FROM guests WHERE event_id = ? AND guest_code = ?').get(e.id, t);
        if (g) return { guest: g, via: 'subject tag' };
      }
    }
  }
  const from = extractAddr(msg.from);
  const g = d.prepare(`SELECT g.*, e.started_at AS ev_started FROM guests g JOIN events e ON e.id = g.event_id WHERE g.email = ? ORDER BY (e.status = 'running') DESC, e.id DESC LIMIT 1`).get(from);
  // A sender-only match must be newer than the invitation, so old mail in the inbox isn't read as an RSVP.
  if (g && !(msg.date && g.ev_started && msg.date < g.ev_started)) { delete g.ev_started; return { guest: g, via: 'sender' }; }
  const eventByCode = tags[0] && d.prepare(`SELECT id FROM events WHERE event_code = ? ORDER BY id DESC LIMIT 1`).get(tags[0]);
  return { eventId: eventByCode?.id || null };
}

async function processInbound(msg) {
  const d = getDb();
  const now = clock.now();
  msg.from = msg.from || '';
  if (msg.messageId && d.prepare(`SELECT 1 FROM messages WHERE message_id = ? AND direction = 'out'`).get(msg.messageId)) {
    return { kind: 'own_outbound' };
  }
  if (msg.messageId && d.prepare(`SELECT 1 FROM messages WHERE message_id = ? AND direction = 'in'`).get(msg.messageId)) {
    return { kind: 'duplicate' };
  }

  // M2 — bounce / delivery failure
  if (isBounce(msg)) {
    const m = matchGuest(d, msg);
    let g = m.guest;
    if (!g) {
      const all = d.prepare(`SELECT g.* FROM guests g JOIN events e ON e.id = g.event_id WHERE e.status = 'running'`).all();
      g = all.find((x) => String(msg.body || '').toLowerCase().includes(x.email));
    }
    tx((dd) => {
      storeInbound(dd, { eventId: g?.event_id, guestId: g?.id, kind: 'bounce', msg });
      if (g && getEvent(dd, g.event_id).status === 'running') {
        dd.prepare(`UPDATE guests SET bounced = 1, state = CASE WHEN state = 'pending' OR state = 'unclear' THEN 'bounced' ELSE state END WHERE id = ?`).run(g.id);
        addGuestNote(dd, g, 'Email bounced; no further emails sent.');
      }
    });
    return { kind: 'bounce', guest: g?.guest_code };
  }

  const m = matchGuest(d, msg);
  if (m.hostThread) {
    tx((dd) => storeInbound(dd, { eventId: m.eventId, kind: 'host_reply', msg }));
    return { kind: 'host_reply' }; // V23 — host's replies to reports are never RSVPs
  }
  if (!m.guest) {
    tx((dd) => {
      storeInbound(dd, { eventId: m.eventId, kind: 'unmatched', msg });
      if (m.eventId && getEvent(dd, m.eventId).status === 'running')
        addEventNote(dd, m.eventId, `An email from ${extractAddr(msg.from)} ("${(msg.subject || '').slice(0, 60)}") could not be matched to any guest and was not counted.`);
    });
    return { kind: 'unmatched' }; // M4 — flagged, never guessed
  }

  const g = m.guest;
  const e = getEvent(d, g.event_id);
  if (e.status !== 'running') {
    tx((dd) => storeInbound(dd, { eventId: e.id, guestId: g.id, kind: 'late', msg }));
    return { kind: 'late', guest: g.guest_code }; // O6 — report is final at close
  }

  if (isAutoReply(msg)) {
    tx((dd) => {
      storeInbound(dd, { eventId: e.id, guestId: g.id, kind: 'auto_reply', msg });
      if (g.reply_count === 0) dd.prepare('UPDATE guests SET auto_reply_only = 1 WHERE id = ?').run(g.id);
    });
    return { kind: 'auto_reply', guest: g.guest_code }; // M1 — reminders continue
  }

  const text = stripQuoted(msg.body || '');
  const others = guestsOf(d, e.id).filter((x) => x.id !== g.id).map((x) => ({ name: x.name, guest_code: x.guest_code }));
  const awaiting = g.awaiting_clarify ? g.clarify_reason : null;
  const { result, engine } = await interpretReply(text, { awaiting, followupAbout: g.followup_about, eventName: e.name, otherGuests: others });

  const outcome = tx((dd) => {
    const fresh = getGuest(dd, g.id);
    const evNow = getEvent(dd, e.id);
    if (evNow.status !== 'running') { storeInbound(dd, { eventId: e.id, guestId: g.id, kind: 'late', msg }); return { late: true }; }
    storeInbound(dd, { eventId: e.id, guestId: g.id, kind: 'reply', msg, parsed: { ...result, engine, matched_via: m.via, text } });
    return applyReply(dd, evNow, fresh, { ...result, _text: text }, now, { otherGuests: guestsOf(dd, e.id).filter((x) => x.id !== g.id) });
  });
  return { kind: 'reply', guest: g.guest_code, engine, result, outcome };
}

// A VIP saying no is the host's call: tell them straight away (one email per decline).
function flagVipNotComing(d, e, g, p) {
  if (!g.vip) return;
  addGuestNote(d, g, 'VIP said they are not coming. Host notified straight away.');
  queueHost(d, e, 'vip_alert', T.vipNotComingEmail(e, g, p._text || p.reason), `vipno:${g.id}:${g.reply_count}`);
}

// ---------- The per-guest state machine ----------
export function applyReply(d, e, g, p, at, { otherGuests = [] } = {}) {
  const awaiting = g.awaiting_clarify ? g.clarify_reason : null;
  const set = (fields) => {
    const keys = Object.keys(fields);
    d.prepare(`UPDATE guests SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => fields[k]), g.id);
    Object.assign(g, fields);
  };
  set({ reply_count: g.reply_count + 1, last_reply_at: at, auto_reply_only: 0 });
  const mentioned = [...String(p._text || '').matchAll(/[\w.+'-]+@[\w-]+(\.[\w-]+)+/g)].map((x) => x[0].toLowerCase()).filter((a) => a !== g.email);
  if (mentioned.length) addGuestNote(d, g, `Mentioned ${[...new Set(mentioned)].join(', ')} in their reply. Not contacted.`);
  if (p.question) addGuestNote(d, g, `Asked: "${p.question.slice(0, 140)}"`);

  // P6 — named companions who are themselves on the list are not plus-ones.
  const listed = (p.companion_names || []).map((n) => otherGuests.find((o) => o.name && (o.name.toLowerCase() === n.toLowerCase() || o.name.toLowerCase().split(/\s+/)[0] === n.toLowerCase().split(/\s+/)[0]))).filter(Boolean);
  if (listed.length) addGuestNote(d, g, `Mentioned ${listed.map((o) => o.guest_code).join(', ')} as coming too; they are counted only through their own RSVP.`);

  // ----- Clear NO (R3, O1, O3, P9) -----
  if (p.attendance === 'no') {
    set({ state: 'declined', party_size: 0, dietary: '[]', awaiting_clarify: 0, followup_at: null, do_not_email: 1, opted_out: p.opt_out === 'all' ? 1 : g.opted_out, unclear_final: 0 });
    if (p.substitute) addGuestNote(d, g, 'Can\'t come and offered someone else in their place. The substitute is not on the list and is not counted.');
    if (p.opt_out === 'all') addGuestNote(d, g, 'Asked not to be emailed again.');
    flagVipNotComing(d, e, g, p);
    return { action: 'declined' };
  }

  // Attending but asked us to stop chasing (O2)
  if (p.opt_out !== 'none' && p.attendance === 'yes') {
    set({ no_reminders: 1 });
    addGuestNote(d, g, 'Attending, but asked for no more emails. Only a waitlist notice would be sent.');
  } else if (p.opt_out === 'all') {
    set({ state: 'declined', party_size: 0, dietary: '[]', awaiting_clarify: 0, do_not_email: 1, opted_out: 1 });
    addGuestNote(d, g, 'Asked not to be emailed again.');
    flagVipNotComing(d, e, g, p);
    return { action: 'opted_out' };
  }

  // ----- Clear YES (R1, R2, R7, C1, P1–P5, P8, O4) -----
  if (p.attendance === 'yes') {
    const wasAttending = g.state === 'attending';
    let size = p.party_size_clear && Number.isInteger(p.party_size) && p.party_size > 0 ? p.party_size : null;
    if (size && listed.length) size = Math.max(1, size - listed.length);
    const fields = { state: 'attending', unclear_final: 0, committed_at: wasAttending && g.committed_at ? g.committed_at : at };
    if (p.dietary?.length) fields.dietary = J.str(p.dietary);
    else if (!(awaiting === 'party_size' || wasAttending)) fields.dietary = '[]';
    let action = 'attending';
    if (size) {
      Object.assign(fields, { party_size: size, count_confirmed: 1, awaiting_clarify: 0, followup_at: null });
    } else if (g.clarify_sent) {
      // P4: still unclear after the one follow-up: count the guest only.
      Object.assign(fields, { party_size: wasAttending && g.count_confirmed ? g.party_size : 1, count_confirmed: 1, awaiting_clarify: 0 });
      if (!(wasAttending && g.count_confirmed)) addGuestNote(d, g, 'Party size still unclear after the follow-up; counted the guest only.');
    } else if (awaiting === 'party_size') {
      // Follow-up already scheduled and not sent yet: keep the guest's seat, keep waiting.
      Object.assign(fields, { party_size: 1, count_confirmed: 0 });
      action = 'followup_scheduled';
    } else {
      // Coming for sure, but unsure about someone ("not sure about my husband"):
      // the guest's own seat counts now; ask about the others after the reminder gap.
      Object.assign(fields, { party_size: 1, count_confirmed: 0 });
      action = 'clarify_party_size';
    }
    // Also catch up when the guest was never emailed about their current number
    // (acked_size = the party size in the last thank-you / update email).
    const changed = !wasAttending || fields.party_size !== g.party_size || g.acked_size !== fields.party_size;
    set(fields);
    if (action === 'clarify_party_size') scheduleFollowup(d, e, g, 'party_size', at, { about: companionAbout(p._text), question: p.question });
    else if (action === 'attending' && changed) {
      // First yes: a thank-you. A later change in party size: an "RSVP updated" note with
      // the new number (once per distinct number, within the per-guest email cap).
      const thanked = d.prepare(`SELECT 1 FROM messages WHERE guest_id = ? AND kind = 'ack'`).get(g.id);
      const queued = !thanked
        ? queueGuest(d, e, g, 'ack', T.ackEmail(e, g, g.party_size), `ack:${g.id}`)
        : queueGuest(d, e, g, 'ack', T.ackEmail(e, g, g.party_size, { updated: true, capacity: e.capacity }), `ack:${g.id}:${g.party_size}`);
      if (queued) set({ acked_size: g.party_size });
    }
    return { action, party_size: g.party_size, followup_at: g.followup_at };
  }

  // ----- Unclear / no RSVP content (R4–R6, R8–R12, C3, C5) -----
  if (p.dietary?.length && g.state === 'attending') set({ dietary: J.str(p.dietary) });
  if (g.state === 'attending' && g.awaiting_clarify && g.clarify_reason === 'party_size') {
    if (!g.clarify_sent) return { action: 'followup_scheduled' }; // follow-up not sent yet: keep waiting
    set({ awaiting_clarify: 0, count_confirmed: 1 });
    addGuestNote(d, g, 'Party size still unclear after the follow-up; counted the guest only.');
    return { action: 'count_guest_only' };
  }
  if (g.state === 'attending' || (g.state === 'declined' && !g.unclear_final)) return { action: 'kept_previous_answer' };
  if (!g.clarify_sent) {
    if (g.state === 'unclear' && g.awaiting_clarify) return { action: 'followup_scheduled', followup_at: g.followup_at };
    set({ state: 'unclear' });
    scheduleFollowup(d, e, g, 'attendance', at, { question: p.question });
    return { action: 'clarify_attendance', followup_at: g.followup_at };
  }
  set({ state: 'declined', awaiting_clarify: 0, unclear_final: 1, party_size: 0 });
  addGuestNote(d, g, 'Reply still unclear after the one clarification; counted as not attending.');
  return { action: 'unclear_final' };
}

// ---------- Close: allocate seats, escalate, report ----------
export function seatOrder(a, b) {
  return (b.vip - a.vip) || (a.committed_at - b.committed_at) || a.guest_code.localeCompare(b.guest_code, undefined, { numeric: true });
}

// Seats are filled strictly in order: VIPs first, then by who said yes first (ties by
// guest ID). Every seat is used: the party at the edge gets the seats that are left
// and the rest of that party is waitlisted; everyone after it is waitlisted.
// Returns Map(guest id -> seats given). Never more than capacity in total.
export function allocate(candidates, capacity) {
  let left = Math.max(0, capacity);
  const seats = new Map();
  for (const g of [...candidates].sort(seatOrder)) {
    const n = Math.min(g.party_size, left);
    seats.set(g.id, n);
    left -= n;
  }
  return seats;
}

export function dietaryCounts(attending) {
  const counts = {};
  const bump = (k) => { counts[k] = (counts[k] || 0) + 1; };
  for (const g of attending) {
    const people = Array.from({ length: g.final_count }, () => new Set());
    const entries = J.parse(g.dietary, []);
    let companionIdx = 1;
    for (const ent of entries) {
      const cats = (ent.categories || []).map((c) => (c === 'other' ? `Other: ${ent.other || 'unspecified'}` : c));
      const who = String(ent.person || 'guest').toLowerCase();
      let targets;
      if (who === 'all' || who === 'everyone') targets = people;
      else if (who === 'guest' || who === 'me') targets = [people[0]];
      else { targets = people[companionIdx] ? [people[companionIdx]] : []; companionIdx++; }
      for (const t of targets) cats.forEach((c) => t.add(c));
    }
    for (const p of people) {
      if (!p.size) bump('No requirement');
      else p.forEach(bump); // D6 — one person with two needs counts under both
    }
  }
  return counts;
}

// The report checks itself before it is sent. Any failure means the host gets an
// alert instead of a wrong number.
export function checkReport(e, guests, total, escalate, body) {
  const problems = [];
  const lines = body.split('\n').filter((l) => /^\S+ \| [A-Z_]+ \| \d+$/.test(l));
  if (lines.length !== guests.length) problems.push(`Report has ${lines.length} guest lines for ${guests.length} guests.`);
  const ids = new Set(lines.map((l) => l.split(' | ')[0]));
  if (ids.size !== guests.length) problems.push('Guest lines are missing or duplicated.');
  let sum = 0;
  for (const l of lines) {
    const [, status, n] = l.split(' | ');
    if (!['ATTENDING', 'DECLINED', 'WAITLISTED', 'NO_REPLY'].includes(status)) problems.push(`Unknown status in line "${l}".`);
    if (status !== 'ATTENDING' && Number(n) !== 0) problems.push(`Line "${l}" should show 0.`);
    if (status === 'ATTENDING') { if (Number(n) < 1) problems.push(`Line "${l}" should show at least 1.`); sum += Number(n); }
  }
  if (sum !== total) problems.push(`Total ${total} does not match the sum of ATTENDING lines (${sum}).`);
  if (total > e.capacity) problems.push(`Total ${total} is over capacity ${e.capacity}.`);
  const unrepliedVips = guests.filter((g) => g.vip && g.final_status === 'NO_REPLY').map((g) => g.id);
  const escalated = escalate.map(([g]) => g.id);
  for (const id of unrepliedVips) if (escalated.filter((x) => x === id).length !== 1) problems.push(`VIP ${guests.find((g) => g.id === id).guest_code} has no escalation.`);
  return problems;
}

export function closeEvent(eventId) {
  return tx((d) => {
    const e = getEvent(d, eventId);
    if (e.status !== 'running') return null;
    const guests = guestsOf(d, eventId);
    const escalate = [];
    const notes = [];
    const candidates = [];

    for (const g of guests) {
      const gnotes = J.parse(g.notes, []);
      let status = 'NO_REPLY';
      if (g.state === 'attending') { candidates.push(g); continue; }
      if (g.state === 'declined') status = 'DECLINED';
      else if (g.state === 'unclear') {
        status = 'DECLINED'; // C4 — they replied, then never clarified
        gnotes.push('Never answered the clarification; counted as not attending.');
      }
      g.final_status = status; g.final_count = 0;
      if (g.vip && !g.opted_out) {
        if (status === 'NO_REPLY') escalate.push([g, g.bounced ? 'Their invitation email BOUNCED, so they never received it.' : g.auto_reply_only ? 'Only an out-of-office auto-reply was received. No RSVP.' : 'No reply by the time RSVPs closed.']);
        else if (g.state === 'unclear' || g.unclear_final) escalate.push([g, 'Replied, but the answer stayed unclear even after one clarification (e.g. "maybe").']); // E3
      }
      g._notes = gnotes;
    }

    const seats = allocate(candidates, e.capacity);
    const vipNotSeated = [];
    for (const g of candidates) {
      const n = seats.get(g.id) || 0;
      g.final_status = n > 0 ? 'ATTENDING' : 'WAITLISTED';
      g.final_count = n;
      g.final_waitlisted = g.party_size - n;
      g._notes = J.parse(g.notes, []);
      if (g.final_waitlisted > 0) {
        g._notes.push(n > 0
          ? `Party of ${g.party_size}: ${n} seated, ${g.final_waitlisted} on the waitlist.`
          : `Waitlisted (party of ${g.party_size}).`);
        // A VIP is never told they're on a waitlist: the host decides.
        if (g.vip) vipNotSeated.push(g);
        else if (!canEmailGuest(g, 'waitlist')) g._notes.push('Could NOT be told about the waitlist (opted out / bounced). Please contact them.');
      }
    }

    const upd = d.prepare('UPDATE guests SET final_status = ?, final_count = ?, final_waitlisted = ?, notes = ? WHERE id = ?');
    for (const g of guests) upd.run(g.final_status, g.final_count, g.final_waitlisted || 0, J.str(g._notes || J.parse(g.notes, [])), g.id);

    const attending = guests.filter((g) => g.final_status === 'ATTENDING');
    const total = attending.reduce((s, g) => s + g.final_count, 0);
    if (total > e.capacity) throw new Error('Invariant broken: headcount exceeds capacity');
    const diet = dietaryCounts(attending);

    for (const g of guests) for (const n of g._notes || J.parse(g.notes, [])) notes.push(`${g.guest_code}: ${n}`);
    for (const n of J.parse(e.host_notes, [])) notes.push(n);
    if (escalate.length) notes.push(`Escalated to you separately: ${escalate.map(([g]) => g.guest_code).join(', ')}.`);

    // 1) Escalations, straight away (E1, E2: one email per VIP)
    for (const [g, detail] of escalate) queueHost(d, e, 'escalation', T.escalationEmail(e, g, detail), `escalation:${g.id}`);
    // 2) Waitlist notices (W2). After close, only waitlist notices, escalations and the
    //    report may go out, so there are no confirmation emails at this point.
    for (const g of candidates) {
      if (g.final_waitlisted > 0 && !g.vip) queueGuest(d, e, g, 'waitlist', T.waitlistEmail(e, g, g.party_size, g.final_count), `waitlist:${g.id}`);
    }
    // VIPs who couldn't be (fully) seated: the host is told, the VIP is not.
    for (const g of vipNotSeated) {
      queueHost(d, e, 'escalation', T.escalationEmail(e, g, g.final_count > 0
        ? `VIP wanted ${g.party_size} seats but only ${g.final_count} were left: ${g.final_waitlisted} of their party could not be seated. They have NOT been told about a waitlist; this is your call.`
        : `VIP wanted ${g.party_size} seat${g.party_size > 1 ? 's' : ''} but the venue was already full with other VIPs. They have NOT been told about a waitlist; this is your call.`), `escalation-seat:${g.id}`);
    }
    // 3) Exactly one final report (M8), but only if it passes its own checks.
    const report = T.finalReportEmail(e, guests, total, diet, notes);
    const problems = checkReport(e, guests, total, escalate, report.body);
    if (problems.length) {
      queueHost(d, e, 'report_alert', T.reportAlertEmail(e, problems), `report_alert:${e.id}`);
    } else {
      queueHost(d, e, 'report', report, `report:${e.id}`);
    }
    d.prepare(`UPDATE events SET status = 'closed', closed_at = ?, report = ? WHERE id = ?`).run(clock.now(), report.body, e.id);
    return { total, diet, escalated: escalate.map(([g]) => g.guest_code), problems };
  });
}

// Demo control: move the event's clock forward (mock mail mode only).
export function advanceEvent(eventId, minutes) {
  const d = getDb();
  const e = getEvent(d, eventId);
  if (!e || e.status !== 'running') return false;
  const shift = Math.round(minutes * e.minute_ms);
  d.prepare('UPDATE events SET started_at = started_at - ?, closes_at = closes_at - ? WHERE id = ?').run(shift, shift, eventId);
  return true;
}
