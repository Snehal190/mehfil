// A built-in sample event so a fresh install (or a fresh Vercel instance) shows what
// a finished gathering looks like. It runs through the real engine with the offline
// rules reader, but it is flagged as a sample: no email is ever sent for it.
import { getDb } from './db.js';
import * as E from './engine.js';

const MIN = 60_000;
const GUESTS = [
  // code, name, vip, minute of first reply, reply, (minute, follow-up answer)
  ['G001', 'Neha Joshi', true, 2, "Yes! Coming with my husband. I'm Jain, he eats everything"],
  ['G002', 'Raj Patil', false, 3, 'Haan, aa raha hoon'],
  ['G003', 'Aarti Iyer', false, 4, 'Coming with my wife and 2 kids, all veg'],
  ['G004', 'Vikram Rao', false, 5, 'Maybe, let me check my calendar'],
  ['G005', 'Priya Deshpande', false, 6, "Sorry, I'm travelling that week"],
  ['G006', 'Sameer Mehta', true, null, null],
  ['G007', 'Anjali Gokhale', true, 8, "Sorry, I won't be able to come"],
  ['G008', 'Kavya Shah', false, 9, "I'm coming for sure, not sure about my husband", 26, "Yes, he's coming too"],
  ['G009', 'Arjun Nair', false, 12, 'Yes +1, vegan'],
  ['G010', 'Meera Joshi', false, 13, 'Count me in!'],
  ['G011', 'Karan Rao', false, 14, '👍', 31, 'Yes, see you there'],
  ['G012', 'Isha Deshpande', false, null, null],
];

export async function seedSampleIfEmpty() {
  const d = getDb();
  if (d.prepare('SELECT count(*) c FROM events').get().c > 0) return false;

  const realNow = E.clock.now;
  const realParser = process.env.PARSER;
  const start = Date.now() - 3 * 60 * MIN;
  let t = start;
  E.clock.now = () => t;
  process.env.PARSER = 'rules'; // offline reader: seeding never spends AI tokens
  try {
    const v = {
      ok: true, errors: [], warnings: ['12 guests for 10 seats: some guests may be waitlisted.'],
      event: { event_code: 'EV-00', name: 'Annual Client Dinner (sample)', capacity: 10, host_email: 'host@example.com', gap: 15, window: 45 },
      guests: GUESTS.map(([code, name, vip], i) => ({ guest_code: code, name, email: `${name.split(' ')[0].toLowerCase()}.${code.toLowerCase()}@example.com`, vip, row_order: i })),
    };
    const { id } = E.createEvent(v, 'sample_guest_list.xlsx', { minuteMs: MIN });
    d.prepare('UPDATE events SET is_sample = 1 WHERE id = ?').run(id); // before anything can be dispatched

    const steps = [];
    for (const [code, name, , m1, r1, m2, r2] of GUESTS) {
      const email = `${name.split(' ')[0].toLowerCase()}.${code.toLowerCase()}@example.com`;
      if (m1 != null) steps.push([m1, email, r1]);
      if (m2 != null) steps.push([m2, email, r2]);
    }
    steps.sort((a, b) => a[0] - b[0]);
    for (let minute = 0, i = 0; minute <= 45; minute++) {
      t = start + minute * MIN;
      E.tick();
      while (i < steps.length && steps[i][0] === minute) {
        const [, from, body] = steps[i++];
        await E.handleInbound({ from, subject: 'Re: invitation', body, messageId: `<sample.${minute}.${i}@mehfil>` });
      }
    }
    d.prepare(`UPDATE messages SET status = 'sample', error = NULL WHERE event_id = ?`).run(id);
    return true;
  } finally {
    E.clock.now = realNow;
    if (realParser === undefined) delete process.env.PARSER; else process.env.PARSER = realParser;
  }
}
