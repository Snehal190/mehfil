// Upload validation (cases V1–V23). Collects EVERY problem, never just the first.
import ExcelJS from 'exceljs';

export const GUEST_COLS = ['guest_id', 'name', 'email', 'vip'];
// Used when the sheet gives no capacity (blank cell or no venue_capacity column).
export const DEFAULT_CAPACITY = 60;
export const DEFAULT_GAP_MINUTES = 5;     // reminder_gap_minutes when the sheet gives none
export const DEFAULT_WINDOW_MINUTES = 30; // rsvp_window_minutes when the sheet gives none
const OPTIONAL_EVENT_COLS = ['venue_capacity', 'reminder_gap_minutes', 'rsvp_window_minutes'];
export const EVENT_COLS = [
  'event_id', 'event_name', 'venue_capacity', 'host_email',
  'reminder_gap_minutes', 'rsvp_window_minutes',
];

// Strict, practical email check:
//   local part: letters, digits and . _ % + - ' (no leading/trailing dot, no "..")
//   domain: labels of letters/digits/hyphens (not starting or ending with "-"),
//           at least one dot, and a top-level domain of 2+ letters.
// Rejects: "neha@", "neha.example.com", "neha @x.com", "a@b", "a@b.c", "a@@b.com",
//          "a@b..com", ".a@b.com", "a.@b.com", "a@-b.com", "a@b.com, c@d.com".
const LOCAL = /^[a-z0-9_%+'-]+(\.[a-z0-9_%+'-]+)*$/i;
const LABEL = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/i;
export function isEmail(s) {
  if (typeof s !== 'string' || s.length > 254) return false;
  const at = s.split('@');
  if (at.length !== 2) return false;
  const [local, domain] = at;
  if (!local || local.length > 64 || !LOCAL.test(local)) return false;
  const labels = domain.split('.');
  if (labels.length < 2 || !labels.every((l) => LABEL.test(l))) return false;
  return /^[a-z]{2,}$/i.test(labels[labels.length - 1]);
}
const cleanEmail = (s) => String(s ?? '').trim().replace(/^mailto:/i, '').toLowerCase();

const normHeader = (h) => String(h ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');

function cellText(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') {
    if (v instanceof Date) return v.toISOString();
    if ('result' in v) return cellText(v.result);          // formula
    if ('text' in v) return cellText(v.text);              // hyperlink (mailto)
    if (Array.isArray(v.richText)) return v.richText.map((r) => r.text).join('');
    if ('error' in v) return '';
    return String(v);
  }
  return String(v);
}

function readSheet(ws) {
  // Header row = first non-empty row.
  let headerRowNo = 0;
  for (let r = 1; r <= Math.min(ws.rowCount, 10); r++) {
    const vals = ws.getRow(r).values || [];
    if (vals.some((v) => cellText(v).trim() !== '')) { headerRowNo = r; break; }
  }
  if (!headerRowNo) return { headers: [], rows: [] };
  const headerVals = ws.getRow(headerRowNo).values || [];
  const headers = {}; // normalized name -> column index
  const rawHeaders = [];
  headerVals.forEach((v, idx) => {
    const h = normHeader(cellText(v));
    if (h) { rawHeaders.push(h); if (!(h in headers)) headers[h] = idx; }
  });
  const rows = [];
  for (let r = headerRowNo + 1; r <= ws.rowCount; r++) {
    const vals = ws.getRow(r).values || [];
    const obj = {};
    let any = false;
    for (const [h, idx] of Object.entries(headers)) {
      const t = cellText(vals[idx]);
      obj[h] = t;
      if (t.trim() !== '') any = true;
    }
    if (any) rows.push({ rowNo: r, data: obj });
  }
  return { headers, rawHeaders, rows };
}

// Find sheets by their header content first (robust to renamed tabs), then by name.
function locateSheets(wb) {
  const sheets = wb.worksheets.map((ws) => ({ ws, ...readSheet(ws) }));
  const has = (s, col) => col in s.headers;
  let guest = sheets.find((s) => has(s, 'guest_id'));
  let event = sheets.find((s) => s !== guest && has(s, 'event_id'));
  if (!guest) guest = sheets.find((s) => s !== event && /guest/i.test(s.ws.name));
  if (!event) event = sheets.find((s) => s !== guest && /event/i.test(s.ws.name));
  return { guest, event };
}

const intStrict = (s) => (/^\s*-?\d+(\.0+)?\s*$/.test(s) ? parseInt(s, 10) : NaN);

export async function validateWorkbook(buffer, fileName = 'upload.xlsx') {
  const errors = [];
  const warnings = [];
  const result = { ok: false, errors, warnings, event: null, guests: [], hostEmailUsable: false, eventCode: null };

  // V20 — file type / corrupt / password protected
  if (!/\.xlsx$/i.test(fileName)) {
    errors.push(`"${fileName}" is not an .xlsx file. Please upload the Excel template (.xlsx).`);
    return result;
  }
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buffer);
  } catch (e) {
    const enc = buffer.slice(0, 8).toString('hex') === 'd0cf11e0a1b11ae1'; // OLE container = encrypted/legacy
    errors.push(enc
      ? 'The file is password-protected or in the old .xls format. Remove the password and save as .xlsx.'
      : 'The file could not be read. It may be corrupt. Re-save it from Excel as .xlsx and upload again.');
    return result;
  }

  const { guest, event } = locateSheets(wb);

  // ---- Event sheet (parsed first: it holds the host email and event ID) ----
  let ev = null;
  if (!event) {
    errors.push('The event sheet is missing (expected columns: ' + EVENT_COLS.join(', ') + ').'); // V2
  } else {
    // Capacity and timing are optional: without them, the defaults are used.
    const missing = EVENT_COLS.filter((c) => !OPTIONAL_EVENT_COLS.includes(c) && !(c in event.headers));
    if (missing.length) errors.push(`Event sheet is missing column(s): ${missing.join(', ')}.`); // V17
    if (event.rows.length === 0) errors.push('Event sheet has no event row. It needs exactly one.'); // V16
    else if (event.rows.length > 1) errors.push(`Event sheet has ${event.rows.length} event rows. It must have exactly one.`);
    if (event.rows.length >= 1) {
      const d = event.rows[0].data;
      const t = (k) => (d[k] ?? '').trim();
      ev = {
        event_code: t('event_id'),
        name: t('event_name'),
        capacity: t('venue_capacity') === '' ? DEFAULT_CAPACITY : intStrict(t('venue_capacity')),
        host_email: cleanEmail(t('host_email')),
        gap: t('reminder_gap_minutes') === '' ? DEFAULT_GAP_MINUTES : intStrict(t('reminder_gap_minutes')),
        window: t('rsvp_window_minutes') === '' ? DEFAULT_WINDOW_MINUTES : intStrict(t('rsvp_window_minutes')),
      };
      if (t('venue_capacity') === '') warnings.push(`No venue_capacity in the sheet, so the default of ${DEFAULT_CAPACITY} seats is used.`);
      if (t('reminder_gap_minutes') === '') warnings.push(`No reminder_gap_minutes in the sheet, so reminders go every ${DEFAULT_GAP_MINUTES} minutes (default).`);
      if (t('rsvp_window_minutes') === '') warnings.push(`No rsvp_window_minutes in the sheet, so RSVPs close after ${DEFAULT_WINDOW_MINUTES} minutes (default).`);
      if (!ev.event_code) errors.push('event_id is blank. Every email subject needs it, e.g. [EV-01].'); // V15
      if (!ev.name) warnings.push('event_name is blank. Emails will use the event ID instead.');
      if (!ev.host_email) errors.push('host_email is blank. The system has no one to report to.'); // V5
      else if (!isEmail(ev.host_email)) errors.push(`host_email "${ev.host_email}" is not a valid email address.`);
      else result.hostEmailUsable = true;
      if (!Number.isInteger(ev.capacity) || ev.capacity <= 0)
        errors.push(`venue_capacity "${t('venue_capacity')}" must be a whole number above 0.`); // V11
      for (const [k, label] of [['gap', 'reminder_gap_minutes'], ['window', 'rsvp_window_minutes']]) {
        if (!Number.isInteger(ev[k]) || ev[k] <= 0) errors.push(`${label} "${t(label)}" must be a whole number of minutes above 0.`); // V12
      }
      if (Number.isInteger(ev.gap) && Number.isInteger(ev.window) && ev.gap > 0 && ev.window > 0) {
        if (ev.gap >= ev.window) warnings.push(`Reminder gap (${ev.gap} min) is not shorter than the RSVP window (${ev.window} min), so no reminder will go out. Running anyway.`); // V13
        else if (ev.gap * 2 >= ev.window) warnings.push(`Only one reminder fits in the ${ev.window}-minute window (gap ${ev.gap} min).`);
        if (ev.window > 120) warnings.push(`RSVP window is ${ev.window} min, longer than the 2 hours the owner expects. Running anyway.`); // V14
      }
      // Optional: how long after an unclear reply the follow-up goes out. Default: the reminder gap.
      if ('followup_delay_seconds' in event.headers && t('followup_delay_seconds') !== '') {
        const f = intStrict(t('followup_delay_seconds'));
        if (!Number.isInteger(f) || f < 0) errors.push(`followup_delay_seconds "${t('followup_delay_seconds')}" must be a whole number of seconds (0 or more).`);
        else ev.followupSeconds = f;
      }
      result.eventCode = ev.event_code || null;
    }
  }

  // ---- Guest sheet ----
  const guests = [];
  if (!guest) {
    errors.push('The guest sheet is missing (expected columns: ' + GUEST_COLS.join(', ') + ').'); // V1
  } else {
    const missing = GUEST_COLS.filter((c) => !(c in guest.headers));
    if (missing.length) errors.push(`Guest sheet is missing column(s): ${missing.join(', ')}.`); // V17
    if (guest.rows.length === 0) errors.push('Guest list is empty.'); // V3
    else if (!missing.includes('guest_id') && !missing.includes('email')) {
      const blankId = [], blankEmail = [], badEmail = [], badVip = [], blankName = [];
      const idSeen = new Map(), emailSeen = new Map();
      guest.rows.forEach(({ rowNo, data }, i) => {
        const id = (data.guest_id ?? '').trim();
        const email = cleanEmail(data.email); // V19
        const name = (data.name ?? '').trim();
        const vipRaw = (data.vip ?? '').trim().toLowerCase();
        const label = id || `row ${rowNo}`;
        if (!id) blankId.push(`row ${rowNo}`); // V9
        else idSeen.set(id.toUpperCase(), [...(idSeen.get(id.toUpperCase()) || []), rowNo]); // "g001" and "G001 " are the same ID
        if (!email) blankEmail.push(label); // V4
        else if (!isEmail(email)) badEmail.push(`${label} ("${data.email.trim()}")`); // V6
        else emailSeen.set(email, [...(emailSeen.get(email) || []), label]);
        let vip = false;
        if (!('vip' in guest.headers)) vip = false;
        else if (vipRaw === 'yes') vip = true;
        else if (vipRaw === 'no') vip = false;
        else badVip.push(`${label} ("${data.vip}")`); // V10
        if (!name) blankName.push(label); // V22
        guests.push({ guest_code: id, name, email, vip, row_order: i });
      });
      if (blankId.length) errors.push(`Guest(s) with no guest_id at ${blankId.join(', ')}.`);
      const dupIds = [...idSeen].filter(([, rows]) => rows.length > 1);
      if (dupIds.length) errors.push('Duplicate guest_id: ' + dupIds.map(([id, rows]) => `${id} (rows ${rows.join(', ')})`).join('; ') + '.'); // V7
      if (blankEmail.length) errors.push(`${blankEmail.join(', ')} ${blankEmail.length > 1 ? 'have' : 'has'} no email.`);
      if (badEmail.length) errors.push(`Badly formatted email for ${badEmail.join(', ')}.`);
      const dupEmails = [...emailSeen].filter(([, ids]) => ids.length > 1);
      if (dupEmails.length) errors.push('The same email is used by more than one guest, so replies can\'t be matched: ' + dupEmails.map(([e, ids]) => `${e} (${ids.join(', ')})`).join('; ') + '.'); // V8
      if (badVip.length) errors.push(`vip must be Yes or No for ${badVip.join(', ')}.`);
      if (blankName.length) warnings.push(`No name for ${blankName.join(', ')}. The report uses guest IDs, so this is OK.`);
      if (ev && Number.isInteger(ev.capacity) && ev.capacity > 0 && guests.length > ev.capacity)
        warnings.push(`${guests.length} guests for ${ev.capacity} seats: some guests may be waitlisted.`); // V21 (valid)
      if (ev?.host_email && emailSeen.has(ev.host_email))
        warnings.push(`The host email is also guest ${emailSeen.get(ev.host_email).join(', ')}. Report emails are never read as RSVPs.`); // V23
    }
  }

  result.event = ev;
  result.guests = guests;
  result.ok = errors.length === 0;
  return result;
}
