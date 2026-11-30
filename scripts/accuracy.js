// Runs the tricky-reply corpus through the live reply reader (Gemini/Claude, as configured).
// Usage: npm run accuracy
import { CORPUS, COUNT_UNCLEAR, FOLLOWUP } from '../test/corpus.js';
import { interpretReply } from '../server/parser/index.js';
import { checkGeminiKeys } from '../server/parser/gemini.js';

await checkGeminiKeys({ force: true });
const jobs = [...CORPUS.map(([t, a, n]) => ({ t, a, n })), ...COUNT_UNCLEAR.map((t) => ({ t, countUnclear: true })),
  ...FOLLOWUP.map(([t, a, n]) => ({ t, a, n, ctx: { awaiting: 'party_size', followupAbout: 'your husband' } }))];
const wrong = [];
let i = 0;
async function worker() {
  while (i < jobs.length) {
    const j = jobs[i++];
    const { result: r, engine } = await interpretReply(j.t, j.ctx || {});
    const a = r.attendance === 'none' ? 'unclear' : r.attendance;
    // In a follow-up, "guest coming, companion still unknown" leads to the same outcome as "unclear" (guest only).
    const sameOutcome = j.ctx && j.a === 'unclear' && r.attendance === 'yes' && !r.party_size_clear;
    const ok = sameOutcome || j.countUnclear ? (a !== 'no' && !r.party_size_clear) || a === 'unclear' : a === j.a && (j.a !== 'yes' || r.party_size === j.n);
    if (!ok) wrong.push(`${engine}: "${j.t}" -> ${r.attendance}/${r.party_size} (${r.reason})${j.countUnclear ? ' expected count unclear' : ` expected ${j.a}/${j.n}`}`);
  }
}
await Promise.all(Array.from({ length: 4 }, worker));
console.log(`${jobs.length - wrong.length}/${jobs.length} correct`);
wrong.forEach((w) => console.log('  ✗', w));
process.exit(wrong.length ? 1 : 0);
