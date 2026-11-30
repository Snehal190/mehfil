import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

// No network: fetch is replaced so we can count which endpoints get hit.
let calls;
let modelStatusByKey;
globalThis.fetch = async (url, opts = {}) => {
  const key = opts.headers?.['x-goog-api-key'];
  const generate = String(url).includes(':generateContent');
  calls.push({ generate, key });
  if (!generate) {
    const s = modelStatusByKey[key] ?? 401;
    return { ok: s === 200, status: s, statusText: 'x', json: async () => (s === 200 ? { name: 'm' } : { error: { message: 'API key not valid' } }) };
  }
  return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify({ attendance: 'yes', reason: 'ok', opt_out: 'none', party_size: 1, party_size_clear: true, companion_names: [], dietary: [], question: null, substitute: false }) }] } }] }) };
};

const { interpretReply } = await import('../server/parser/index.js');
const { checkGeminiKeys } = await import('../server/parser/gemini.js');

beforeEach(() => { calls = []; delete process.env.PARSER; });

test('every key fails the health check: Gemini is never called, rules read the reply', async () => {
  process.env.GEMINI_API_KEYS = 'bad1,bad2';
  modelStatusByKey = {};
  await checkGeminiKeys({ force: true });
  calls = [];
  const r = await interpretReply('Yes, I will be there');
  assert.equal(r.engine, 'rules');
  assert.equal(calls.filter((c) => c.generate).length, 0);
});

test('only keys that passed the check are used', async () => {
  process.env.GEMINI_API_KEYS = 'bad1,good2,good3';
  modelStatusByKey = { good2: 200, good3: 200 };
  await checkGeminiKeys({ force: true });
  calls = [];
  const r = await interpretReply('Yes, I will be there');
  assert.equal(r.engine, 'gemini (key 2)');
  const gens = calls.filter((c) => c.generate);
  assert.equal(gens.length, 1);
  assert.equal(gens[0].key, 'good2');
  assert.equal(calls.filter((c) => !c.generate).length, 0); // healthy results are cached, not re-tested every reply
});
