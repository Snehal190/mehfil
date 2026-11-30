import { interpretWithRules } from './rules.js';
import { interpretWithClaude, llmAvailable } from './llm.js';
import { interpretWithGemini, geminiConfigured } from './gemini.js';
import { ReplySchema } from './common.js';

export { stripQuoted, isAutoReply, isBounce, DIET_LABELS, DIET_CATEGORIES } from './common.js';

export function parserName() {
  if (geminiConfigured()) return 'gemini';
  if (llmAvailable()) return 'claude';
  return 'rules';
}

// Returns { result, engine }. AI first when configured; rules on any failure.
export async function interpretReply(text, ctx = {}) {
  const name = parserName();
  if (name !== 'rules') {
    try {
      const raw = name === 'gemini' ? await interpretWithGemini(text, ctx) : await interpretWithClaude(text, ctx);
      const engine = raw._key ? `gemini (key ${raw._key})` : name;
      return { result: ReplySchema.parse(raw), engine };
    } catch (e) {
      console.warn(`[parser] ${name} unavailable, using rules:`, e.message);
    }
  }
  return { result: interpretWithRules(text, ctx), engine: 'rules' };
}
