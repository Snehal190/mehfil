// Every subject starts with [EVENT_ID] (case M7). Guest emails also carry
// [GUEST_ID] so a reply from an assistant's address still matches (M3).
// Guests are always written to in English, warmly. Each guest email has a
// designed HTML version (what people see) and a plain-text version (fallback).
import { DIET_LABELS } from '../parser/common.js';

const ev = (e) => e.name || e.event_code;
const first = (g) => (g.name ? g.name.split(' ')[0] : '');
const hi = (g) => (g.name ? `Dear ${first(g)},` : 'Hello,');
const gsub = (e, g, text) => `[${e.event_code}] [${g.guest_code}] ${text}`;
const PUBLIC_URL = () => (process.env.PUBLIC_URL
  || (process.env.VERCEL_PROJECT_PRODUCTION_URL && `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`)
  || `http://localhost:${process.env.PORT || 3000}`).replace(/\/$/, '');
const rsvpUrl = (g) => (g.rsvp_token ? `${PUBLIC_URL()}/rsvp/${g.rsvp_token}` : null);
// Guests can answer by plain email when we read the inbox (Gmail SMTP + IMAP).
const canReplyByEmail = () => Boolean(process.env.SMTP_HOST && process.env.SMTP_PASS && process.env.IMAP_HOST
  && (String(process.env.MAIL_PROVIDER || '').toLowerCase() === 'smtp' || !process.env.RESEND_API_KEY));
const ist = (t) => new Date(t).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
const h = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// One email = { eyebrow, title, paras[], list[], button, note, sign } -> { body (text), html }
function compose(g, { eyebrow, title, paras = [], list = [], button, note, preheader }) {
  const url = rsvpUrl(g);
  const text = [
    hi(g), '',
    ...paras.flatMap((p) => [p, '']),
    ...(list.length ? [...list.map((l, i) => `${i + 1}. ${l}`), ''] : []),
    ...(button && url ? [`${button}: ${url}`, ''] : []),
    ...(note ? [note, ''] : []),
    'With warmth,', 'Team Mehfil, on behalf of your host',
  ].join('\n');

  const pink = '#f3a6c0', rose = '#c2557a', ink = '#1f1418', cream = '#fcfbf9';
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${h(title)}</title></head>
<body style="margin:0;padding:0;background:${cream};">
<span style="display:none;max-height:0;overflow:hidden;opacity:0">${h(preheader || paras[0] || '')}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${cream};padding:32px 12px;">
<tr><td align="center">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:20px;overflow:hidden;border:1px solid #f4dbe4;">
    <tr><td style="background:linear-gradient(135deg,#f9c9d8,${pink});background-color:${pink};padding:34px 36px 30px;text-align:center;">
      <div style="font-family:Georgia,'Times New Roman',serif;font-style:italic;font-weight:bold;font-size:28px;color:#f2bf1d;text-shadow:0 1px 1px rgba(90,50,0,.45);">Mehfil</div>
      <div style="font-family:Arial,Helvetica,sans-serif;font-size:11px;letter-spacing:4px;text-transform:uppercase;color:#7a2a48;margin-top:18px;">${h(eyebrow)}</div>
      <div style="font-family:Georgia,'Times New Roman',serif;font-size:32px;line-height:1.15;color:${ink};margin-top:8px;">${h(title)}</div>
    </td></tr>
    <tr><td style="padding:32px 36px 8px;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.6;color:#3f2a31;">
      <p style="margin:0 0 16px;font-family:Georgia,'Times New Roman',serif;font-size:19px;color:${ink};">${h(hi(g))}</p>
      ${paras.map((p) => `<p style="margin:0 0 16px;">${h(p)}</p>`).join('')}
      ${list.length ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:4px 0 20px;width:100%;">${list.map((l, i) => `<tr><td style="width:34px;vertical-align:top;padding:6px 0;"><div style="width:26px;height:26px;border-radius:13px;background:#fdeef3;color:${rose};font-family:Georgia,serif;font-size:14px;line-height:26px;text-align:center;">${i + 1}</div></td><td style="padding:8px 0;">${h(l)}</td></tr>`).join('')}</table>` : ''}
      ${button && url ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px auto 22px;"><tr><td style="border-radius:999px;background:${ink};"><a href="${h(url)}" style="display:inline-block;padding:15px 34px;font-family:Arial,Helvetica,sans-serif;font-size:14px;letter-spacing:2px;text-transform:uppercase;color:#ffffff;text-decoration:none;border-radius:999px;">${h(button)}</a></td></tr></table>` : ''}
      ${note ? `<p style="margin:0 0 16px;font-size:14px;color:#7a6a70;font-style:italic;">${h(note)}</p>` : ''}
      <p style="margin:24px 0 0;font-family:Georgia,'Times New Roman',serif;font-style:italic;color:${rose};font-size:17px;">With warmth,<br>Team Mehfil</p>
      <p style="margin:2px 0 26px;font-size:13px;color:#9a8a90;">on behalf of your host</p>
    </td></tr>
    <tr><td style="background:#fdf3f6;padding:16px 36px;text-align:center;font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#9a8a90;">
      You're receiving this because you're on the guest list. Reply in English or Hindi, whatever feels natural.
    </td></tr>
  </table>
</td></tr></table></body></html>`;
  return { body: text, html };
}

export function inviteEmail(e, g, closesAt) {
  return {
    subject: gsub(e, g, `You're invited: ${ev(e)}`),
    ...compose(g, {
      eyebrow: "You're invited",
      title: ev(e),
      preheader: `There's a seat at ${ev(e)} with your name on it.`,
      paras: [
        `There's a seat at ${ev(e)} with your name on it, and honestly, the evening just won't feel complete without you. Good food, good company, and a room that glows a little brighter when you walk in.`,
        `Would you let us know by ${ist(closesAt)} (IST)?`,
      ],
      list: ['Will you be joining us?', 'Bringing anyone along? How many of you in total?', 'Anything you don\'t eat? (veg, Jain, vegan, allergies…)'],
      button: 'Reply to the invitation',
      note: canReplyByEmail()
        ? 'Tap the button, or simply reply to this email in your own words, in English or Hindi. We\'ll confirm your seat once RSVPs close.'
        : 'Just tap the button and answer in your own words, in English or Hindi. We\'ll confirm your seat once RSVPs close.',
    }),
  };
}

export function reminderEmail(e, g, n, { unclear = false } = {}) {
  if (unclear) {
    return {
      subject: gsub(e, g, n > 1 ? `Last little check: can we count on you?` : `Just checking in: can we count on you?`),
      ...compose(g, {
        eyebrow: n > 1 ? 'One last little check' : 'Just checking in',
        title: 'Can we count on you?',
        paras: [`Thank you again for your note about ${ev(e)}. We'd still love a simple yes or no, so we can keep a seat (and a plate!) ready for you.`],
        list: ['Yes or no?', 'If yes, how many of you in total?', 'Any dietary needs?'],
        button: 'Send a quick answer',
        note: n > 1 ? 'This is our last little nudge before RSVPs close.' : null,
      }),
    };
  }
  return {
    subject: gsub(e, g, n > 1 ? `We'd still love to see you at ${ev(e)}` : `Saving a seat for you? ${ev(e)}`),
    ...compose(g, {
      eyebrow: n > 1 ? 'A last gentle nudge' : 'A gentle nudge',
      title: 'Saving a seat for you?',
      paras: [`We haven't heard from you yet about ${ev(e)}, and it wouldn't feel quite complete without you.`],
      list: ['Can you make it?', 'How many of you, including you?', 'Any dietary needs?'],
      button: 'Reply to the invitation',
      note: n > 1 ? 'This is our last little nudge, promise.' : null,
    }),
  };
}

export function clarifyEmail(e, g, reason, question, about = null) {
  const askCount = reason === 'party_size';
  const paras = [];
  if (question) paras.push('Thank you for your question. Your host will share those details with you personally.');
  paras.push(askCount
    ? (about
      ? `We're so happy you're coming to ${ev(e)}, and your seat is saved! You weren't sure yet whether ${about} could join. Any update? Just let us know so we can set the table just right.`
      : `How lovely that you're coming to ${ev(e)}! So we can set the table just right, could you tell us how many of you there will be?`)
    : `Thank you so much for getting back to us about ${ev(e)}. We couldn't quite tell if that was a yes or a no, and we'd hate to get it wrong.`);
  return {
    subject: gsub(e, g, askCount ? (about ? `Will ${about} be joining you?` : 'How many of you should we expect?') : 'Can we count on you?'),
    ...compose(g, {
      eyebrow: askCount ? 'One small thing' : 'Just to be sure',
      title: askCount ? (about ? `Is ${about.replace(/^your /, 'your ')} coming too?` : 'How many of you?') : 'Can we count on you?',
      paras,
      list: askCount ? [about ? `Is ${about} coming too? (yes / no)` : 'How many people in total, including you?', 'Any dietary needs for your guests?'] : ['Yes or no?', 'If yes, how many of you in total?', 'Any dietary needs?'],
      button: askCount ? 'Tell us how many' : 'Send a quick yes or no',
      note: askCount ? "We'll only ask this once." : "We'll only ask this once. If we don't hear a clear answer before RSVPs close, we sadly won't be able to hold a seat.",
    }),
  };
}

export function ackEmail(e, g, partySize, { updated = false, capacity = null } = {}) {
  if (updated) {
    const over = capacity && partySize > capacity && !g.vip; // never talk waitlists with a VIP
    return {
      subject: gsub(e, g, `Your RSVP is updated: ${partySize === 1 ? 'just you' : `${partySize} people`}`),
      ...compose(g, {
        eyebrow: 'RSVP updated',
        title: partySize === 1 ? 'Got it: just you' : `Got it: ${partySize} of you`,
        paras: [
          `Thanks for letting us know. We've updated your RSVP for ${ev(e)} to ${partySize === 1 ? 'just you' : `${partySize} people in total, including you`}.`,
          over
            ? `That's more than the ${capacity} seats at the venue, so we can't promise everyone a seat. Seats are given when RSVPs close, and we'll tell you clearly if your party is on the waitlist.`
            : "We'll confirm your seats once RSVPs close. Changed your plans again? Just use the button below.",
        ],
        button: 'Update my reply',
      }),
    };
  }
  return {
    subject: gsub(e, g, `Yay, we're so happy you're coming!`),
    ...compose(g, {
      eyebrow: 'You said yes',
      title: 'Yay, see you soon!',
      paras: [`That's wonderful news. We've noted that you'll be joining us at ${ev(e)}${partySize > 1 ? `, ${partySize} of you in total` : ''}.`, "We'll confirm your seat once RSVPs close. Changed your plans? Just use the button below."],
      button: 'Update my reply',
    }),
  };
}

export function confirmEmail(e, g, partySize) {
  return {
    subject: gsub(e, g, `It's official: see you at ${ev(e)}!`),
    ...compose(g, {
      eyebrow: "It's official", title: 'See you there!',
      paras: [`Your place at ${ev(e)} is confirmed${partySize > 1 ? ` for ${partySize} people` : ''}. We truly can't wait to celebrate with you. Your host will share the final details soon.`],
    }),
  };
}

export function waitlistEmail(e, g, partySize, seated = 0) {
  const waiting = partySize - seated;
  const partial = seated > 0;
  return {
    subject: gsub(e, g, partial ? `Your seats for ${ev(e)}: ${seated} confirmed, ${waiting} on the waitlist` : `You're on the waitlist for ${ev(e)}`),
    ...compose(g, {
      eyebrow: 'A full house', title: partial ? `${seated} seats confirmed` : "You're on the waitlist",
      paras: partial ? [
        `Thank you so much for wanting to bring everyone. So many people said yes that ${ev(e)} is now full.`,
        `We've confirmed ${seated} of your ${partySize} seats. The other ${waiting} ${waiting === 1 ? 'is' : 'are'} on the waitlist, and we will let you know soon if more places open up.`,
        `Please only bring ${seated === 1 ? 'yourself' : `${seated} people in total, including you,`} unless the host confirms more.`,
        'Our host will get in touch with you.',
      ] : [
        `Thank you so much for wanting to be there. So many people said yes that ${ev(e)} is now full, so your seat${partySize > 1 ? 's are' : ' is'} not confirmed yet.`,
        `You're on the waitlist${partySize > 1 ? ` (party of ${partySize})` : ''}, and we will let you know soon if a place opens up. Please don't come to the venue unless the host confirms a place for you.`,
        'Our host will get in touch with you.',
        "We're sorry, and we hope to celebrate with you very soon.",
      ],
    }),
  };
}

export function escalationEmail(e, g, detail) {
  return {
    subject: `[${e.event_code}] ESCALATION [${g.guest_code}]`,
    body: `A VIP guest needs your decision.

Guest: ${g.guest_code}${g.name ? ` (${g.name})` : ''} <${g.email}>
Status: ${detail}

This VIP is NOT counted in the final headcount. If you'd like to hold a seat for them, please let the caterer know yourself.
The final headcount email follows separately.`,
  };
}

export function vipNotComingEmail(e, g, said) {
  return {
    subject: `[${e.event_code}] VIP NOT COMING [${g.guest_code}]`,
    body: `Heads up: a VIP has said they can't make it.

Guest: ${g.guest_code}${g.name ? ` (${g.name})` : ''} <${g.email}>
What they said: "${String(said || '').slice(0, 300)}"

They are counted as NOT attending. This one is your call: you may want to reach out to them personally.
We won't email them again.`,
  };
}

export function reportAlertEmail(e, problems) {
  return {
    subject: `[${e.event_code}] Final headcount needs your attention`,
    body: `RSVPs have closed, but the final headcount failed its own checks, so we have NOT sent a number you might pass to the caterer.

What went wrong:
${problems.map((p) => `- ${p}`).join('\n')}

Please look at the Mehfil dashboard before ordering food.`,
  };
}

export function rejectionEmail(eventCode, fileName, errors, warnings) {
  return {
    subject: `[${eventCode || 'NO-EVENT-ID'}] Upload rejected: please fix the guest file`,
    body: `Your file "${fileName}" was not accepted, so no emails have gone to any guest yet.

Please fix the following and upload it again:
${errors.map((x, i) => `${i + 1}. ${x}`).join('\n')}
${warnings.length ? `\nAlso worth checking:\n${warnings.map((x) => `- ${x}`).join('\n')}\n` : ''}`,
  };
}

export function startedEmail(e, count, closesAt, warnings) {
  return {
    subject: `[${e.event_code}] Invitations are out: ${count} guests invited`,
    body: `Invitations for ${ev(e)} have gone out to ${count} guests.
RSVPs close at ${ist(closesAt)} (IST). You'll get one "Final headcount" email then.
${warnings.length ? `\nWarnings:\n${warnings.map((w) => `- ${w}`).join('\n')}\n` : ''}`,
  };
}

export function finalReportEmail(e, guests, total, dietCounts, notes) {
  const lines = guests.map((g) => `${g.guest_code} | ${g.final_status} | ${g.final_count}`);
  const diet = Object.entries(dietCounts).filter(([, n]) => n > 0)
    .map(([k, n]) => `${k.startsWith('Other:') ? k : (DIET_LABELS[k] || k)}: ${n}`);
  return {
    subject: `[${e.event_code}] Final headcount`,
    body: `${lines.join('\n')}

Total headcount (including plus-ones): ${total}
Venue capacity: ${e.capacity}

Dietary requirements (attending seats only):
${diet.length ? diet.join('\n') : 'None'}
${notes.length ? `\nNotes for the host:\n${notes.map((n) => `- ${n}`).join('\n')}\n` : ''}`,
  };
}
