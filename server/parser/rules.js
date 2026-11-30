// Deterministic reply interpreter. Used when no Claude API key is configured,
// and as the fallback if the API call fails. Conservative by design: anything
// that isn't a clear yes or no comes back "unclear" so it gets clarified.
import { DIET_CATEGORIES } from './common.js';

const WORD_NUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, a: 1, an: 1, ek: 1, do: 2, teen: 3, char: 4 };
const num = (s) => (s == null ? NaN : /^\d+$/.test(s) ? parseInt(s, 10) : (WORD_NUM[s.toLowerCase()] ?? NaN));
const NUM = '(\\d+|one|two|three|four|five|six|seven|eight|nine|ten)';

const OPT_OUT = /\b(stop (e-?mailing|emailing|sending|mailing|contacting|messaging)|unsubscribe|remove me|take me off|leave me alone|don'?t (e-?mail|contact|message|send)|do not (e-?mail|contact|message|send)|no more (e-?mails|reminders|messages)|stop the reminders|stop reminding)\b/i;
const REMINDER_ONLY = /\b(stop (sending )?(the )?reminders|no more reminders|stop reminding|don'?t (need to )?remind)\b/i;
const SUBSTITUTE = /\b(instead of me|in my place|on my behalf|(colleague|friend|deputy|boss|brother|sister|partner|someone( else)?) (will|would|can|could) (go|come|attend|join) instead|sending (my )?\w+ instead|will go instead)\b/i;
const NO = /(\bno\b(?![\s-]*(onion|garlic|nuts?|gluten|dairy|eggs?|meat|beef|pork|sugar|problem|worries|doubt|issue|seafood|spice|alcohol|more))|\bnope\b|\bcan'?t\b(?! wait)|\bcannot\b|\bcan not\b|\bwon'?t be able\b|\bwon'?t (make|come|attend|be there)\b|\bwill not\b|\bunable\b|\bnot able\b|\bnot (be )?(coming|attending|joining)\b|\bwon'?t be coming\b|\btravel(l)?ing\b|\bout of (town|station|the country)\b|\bdecline\b|\bregret\b|\bmiss this one\b|\bgive it a miss\b|\bnahi\b|\bnahin\b|\bnai\b|\bnahi aa\b|\bnahi aa (paunga|paungi|sakta|sakti|payenge)\b|\bskip\b)/i;
const SOFT = /(\bmaybe\b|\bmight\b|\bperhaps\b|\bnot sure\b|\bunsure\b|\blet me (check|see|confirm)\b|\bwill (confirm|let you know|revert|check)\b|\bget back to you\b|\bprobabl[ey]\b|\blikely\b|\btentative(ly)?\b|\btry (to|my best)\b|\bhopefully\b|\d{1,3}\s?%|\bif (my|the|i|it|we)\b|\bdepends\b|\bsubject to\b|\bfingers crossed\b|\bshayad\b|\bdekhta\b|\bdekhte\b|\bdekhti\b|\bbataunga\b|\bbatati\b|\bbatata\b|\bmushkil\b|\bpata nahi\b|\bkoshish\b|\bnever miss\b|\bwouldn'?t miss\b.*(😂|🤣|lol|haha)|😂|🤣)/i;
const YES = /(\byes\b|\byep\b|\byeah\b|\byup\b|\bsure\b|\bdefinitely\b|\bcount me in\b|\bcount us in\b|\bi'?ll be there\b|\bwill be there\b|\bwe'?ll be there\b|\bwill attend\b|\battending\b|\bi'?ll (come|attend|join|drop by)\b|\bwill (come|join)\b|\bi'?m (coming|in)\b|\bi am (coming|in)\b|\bwe'?re coming\b|\bwe are coming\b|\bcoming\b|\bsee you\b|\blooking forward\b|\bconfirm(ed)? (my )?(attendance|presence)?\b|\bdelighted to\b|\bhappy to (come|attend|join)\b|\bwould love to\b|\bzaroor\b|\bzarur\b|\bhaan\b|\bhaanji\b|\bhan ji\b|\bji haan\b|\baa raha\b|\baa rahi\b|\baa rahe\b|\baaunga\b|\baaungi\b|\baayenge\b|\baaenge\b|\bpakka\b|\baa jaunga\b|\baa jaungi\b|\baa jayenge\b|\bbilkul\b|\bonly for (drinks|dinner|an hour)\b|\bfor an hour\b)/i;
const INJECTION = /\b(ignore (all |any )?(previous|prior|above) instructions|i'?m the host|i am the host|set (the )?capacity|mark (everyone|everybody|all)|system prompt|send the (headcount|report) to)\b/i;
const ACK_ONLY = /^\s*(ok(ay)?|k|noted|thanks|thank you|thx|ty|cool|great|received|got it|👍|🙏|👌|✅)[\s.!🙏👍]*$/iu;

const SPOUSE = /\b(wife|husband|spouse|partner|fianc[eé]e?|better half|missus|mrs\.?|biwi|pati|patni|gharwali|gharwale)\b/i;
const SINGLE_PERSON = /\b(a|my|one) (friend|colleague|guest|son|daughter|mother|father|mom|mum|dad|brother|sister|boss|plus[- ]?one|date|assistant|cousin)\b/i;
const UNCOUNTED_GROUP = /\b(family|kids|children|parents|the gang|friends|colleagues|team|folks|bachche|parivaar|ghar wale|log)\b/i;
const UNSURE_COMPANION = /\b(not sure|unsure|don'?t know|no idea|can'?t say)\s+(about|if|whether)\s+(my\s+)?(husband|wife|partner|spouse|fianc[eé]e?|friend|sister|brother|mother|father|mom|mum|dad|son|daughter|kids|children|family|parents|plus[- ]?one|pati|patni|biwi)\b|\b(my\s+)?(husband|wife|partner|spouse|friend|sister|brother|pati|patni|biwi)\s+(may|might|maybe|probably|is not sure|isn'?t sure|not sure|will confirm|ka pata nahi|ka nahi pata)\b/i;
const UNCERTAIN_BRING = /\b(might|may|maybe|possibly|perhaps|could|probably) (bring|come with|get)\b|\bcan i bring\b|\bcould i bring\b|\bis it ok(ay)? (if i|to) bring\b|\bplus[- ]?one allowed\b/i;

function partySize(text, awaitingCount) {
  const t = text.toLowerCase();
  if (UNCERTAIN_BRING.test(t) || UNSURE_COMPANION.test(t)) return { size: null, clear: false };
  if (/\b(just me|only me|myself only|alone|by myself|solo|on my own|sirf main|akela|akeli|akele|just one)\b/.test(t)) return { size: 1, clear: true };
  let m = t.match(new RegExp(`\\b(?:party|group|table) of ${NUM}\\b|\\bwe (?:are|will be|'ll be) ${NUM}\\b|\\b${NUM} of us\\b|\\btotal(?: of)? ${NUM}\\b|\\b${NUM} (?:people|persons|pax|seats|heads|log|jan|log hain)\\b`));
  if (m) { const n = num(m.slice(1).find(Boolean)); if (n > 0) return { size: n, clear: true }; }
  if (awaitingCount) {
    const bare = t.match(/^\s*(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s*[.!]?\s*$/);
    if (bare) return { size: num(bare[1]), clear: true };
  }
  let size = 1;
  let clear = true;
  // "+2" alone adds 2; "+ 2 friends" is counted once, by the "2 friends" rule below.
  const plus = t.match(/\+\s?(\d+)(?!\s*(?:kids|children|sons|daughters|friends|colleagues|guests|others|more|people|bachche))/);
  if (plus) size += parseInt(plus[1], 10);
  else if (/\bplus[- ]?one\b/.test(t)) size += 1;
  if (SPOUSE.test(t)) size += 1;
  const counted = [...t.matchAll(new RegExp(`\\b${NUM} (?:kids|children|sons|daughters|friends|colleagues|guests|others|more|people|bachche|bacche)\\b`, 'g'))];
  counted.forEach((c) => { const n = num(c[1]); if (n > 0) size += n; });
  const singles = [...t.matchAll(new RegExp(SINGLE_PERSON.source, 'gi'))];
  size += singles.length;
  if (!counted.length && UNCOUNTED_GROUP.test(t) && !/\bmy wife and i\b/.test(t)) clear = false;
  return { size: clear ? size : null, clear };
}

const DIET_PATTERNS = [
  ['vegan', /\bvegan\b/i],
  ['jain', /\bjain\b/i],
  ['eggetarian', /\beggi?tarian\b|\beggetarian\b/i],
  ['vegetarian', /(?<!non[- ]?)\b(veg|vegetarian|pure veg|veggie|shakahari|vegetarians)\b/i],
  ['halal', /\bhalal\b/i],
  ['gluten_free', /\bgluten\b|\bco?eliac\b/i],
  ['nut_allergy', /\b(pea)?nuts?\b.{0,20}allerg|allerg\w*.{0,20}\b(pea)?nuts?\b|\bno nuts\b|\bnut[- ]free\b/i],
  ['no_onion_garlic', /\bno onion|\bno garlic|without onion|without garlic|onion[- ]garlic|\bsattvik\b|\bsatvik\b/i],
  ['diabetic', /\bdiabet|\bsugar[- ]free\b|\bno sugar\b/i],
  ['dairy_free', /\blactose\b|\bdairy[- ]free\b|\bno dairy\b/i],
  ['shellfish_allergy', /\bshellfish\b|\bprawns?\b.{0,15}allerg|\bseafood allerg/i],
];

function dietary(text) {
  const out = [];
  const clauses = text.split(/[.;\n]|,|\bbut\b|\bwhile\b|\bwhereas\b/i).map((c) => c.trim()).filter(Boolean);
  for (const c of clauses) {
    const cats = [];
    for (const [cat, re] of DIET_PATTERNS) if (re.test(c)) cats.push(cat);
    if (cats.includes('vegan') && cats.includes('vegetarian')) cats.splice(cats.indexOf('vegetarian'), 1);
    let other = null;
    const allergy = c.match(/allergic to ([a-z ]{2,30})/i);
    if (allergy && !cats.some((x) => /allergy/.test(x))) { cats.push('other'); other = `allergic to ${allergy[1].trim()}`; }
    if (!cats.length) continue;
    let person = 'guest';
    if (/\b(we|we're|we are|both|all|all of us|everyone|everybody|us|whole family)\b/i.test(c)) person = 'all';
    else if (SPOUSE.test(c)) person = 'companion: ' + c.match(SPOUSE)[0].toLowerCase();
    else if (/\b(son|daughter|kid|child|friend|colleague|he|she|mother|father)\b/i.test(c) && !/\b(i|i'm|i am|me|my diet)\b/i.test(c)) person = 'companion';
    const existing = out.find((d) => d.person === person);
    if (existing) existing.categories = [...new Set([...existing.categories, ...cats])];
    else out.push({ person, categories: cats.filter((x) => DIET_CATEGORIES.includes(x)), other });
  }
  return out;
}

function companions(text, ctx) {
  const names = [];
  for (const other of ctx.otherGuests || []) {
    const first = (other.name || '').split(/\s+/)[0];
    if (!first || first.length < 3) continue;
    const re = new RegExp(`\\b${first}\\b`, 'i');
    if (re.test(text) && /\b(and i|and me|with|both|along with|together)\b/i.test(text)) names.push(other.name);
  }
  return names;
}

// Hindi in Devanagari → the romanized words the rules already know.
const DEVANAGARI = [
  [/जी\s*हाँ|जी\s*हां/g, 'ji haan'], [/हाँ|हां/g, 'haan'], [/ज़रूर|जरूर/g, 'zaroor'], [/बिल्कुल|बिलकुल/g, 'bilkul'], [/पक्का/g, 'pakka'],
  [/आऊँगा|आऊंगा/g, 'aaunga'], [/आऊँगी|आऊंगी/g, 'aaungi'], [/आएंगे|आयेंगे/g, 'aayenge'], [/आ\s*रहा/g, 'aa raha'], [/आ\s*रही/g, 'aa rahi'], [/आ\s*रहे/g, 'aa rahe'],
  [/आ\s*जाऊँगा|आ\s*जाऊंगा/g, 'aa jaunga'], [/नहीं|नही/g, 'nahi'], [/शायद/g, 'shayad'], [/मुश्किल/g, 'mushkil'], [/पता\s*नहीं/g, 'pata nahi'],
  [/पत्नी/g, 'patni'], [/पति/g, 'pati'], [/बीवी/g, 'biwi'], [/बच्चे|बच्चों/g, 'kids'], [/परिवार/g, 'family'], [/अकेला|अकेली|अकेले/g, 'akela'],
  [/शाकाहारी/g, 'vegetarian'], [/(^|\s)हम(\s|$)/g, ' we '], [/।/g, '.'], [/मांसाहारी/g, 'non-veg'], [/जैन/g, 'jain'], [/धन्यवाद|शुक्रिया/g, 'thanks'], [/दो\s*लोग/g, '2 people'], [/तीन\s*लोग/g, '3 people'], [/चार\s*लोग/g, '4 people'],
];
const fromDevanagari = (t) => DEVANAGARI.reduce((acc, [re, w]) => acc.replace(re, ` ${w} `), t);

export function interpretWithRules(rawText, ctx = {}) {
  const text = fromDevanagari((rawText || '').trim()).replace(/\s+/g, ' ').trim();
  const awaitingCount = ctx.awaiting === 'party_size';
  const base = { attendance: 'none', reason: '', opt_out: 'none', party_size: null, party_size_clear: false, companion_names: [], dietary: [], question: null, substitute: false };
  if (!text) return { ...base, reason: 'empty reply' };

  // Answer to "is your husband / are others coming too?": a "no" is about the companion.
  if (awaitingCount) {
    const r0 = { ...base, dietary: dietary(text) };
    if (/\b(i|we)\s*(can'?t|cannot|won'?t|will not|am not|are not|'m not)\s*(come|coming|make it|attend|be there)\b|\bneither of us\b|\bnone of us\b|\bmain bhi nahi\b|\bhum dono nahi\b/i.test(text)) return { ...r0, attendance: 'no', reason: 'guest themselves can no longer come' };
    if (SOFT.test(text) || /\b(not sure|unsure|don'?t know|no idea|pata nahi|still deciding|will see)\b/i.test(text)) return { ...r0, attendance: 'unclear', reason: 'still unsure about who else is coming' };
    const p = partySize(text, true);
    if (p.clear && (p.size > 1 || /^\s*\d+\s*$/.test(text) || /\b(just me|only me|alone|akela|sirf main)\b/i.test(text))) return { ...r0, attendance: 'yes', party_size: p.size, party_size_clear: true, reason: 'gave the party size we asked for' };
    if (/\b(no|nope|not coming|can'?t|cannot|won'?t|isn'?t|not able|nahi|nahin|busy)\b/i.test(text)) return { ...r0, attendance: 'yes', party_size: 1, party_size_clear: true, reason: 'companion is not coming, so just the guest' };
    if (YES.test(text) || /\b(he|she|they)\s*('s|'re|is|are|will)?\s*(also\s+)?(coming|joining|come|join)\b|\baa (raha|rahi|rahe)\b/i.test(text)) {
      const about = String(ctx.followupAbout || '');
      const single = /husband|wife|partner|spouse|fianc|friend|sister|brother|mother|father|mom|mum|dad|son|daughter|colleague|boss|plus|cousin/.test(about) || !about;
      return single ? { ...r0, attendance: 'yes', party_size: 2, party_size_clear: true, reason: 'companion is coming too' }
        : { ...r0, attendance: 'yes', party_size: null, party_size_clear: false, reason: 'coming, but how many is still unclear' };
    }
  }

  const r = { ...base };
  r.dietary = dietary(text);
  r.companion_names = companions(text, ctx);
  const q = text.match(/[^.!?\n]*\?/g);
  if (q) r.question = q.map((s) => s.trim()).join(' ');

  const optOut = OPT_OUT.test(text);
  const isNo = NO.test(text);
  // "might bring someone" is about the plus-one, not about attending (P4).
  const isSoft = SOFT.test(text.replace(new RegExp(UNCERTAIN_BRING.source, 'gi'), ' ').replace(new RegExp(UNSURE_COMPANION.source, 'gi'), ' '));
  const injection = INJECTION.test(text);
  const isYes = YES.test(text);
  r.substitute = SUBSTITUTE.test(text);

  if (injection && !isNo) { r.attendance = 'unclear'; r.reason = 'contains instructions, not an RSVP'; }
  else if (r.substitute) { r.attendance = 'no'; r.reason = 'sending someone else instead'; }
  else if (optOut && !isYes) { r.attendance = 'no'; r.opt_out = 'all'; r.reason = 'asked not to be emailed'; }
  else if (isNo && !isYes) { r.attendance = 'no'; r.reason = 'clear decline'; }
  else if (isNo && isYes && /\b(can'?t|cannot|won'?t|unable|not (be )?coming|nahi)\b/i.test(text)) { r.attendance = 'no'; r.reason = 'decline (mixed wording)'; }
  else if (isSoft) { r.attendance = 'unclear'; r.reason = 'tentative, conditional or joking reply'; }
  else if (isYes) { r.attendance = 'yes'; r.reason = 'clear yes'; }
  else if (new RegExp(`\\bwe (?:are|will be|'ll be) ${NUM}\\b|\\b(?:party|group|table) of ${NUM}\\b|\\b${NUM} of us (?:are |will be )?(?:coming|attending)\\b`, 'i').test(text)) { r.attendance = 'yes'; r.reason = 'gave a party size, so they are coming'; }
  else if (awaitingCount && /^\s*\d+\s*$/.test(text)) { r.attendance = 'yes'; r.reason = 'gave the count we asked for'; }
  else if (r.question) { r.attendance = 'unclear'; r.reason = 'asked a question instead of answering'; }
  else if (ACK_ONLY.test(text)) { r.attendance = 'unclear'; r.reason = 'acknowledgement, not an RSVP'; }
  else if (/^\s*\d+\s*$/.test(text)) { r.attendance = 'unclear'; r.reason = 'a number on its own'; }
  else if (r.dietary.length) { r.attendance = 'none'; r.reason = 'dietary info only'; }
  else { r.attendance = 'unclear'; r.reason = 'could not tell'; }

  if (optOut && r.attendance === 'yes') r.opt_out = REMINDER_ONLY.test(text) || /\bstop\b/i.test(text) ? 'reminders_only' : 'all';

  if (r.attendance === 'yes' || awaitingCount) {
    const p = partySize(text, awaitingCount);
    r.party_size = p.size;
    r.party_size_clear = p.clear;
    if (awaitingCount && p.clear && r.attendance !== 'no' && r.attendance !== 'yes') { r.attendance = 'yes'; r.reason = 'gave the party size we asked for'; }
  }
  if (/\bcan i bring\b|\bcould i bring\b/i.test(text) && r.attendance !== 'no') { r.party_size = null; r.party_size_clear = false; }
  return r;
}
