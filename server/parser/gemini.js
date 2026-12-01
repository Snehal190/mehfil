// Gemini reply interpreter with a key pool and a health check.
//
// Before ANY generateContent call (the one that costs tokens), each key is
// tested with a free metadata request (GET models/<model>). Only keys that
// passed are used. If no key passes, Gemini is never called and the rules
// engine reads the reply instead.
import { SYSTEM, buildPrompt } from './llm.js';
import { DIET_CATEGORIES } from './common.js';

const BASE = 'https://generativelanguage.googleapis.com/v1beta';
const MODEL = () => process.env.GEMINI_MODEL || 'gemini-3.8-flash';
const OK_TTL = 10 * 60_000;       // re-test a healthy key every 10 min
const RETRY_BAD = 2 * 60_000;     // re-test a failing (non-401) key after 2 min
const CALL_TIMEOUT = 12_000;       // a guest is waiting on the reply page: never hold them long
const COOLDOWN = 60_000;          // rate-limited key rests for a minute

const keys = () => (process.env.GEMINI_API_KEYS || process.env.GEMINI_API_KEY || '')
  .split(/[\s,]+/).map((k) => k.trim()).filter(Boolean);

// index -> { status: 'unknown'|'ok'|'invalid'|'error'|'cooling', checkedAt, detail, until }
const health = new Map();
const mask = (k) => `${k.slice(0, 3)}…${k.slice(-4)}`;

export const geminiConfigured = () => process.env.PARSER !== 'rules' && keys().length > 0;

async function testKey(key) {
  try {
    const r = await fetch(`${BASE}/models/${MODEL()}`, { headers: { 'x-goog-api-key': key }, signal: AbortSignal.timeout(10_000) });
    if (r.ok) return { status: 'ok', detail: `${MODEL()} available` };
    const body = await r.json().catch(() => ({}));
    const msg = body?.error?.message || r.statusText;
    if (r.status === 400 || r.status === 401 || r.status === 403) return { status: 'invalid', detail: `HTTP ${r.status}: ${msg}` };
    if (r.status === 404) return { status: 'error', detail: `Model ${MODEL()} not available to this key` };
    if (r.status === 429) return { status: 'cooling', detail: 'Rate limited', until: Date.now() + COOLDOWN };
    return { status: 'error', detail: `HTTP ${r.status}: ${msg}` };
  } catch (e) {
    return { status: 'error', detail: `Network: ${e.message}` };
  }
}

// Test every key (force = ignore cached results). Returns a masked report.
export async function checkGeminiKeys({ force = false } = {}) {
  const list = keys();
  const now = Date.now();
  await Promise.all(list.map(async (k, i) => {
    const h = health.get(i);
    const fresh = h && (
      (h.status === 'ok' && now - h.checkedAt < OK_TTL) ||
      h.status === 'invalid' ||
      (h.status === 'error' && now - h.checkedAt < RETRY_BAD) ||
      (h.status === 'cooling' && now < h.until));
    if (!force && fresh) return;
    health.set(i, { ...(await testKey(k)), checkedAt: Date.now() });
  }));
  return geminiStatus();
}

export function geminiStatus() {
  return {
    model: MODEL(),
    keys: keys().map((k, i) => ({ key: `Key ${i + 1} (${mask(k)})`, ...(health.get(i) || { status: 'unknown' }) })),
    usable: keys().some((_, i) => health.get(i)?.status === 'ok'),
  };
}

const SCHEMA = {
  type: 'object',
  properties: {
    attendance: { type: 'string', enum: ['yes', 'no', 'unclear', 'none'] },
    reason: { type: 'string' },
    opt_out: { type: 'string', enum: ['all', 'reminders_only', 'none'] },
    party_size: { type: ['integer', 'null'] },
    party_size_clear: { type: 'boolean' },
    companion_names: { type: 'array', items: { type: 'string' } },
    dietary: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          person: { type: 'string' },
          categories: { type: 'array', items: { type: 'string', enum: DIET_CATEGORIES } },
          other: { type: ['string', 'null'] },
        },
        required: ['person', 'categories', 'other'],
      },
    },
    question: { type: ['string', 'null'] },
    substitute: { type: 'boolean' },
  },
  required: ['attendance', 'reason', 'opt_out', 'party_size', 'party_size_clear', 'companion_names', 'dietary', 'question', 'substitute'],
};

export async function interpretWithGemini(text, ctx = {}) {
  await checkGeminiKeys(); // cheap: uses cached results unless stale
  const list = keys();
  const healthy = list.map((k, i) => [k, i]).filter(([, i]) => health.get(i)?.status === 'ok');
  if (!healthy.length) throw new Error('No Gemini key passed the health check; skipping the API call');

  let lastErr;
  for (const [key, i] of healthy) {
    const r = await fetch(`${BASE}/models/${MODEL()}:generateContent`, {
      method: 'POST',
      headers: { 'x-goog-api-key': key, 'content-type': 'application/json' },
      signal: AbortSignal.timeout(CALL_TIMEOUT),
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM }] },
        contents: [{ role: 'user', parts: [{ text: buildPrompt(text, ctx) }] }],
        generationConfig: {
          temperature: 0,
          maxOutputTokens: 4096,
          responseMimeType: 'application/json',
          responseJsonSchema: SCHEMA,
        },
      }),
    }).catch((e) => ({ ok: false, status: 0, json: async () => ({ error: { message: e.message } }) }));
    const body = await r.json().catch(() => ({}));
    if (r.ok) {
      const part = body?.candidates?.[0]?.content?.parts?.filter((p) => !p.thought && p.text).pop();
      if (!part) { lastErr = new Error(`Empty Gemini response (${body?.candidates?.[0]?.finishReason || 'no candidate'})`); continue; }
      return { ...JSON.parse(part.text), _key: i + 1 };
    }
    const msg = body?.error?.message || `HTTP ${r.status}`;
    lastErr = new Error(msg);
    // Take the key out of rotation so the next reply doesn't waste a call on it.
    if (r.status === 401 || r.status === 403) health.set(i, { status: 'invalid', detail: msg, checkedAt: Date.now() });
    else if (r.status === 429) health.set(i, { status: 'cooling', detail: 'Rate limited', checkedAt: Date.now(), until: Date.now() + COOLDOWN });
    else if (r.status === 0) { health.set(i, { status: 'error', detail: msg, checkedAt: Date.now() }); break; } // slow/unreachable: another key won't be faster
    else if (r.status >= 500) health.set(i, { status: 'error', detail: msg, checkedAt: Date.now() });
    else break; // 400 etc: request problem, another key won't help
  }
  throw lastErr || new Error('Gemini failed');
}
