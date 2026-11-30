import { z } from 'zod';

export const DIET_CATEGORIES = [
  'vegetarian', 'vegan', 'jain', 'eggetarian', 'halal', 'gluten_free', 'nut_allergy',
  'no_onion_garlic', 'diabetic', 'dairy_free', 'shellfish_allergy', 'other',
];

export const DIET_LABELS = {
  vegetarian: 'Vegetarian', vegan: 'Vegan', jain: 'Jain', eggetarian: 'Eggetarian', halal: 'Halal',
  gluten_free: 'Gluten-free', nut_allergy: 'Nut allergy', no_onion_garlic: 'No onion/garlic',
  diabetic: 'Diabetic', dairy_free: 'Dairy-free', shellfish_allergy: 'Shellfish allergy', other: 'Other',
};

// What the interpreter (LLM or rules) returns. It only DESCRIBES the reply;
// all decisions (status, seats, who gets emailed) are made in code.
export const ReplySchema = z.object({
  attendance: z.enum(['yes', 'no', 'unclear', 'none']),
  reason: z.string(),
  opt_out: z.enum(['all', 'reminders_only', 'none']),
  party_size: z.number().int().nullable(),
  party_size_clear: z.boolean(),
  companion_names: z.array(z.string()),
  dietary: z.array(z.object({
    person: z.string(),
    categories: z.array(z.enum(DIET_CATEGORIES)),
    other: z.string().nullable(),
  })),
  question: z.string().nullable(),
  substitute: z.boolean(),
});

// M5 — keep only the guest's new text; drop the quoted invite underneath.
export function stripQuoted(body = '') {
  const lines = String(body).replace(/\r\n/g, '\n').split('\n');
  const out = [];
  for (const line of lines) {
    const l = line.trim();
    if (/^On .{4,200}wrote:?$/i.test(l)) break;
    if (/^-{2,}\s*(Original Message|Forwarded message)\s*-{2,}/i.test(l)) break;
    if (/^From:\s.+/i.test(l) && out.length) break;
    if (/^_{5,}$/.test(l)) break;
    if (l.startsWith('>')) continue;
    if (/^--\s*$/.test(line)) break; // signature delimiter
    if (/^Sent from my (iPhone|Android|phone|iPad)/i.test(l)) break;
    out.push(line);
  }
  return out.join('\n').trim();
}

// M1 / E5 — out-of-office and other auto-replies are not RSVPs.
export function isAutoReply({ subject = '', body = '', headers = {} } = {}) {
  const h = Object.fromEntries(Object.entries(headers || {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
  if (h['auto-submitted'] && h['auto-submitted'] !== 'no') return true;
  if (h['x-autoreply'] || h['x-autorespond'] || /auto_reply|bulk|junk/i.test(h.precedence || '')) return true;
  if (/^(auto(matic)?[ -]?reply|out of (the )?office|autoreply|away from|on leave|ooo\b)/i.test(subject.trim())) return true;
  if (/\b(out of (the )?office|I am (currently )?away|on annual leave|limited access to (my )?email|automatic reply)\b/i.test(body) && body.length < 1200) return true;
  return false;
}

// M2 / E4 — delivery failures.
export function isBounce({ from = '', subject = '' } = {}) {
  return /mailer-daemon|postmaster/i.test(from) ||
    /(undeliverable|delivery status notification|mail delivery (failed|subsystem)|returned mail|delivery failure|address not found)/i.test(subject);
}
