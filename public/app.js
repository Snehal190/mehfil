const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const api = async (url, opts) => {
  const r = await fetch(url, opts);
  const j = await r.json().catch(() => ({}));
  if (!r.ok && r.status !== 422) throw new Error(j.error || r.statusText);
  return j;
};
let config = {};

/* ---------- reveal on scroll ---------- */
const io = new IntersectionObserver((entries) => entries.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }), { threshold: 0.12 });
const observe = (root = document) => root.querySelectorAll('.reveal:not(.in)').forEach((el) => io.observe(el));

/* ---------- party bits: bunting, floating confetti, bursts, envelopes ---------- */
const PARTY = ['#f6b6cb', '#e47fa2', '#e8b931', '#fdba74', '#fcfbf9', '#c2557a'];
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const rnd = (a, b) => a + Math.random() * (b - a);

function buildBunting() {
  const el = $('.bunting'); if (!el) return;
  const sag = 9, garlands = 2, perGarland = 11;
  let path = '', flags = '';
  for (let g = 0; g < garlands; g++) {
    const x0 = (g * 100) / garlands, x1 = ((g + 1) * 100) / garlands;
    path += `M${x0},2 Q${(x0 + x1) / 2},${2 + sag * 2} ${x1},2 `;
    for (let i = 1; i < perGarland; i++) {
      const t = i / perGarland;
      const y = 2 + 4 * sag * t * (1 - t);
      flags += `<span class="flag" style="left:calc(${x0 + (x1 - x0) * t}% - 11px);top:${y}px;background:${PARTY[(i + g) % PARTY.length]};animation-delay:${-rnd(0, 4)}s"></span>`;
    }
  }
  el.innerHTML = `<svg viewBox="0 0 100 40" preserveAspectRatio="none"><path d="${path}" fill="none" stroke="rgba(255,255,255,.45)" stroke-width="1" vector-effect="non-scaling-stroke"/></svg>${flags}`;
}

function floatConfetti() {
  const el = $('.confetti-float'); if (!el || reduced) return;
  el.innerHTML = Array.from({ length: 26 }, () => `<i class="${Math.random() < .35 ? 'round' : ''}" style="left:${rnd(0, 100)}%;background:${PARTY[Math.floor(rnd(0, PARTY.length))]};animation-duration:${rnd(9, 18)}s;animation-delay:${-rnd(0, 18)}s;opacity:${rnd(.35, .8)}"></i>`).join('');
}

function burst(x, y, n = 70) {
  if (reduced) return;
  const layer = document.createElement('div');
  layer.className = 'burst-layer';
  document.body.appendChild(layer);
  for (let i = 0; i < n; i++) {
    const p = document.createElement('i');
    p.style.left = `${x}px`; p.style.top = `${y}px`;
    p.style.background = PARTY[i % PARTY.length];
    if (Math.random() < .3) p.style.borderRadius = '50%';
    layer.appendChild(p);
    const ang = rnd(-Math.PI * 0.95, -Math.PI * 0.05), v = rnd(180, 420);
    const dx = Math.cos(ang) * v, dy = Math.sin(ang) * v;
    p.animate([
      { transform: 'translate(-50%,-50%) rotate(0)', opacity: 1 },
      { transform: `translate(${dx}px, ${dy}px) rotate(${rnd(180, 540)}deg)`, opacity: 1, offset: 0.55 },
      { transform: `translate(${dx * 1.25}px, ${dy + rnd(260, 420)}px) rotate(${rnd(540, 900)}deg)`, opacity: 0 },
    ], { duration: rnd(1400, 2200), easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'forwards' });
  }
  setTimeout(() => layer.remove(), 2400);
}
const burstFrom = (el, n) => { if (!el) return; const r = el.getBoundingClientRect(); burst(r.left + r.width / 2, r.top + r.height * 0.45, n); };

function wireEnvelope(env, onOpen) {
  const open = () => {
    if (env.classList.contains('open')) return;
    env.classList.add('open');
    env.setAttribute('aria-label', 'Invitation opened');
    setTimeout(() => burstFrom(env, 80), 380);
    setTimeout(() => onOpen?.(), 1100);
  };
  env.addEventListener('click', open);
  env.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
}

/* ---------- mood: happier as more people come ---------- */
const MOODS = [
  [0, '😢', "No one has said yes yet. Give it a little time."],
  [0.01, '😟', 'Feels a little quiet so far…'],
  [0.25, '😐', 'Slowly warming up.'],
  [0.45, '🙂', 'The room is filling up nicely.'],
  [0.7, '😄', 'What a lovely crowd!'],
  [0.9, '🥳', 'A full house. The room will be glowing!'],
];
const moodFor = (ratio) => MOODS.reduce((m, cur) => (ratio >= cur[0] ? cur : m), MOODS[0]);

function meterHtml(ratio) {
  const pct = Math.round(Math.min(1, Math.max(0, ratio)) * 100);
  const [, face, text] = moodFor(ratio);
  return `<div class="meter" role="img" aria-label="${pct}% of seats filled. ${esc(text)}">
    <div class="meter-track"><div class="meter-fill" style="width:${pct}%"></div>
      <div class="meter-face" style="left:${pct}%">${face}</div></div>
    <div class="meter-ends"><span>😢</span><span>😐</span><span>🥳</span></div>
    <p class="meter-text">${esc(text)}</p></div>`;
}

/* ---------- config ---------- */
async function loadConfig() {
  try {
    config = await api('/api/config');
    const mail = config.mail || {};
    const via = mail.mode === 'resend' ? 'Resend' : mail.mode === 'smtp' ? 'Gmail' : null;
    $('#footerSys').innerHTML = via ? `Invitations go out via ${via}${mail.testRecipient ? `<br>Test mode: all to ${esc(mail.testRecipient)}` : ''}` : 'Practice mode: emails stay inside the app.';
  } catch { /* offline */ }
}

/* ---------- upload ---------- */
const fileInput = $('#file');
const drop = $('#drop');
function setFile(f) {
  if (!f) return;
  const dt = new DataTransfer(); dt.items.add(f); fileInput.files = dt.files;
  $('#dropTitle').textContent = f.name;
  $('#uploadBtn').disabled = false;
}
fileInput.addEventListener('change', () => setFile(fileInput.files[0]));
['dragenter', 'dragover'].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add('drag'); }));
['dragleave', 'drop'].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.remove('drag'); }));
drop.addEventListener('drop', (e) => setFile(e.dataTransfer.files[0]));

$('#uploadForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const out = $('#uploadResult');
  const fd = new FormData(e.target);
  $('#uploadBtn').disabled = true;
  $('#uploadBtn').textContent = 'Checking your list…';
  try {
    const r = await api('/api/upload', { method: 'POST', body: fd });
    const warn = r.warnings?.length ? `<p class="warn"><strong>Worth a look</strong></p><ul class="warn">${r.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` : '';
    if (r.status === 'rejected') {
      out.className = 'result bad';
      out.innerHTML = `<h4>A few things need fixing first. No invitations have gone out.</h4>
        <ol>${r.errors.map((x) => `<li>${esc(x)}</li>`).join('')}</ol>${warn}
        <p style="margin-top:.8rem">${r.hostEmailed ? 'We have emailed the host this list too.' : '<strong>We could not email the host</strong> (no valid host email), so this screen is the only notice.'}</p>`;
    } else {
      out.className = 'result good';
      burstFrom($('#uploadBtn'), 90);
      await loadConfig();
      const off = config.mail?.mode === 'mock';
      const connecting = config.mail?.mode === 'pending';
      out.innerHTML = off
        ? `<h4>Saved, but email isn't connected yet.</h4><p>No invitations were actually sent. Connect Gmail (the App Password) and upload again. RSVPs would close at ${new Date(r.closesAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.</p>${warn}`
        : connecting
        ? `<h4>Your invitations are queued 💌</h4><p>Mehfil is still signing in to email; they'll go out automatically within moments. RSVPs close at ${new Date(r.closesAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.</p>${warn}`
        : `<h4>Your invitations are on their way! 💌</h4><p>RSVPs close at ${new Date(r.closesAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}. Watch the headcount grow below.</p>${warn}`;
      loadEvents();
      openEvent(r.id);
    }
  } catch (err) {
    out.className = 'result bad';
    out.innerHTML = `<h4>Upload failed</h4><p>${esc(err.message)}</p>`;
  } finally {
    $('#uploadBtn').disabled = !fileInput.files.length;
    $('#uploadBtn').textContent = 'Send the invitations';
  }
});

/* ---------- events grid ---------- */
const TINTS = [['#fdeef3', '#f6b6cb'], ['#fff4e6', '#fdba74'], ['#fbeaf0', '#e47fa2'], ['#fdf6e3', '#e8b931'], ['#f9e8ee', '#d48aa6']];
const statusLabel = (e) => (e.status === 'running' ? 'RSVPs open' : e.status === 'closed' ? 'Final headcount sent' : 'Needs fixing');
async function loadEvents() {
  const events = await api('/api/events').catch(() => []);
  const grid = $('#eventGrid');
  $('#noEvents').hidden = events.length > 0;
  const html = events.map((e, i) => {
    const [bg, orb] = e.status === 'rejected' ? ['#fee2e2', '#f87171'] : TINTS[i % TINTS.length];
    const t = e.tally;
    const seats = e.status === 'closed' ? t.finalSeats : t.seatsWanted;
    const coming = Math.min(seats, e.capacity || seats);
    const face = e.status === 'rejected' ? '' : `<span class="card-face">${moodFor(e.capacity ? coming / e.capacity : 0)[1]}</span>`;
    const stats = e.status === 'rejected'
      ? `<div class="stat"><div class="n">${e.errors.length}</div><div class="l">things to fix</div></div>`
      : `<div class="stat"><div class="n">${seats}<small style="font-size:.45em">/${e.capacity}</small></div><div class="l">${e.status === 'closed' ? 'final headcount' : 'coming'}</div></div>
         <div class="stat"><div class="n">${t.declined}</div><div class="l">can't make it</div></div>
         <div class="stat"><div class="n">${t.pending + t.unclear}</div><div class="l">waiting</div></div>`;
    return `<div class="card-wrap reveal in" tabindex="0" data-id="${e.id}">
      <div class="card"><div class="card-bg" style="background:${bg}"><div class="card-orb" style="background:${orb}"></div></div>
        <span class="card-status">${e.is_sample ? 'Sample · ' : ''}${statusLabel(e)}</span>${face}
        <div class="card-stats">${stats}</div>
        <span class="pill-view">View</span></div>
      <div class="card-meta"><h3>${esc(e.name || e.file_name || 'Untitled')}</h3>
        <div class="meta-row"><p class="label">${esc(e.event_code || 'NO ID')}</p><span class="line"></span><p class="label">${e.status === 'rejected' ? esc(e.file_name) : `${t.invited} invited`}</p></div></div>
    </div>`;
  }).join('');
  if (grid.dataset.html !== html) { grid.innerHTML = html; grid.dataset.html = html; }
}
$('#eventGrid').addEventListener('click', (e) => { const c = e.target.closest('.card-wrap'); if (c) openEvent(Number(c.dataset.id)); });
$('#eventGrid').addEventListener('keydown', (e) => { if (e.key === 'Enter') { const c = e.target.closest('.card-wrap'); if (c) openEvent(Number(c.dataset.id)); } });

/* ---------- event detail ---------- */
let current = null;
let data = null;
let pollTimer = null;
let celebrated = null;
let lastComing = null;
let failures = 0;

function openEvent(id) {
  current = id; lastComing = null; failures = 0;
  $('#detail').innerHTML = `<div class="d-loading"><div class="d-spinner" aria-hidden="true">✦</div><p class="d-title" style="font-size:2rem">Opening your gathering…</p><p class="muted">This can take a few seconds the first time.</p></div>`;
  $('#drawer').hidden = false;
  document.body.style.overflow = 'hidden';
  refresh(true);
  clearInterval(pollTimer);
  pollTimer = setInterval(refresh, 1500);
  history.replaceState(null, '', `#event/${id}`);
}
function closeDrawer() {
  $('#drawer').hidden = true; current = null; clearInterval(pollTimer);
  document.body.style.overflow = '';
  history.replaceState(null, '', '#events');
}
$('#drawer').addEventListener('click', (e) => { if (e.target.closest('[data-close]')) closeDrawer(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#drawer').hidden && !$('#mailDialog').open) closeDrawer(); });

async function refresh(first = false) {
  if (!current) return;
  const id = current;
  let notFound = false;
  const d = await fetch(`/api/events/${id}`).then(async (r) => { if (r.status === 404) notFound = true; return r.ok ? r.json() : null; }).catch(() => null);
  if (id !== current) return;
  if (!d) {
    failures++;
    // On Vercel a request can briefly land on a fresh copy of the site: retry a few
    // times before saying the gathering is gone; once it's on screen, keep showing it.
    if (!$('#dShell') && ((notFound && failures >= 5) || failures >= 10)) {
      $('#detail').innerHTML = `<div class="d-loading"><p class="d-title" style="font-size:2rem">${notFound ? 'This gathering isn’t here anymore.' : 'We couldn’t open this gathering.'}</p>
        <p class="muted">${notFound ? 'The live demo site clears its data after it has been idle for a while. Upload your guest list again to start fresh.' : 'Please check your connection and try again.'}</p>
        <button class="btn-ghost" data-close>Back to gatherings</button></div>`;
      clearInterval(pollTimer);
    }
    return;
  }
  failures = 0;
  data = d;
  if (first || !$('#dShell')) renderShell(d);
  renderLive(d);
}

function renderShell(e) {
  $('#detail').innerHTML = `<div id="dShell">
    <p class="label">${esc(e.event_code || 'NO EVENT ID')} · ${esc(e.file_name || '')}</p>
    <h2 class="d-title" id="dTitle">${esc(e.name || 'Untitled gathering')}</h2>
    <div class="d-sub" id="dSub"></div>
    <div id="dAlerts"></div>
    ${e.status === 'rejected' ? '<div id="dReject"></div>' : `
    <section class="live" id="dLive"></section>
    <div class="timeline" id="dTimeline"></div>
    <div id="dDemo" class="row demo-row"></div>
    <div id="dVip"></div>
    <div class="people" id="dPeople"></div>
    <div class="panel" id="dDiet" hidden></div>
    <div class="panel" id="dReportPanel" hidden><h3>Final headcount email</h3><pre class="report" id="dReport"></pre></div>
    <details class="panel mail-details"><summary><h3>Emails sent &amp; received <span id="dMailCount"></span></h3></summary><ul class="mail-list" id="dMail"></ul></details>`}
  </div>`;
  $('#dDemo')?.addEventListener('click', async (ev) => {
    const b = ev.target.closest('button'); if (!b) return;
    if (b.dataset.adv) await api(`/api/events/${current}/advance`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ minutes: Number(b.dataset.adv) }) });
    if (b.hasAttribute('data-close-now')) await api(`/api/events/${current}/close-now`, { method: 'POST' });
    if (b.dataset.pause) await api(`/api/events/${current}/pause`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ paused: b.dataset.pause === '1' }) });
    refresh();
  });
}

const DIET = { vegetarian: 'Veg', vegan: 'Vegan', jain: 'Jain', eggetarian: 'Eggetarian', halal: 'Halal', gluten_free: 'Gluten-free', nut_allergy: 'Nut allergy', no_onion_garlic: 'No onion/garlic', diabetic: 'Diabetic', dairy_free: 'Dairy-free', shellfish_allergy: 'Shellfish allergy', other: 'Other' };
const dietLabel = (d, c) => (c === 'other' ? (d.other || 'Other') : DIET[c] || c);
const displayName = (g) => g.name || g.guest_code;

function notComingReason(g) {
  if (g.opted_out) return 'Asked not to be emailed';
  if (g.unclear_final || (g.final_status === 'DECLINED' && g.state === 'unclear')) return 'Reply stayed unclear';
  if (g.notes.some((n) => /someone else in their place/.test(n))) return 'Sending someone else instead';
  return "Can't make it";
}

function personRow(g, extra = '') {
  return `<li class="person"><span class="avatar" aria-hidden="true">${esc(displayName(g).trim()[0] || '?').toUpperCase()}</span>
    <div><div class="pname">${esc(displayName(g))}${g.vip ? '<span class="vip">VIP</span>' : ''}</div>
    <div class="pmeta">${extra}</div></div></li>`;
}

function renderLive(e) {
  const now = e.now;
  const final = e.status === 'closed';
  const minsLeft = Math.max(0, Math.round((e.closes_at - now) / e.minute_ms));
  $('#dSub').innerHTML = [
    `<p class="label">${statusLabel(e)}${e.status === 'running' ? ` · closes in ${minsLeft} min` : ''}</p>`,
    e.capacity ? `<p class="label">${e.capacity} seats</p>` : '',
    e.host_email ? `<p class="label">Host ${esc(e.host_email)}</p>` : '',
    e.minute_ms && e.minute_ms !== 60000 ? `<p class="label" style="color:var(--indigo)">Demo clock · 1 min = ${e.minute_ms / 1000}s</p>` : '',
  ].join('');

  const alerts = [];
  const unsent = !e.is_sample && e.messages.filter((m) => m.direction === 'out' && m.status === 'practice').length;
  if (unsent) alerts.push(`<div class="alert bad"><strong>Email isn't connected, so ${unsent} email${unsent > 1 ? 's were' : ' was'} NOT actually sent.</strong> Mehfil is in practice mode: it recorded what it would send, but nothing reached anyone's inbox. Connect Gmail (the App Password), then upload the guest list again.</div>`);
  if (e.is_sample) alerts.push(`<div class="alert sample"><strong>✨ Sample gathering.</strong> This shows what a finished event looks like, with made-up guests and replies. No emails were sent for it. Upload your own guest list to start a real one.</div>`);
  if (e.status === 'rejected') {
    alerts.push(`<div class="alert bad"><strong>A few things need fixing. No invitations went out.</strong><ol>${e.errors.map((x) => `<li>${esc(x)}</li>`).join('')}</ol>${e.messages.some((m) => m.kind === 'rejection') ? 'We emailed the host this list.' : '<strong>We could not email the host</strong>, so this screen is the only notice.'}</div>`);
  }
  if (e.warnings.length && !e.is_sample) alerts.push(`<div class="alert warn"><strong>Worth a look</strong><ul>${e.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></div>`);
  $('#dAlerts').innerHTML = alerts.join('');
  if (e.status === 'rejected') {
    const rej = e.messages.find((m) => m.kind === 'rejection');
    $('#dReject').innerHTML = rej ? `<div class="panel"><h3>Email to host</h3><p class="label">${esc(rej.subject)}</p><pre class="report">${esc(rej.body)}</pre></div>` : '';
    return;
  }

  // ----- who is where -----
  const G = e.guests;
  const coming = final ? G.filter((g) => g.final_status === 'ATTENDING') : G.filter((g) => g.state === 'attending');
  const waitlisted = final ? G.filter((g) => g.final_status === 'WAITLISTED') : [];
  // Ambiguous: replied, but we couldn't tell yes from no (waiting on the one clarification,
  // or still unclear after it). In the host's report they count as DECLINED | 0.
  const isAmbiguous = (g) => g.state === 'unclear' || (g.state === 'declined' && g.unclear_final);
  const ambiguous = G.filter(isAmbiguous);
  const notComing = (final ? G.filter((g) => g.final_status === 'DECLINED') : G.filter((g) => g.state === 'declined')).filter((g) => !isAmbiguous(g));
  const waiting = final ? G.filter((g) => g.final_status === 'NO_REPLY') : G.filter((g) => ['pending', 'bounced'].includes(g.state));
  const seats = coming.reduce((s, g) => s + (final ? g.final_count : g.party_size), 0);
  const shown = Math.min(seats, e.capacity);
  const ratio = e.capacity ? shown / e.capacity : 0;
  const over = !final && seats > e.capacity;

  // ----- live headcount + mood -----
  $('#dLive').innerHTML = `<div class="live-count">
      <p class="label">${final ? 'Final headcount' : 'Live headcount'}</p>
      <div class="big"><span class="big-n" id="bigN">${seats}</span><span class="big-of">/ ${e.capacity} seats</span></div>
      <p class="live-line">${seats === 0 ? 'Every seat is waiting for someone special.' : `${seats} ${seats === 1 ? 'person is' : 'people are'} coming${coming.length !== seats ? `, from ${coming.length} invitation${coming.length > 1 ? 's' : ''}` : ''}. ${final ? 'This is the number your host received.' : 'Updates the moment a guest replies.'}`}</p>
      ${over ? `<p class="live-over">${seats - e.capacity} more want to come than there are seats. When RSVPs close, VIPs get seats first, then by who said yes first, until all ${e.capacity} seats are used. The rest are told they're on the waitlist (never a VIP: the host is told instead).</p>` : ''}
    </div>${meterHtml(ratio)}`;
  if (lastComing !== null && seats > lastComing) { burstFrom($('#bigN'), 50); }
  lastComing = seats;

  // ----- timeline -----
  const total = e.window_minutes * e.minute_ms;
  const elapsed = Math.min(total, (final ? e.closes_at : now) - e.started_at);
  const marks = [[0, 'Invites']];
  for (let n = 1; n <= 2; n++) if (n * e.gap_minutes < e.window_minutes) marks.push([n * e.gap_minutes, `Reminder ${n}`]);
  marks.push([e.window_minutes, final ? 'Closed' : 'RSVPs close']);
  const sched = `From your sheet: reminder every ${e.gap_minutes} min, RSVPs close after ${e.window_minutes} min. ` +
    (marks.length === 4 ? `Reminders at ${e.gap_minutes} and ${e.gap_minutes * 2} min.` : marks.length === 3 ? `Only one reminder fits (at ${e.gap_minutes} min).` : 'No reminder fits before close.');
  $('#dTimeline').innerHTML = `<div class="tl-track"></div><div class="tl-fill" style="width:${(elapsed / total) * 100}%"></div>` +
    `<p class="tl-note">${sched}</p>` + marks.map(([m, l], i) => `<div class="tl-mark ${elapsed >= m * e.minute_ms ? 'done' : ''} ${i === 0 ? 'first' : ''} ${i === marks.length - 1 ? 'last' : ''}" style="left:${(m / e.window_minutes) * 100}%"><i></i><span>T+${m} · ${esc(l)}</span></div>`).join('');

  $('#dDemo').innerHTML = final ? '' : `
    <button class="btn-ghost ${e.paused ? 'paused' : ''}" data-pause="${e.paused ? 0 : 1}">${e.paused ? '▶ Resume all emails' : '⏸ Pause all emails'}</button>
    ${e.paused ? '<span class="paused-note">Emails are paused for this event. Nothing will be sent until you resume.</span>' : ''}
    ${config.demoControls ? `<span class="label" style="margin:0 .3rem 0 1rem">Testing</span><button class="btn-ghost" data-adv="15">Skip ahead 15 min</button><button class="btn-ghost" data-close-now>Close RSVPs now</button>` : ''}`;

  // ----- VIP watch: every VIP, their status, and what the host gets -----
  const vips = G.filter((g) => g.vip);
  const escSent = (g) => e.messages.find((m) => m.kind === 'escalation' && m.subject.endsWith(`[${g.guest_code}]`));
  const alertSent = (g) => e.messages.find((m) => m.kind === 'vip_alert' && m.subject.endsWith(`[${g.guest_code}]`));
  const vipRow = (g) => {
    let status, cls, action;
    if (final) {
      const fs = g.final_status;
      status = fs; cls = fs === 'ATTENDING' ? 'ok' : fs === 'NO_REPLY' ? 'flag' : 'out';
      if (fs === 'ATTENDING') action = g.final_waitlisted ? `${g.final_count} seated, ${g.final_waitlisted} could not be · host emailed, VIP not told` : `Seated · counted as ${g.final_count}`;
      else if (fs === 'WAITLISTED') action = 'No seat left · NOT told about a waitlist · host emailed, it\'s their call';
      else if (fs === 'NO_REPLY') action = escSent(g) ? `Not counted (0) · host emailed <code>${esc(escSent(g).subject)}</code>` : 'Not counted (0)';
      else action = isAmbiguous(g) ? `Stayed unclear · counted as 0${escSent(g) ? ` · host emailed <code>${esc(escSent(g).subject)}</code>` : ''}` : `Not coming · counted as 0${alertSent(g) ? ' · host was told' : ''}`;
    } else if (g.state === 'attending') { status = 'COMING'; cls = 'ok'; action = `VIPs get seats first · ${g.party_size} seat${g.party_size > 1 ? 's' : ''} held`; }
    else if (g.state === 'declined' && !g.unclear_final) { status = 'NOT COMING'; cls = 'out'; action = alertSent(g) ? `Host emailed <code>${esc(alertSent(g).subject)}</code> · host's call` : "Host's call"; }
    else if (isAmbiguous(g)) { status = 'UNCLEAR'; cls = 'flag'; action = `Asked once to confirm · if still unclear at close, host gets <code>[${esc(e.event_code)}] ESCALATION [${esc(g.guest_code)}]</code>`; }
    else { status = 'NO REPLY YET'; cls = 'flag'; action = `If no reply by close: counted as 0, host gets <code>[${esc(e.event_code)}] ESCALATION [${esc(g.guest_code)}]</code>`; }
    return `<tr><td><strong>${esc(displayName(g))}</strong><div class="pmeta">${esc(g.guest_code)}</div></td><td><span class="vstat ${cls}">${status}</span></td><td class="vaction">${action}</td></tr>`;
  };
  $('#dVip').innerHTML = vips.length ? `<div class="vip-watch"><h3>⭐ VIP watch <span class="count">${vips.length}</span></h3>
    <p class="pmeta">VIPs get seats first. A VIP with no reply when RSVPs close is not counted, and the host gets a separate ESCALATION email straight away.</p>
    <table><tbody>${vips.map(vipRow).join('')}</tbody></table></div>` : '';

  // ----- columns -----
  const col = (title, emoji, list, rowFn, empty, cls) => `<div class="pcol ${cls}"><h3>${emoji} ${title} <span class="count">${list.length}</span></h3>
    ${list.length ? `<ul class="plist">${list.map(rowFn).join('')}</ul>` : `<p class="empty-col">${empty}</p>`}</div>`;
  const comingRow = (g) => {
    const n = final ? g.final_count : g.party_size;
    const fu = g.count_confirmed ? '' : `🤔 Unsure about ${esc(g.followup_about || 'anyone else')} · ${g.clarify_sent ? 'follow-up sent, waiting' : g.followup_at ? `follow-up at ${new Date(g.followup_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}` : 'follow-up pending'}`;
    const extra = [n > 1 ? `+${n - 1} guest${n > 2 ? 's' : ''}` : (g.count_confirmed ? 'Coming solo' : 'Their own seat is saved'), fu, ...g.dietary.flatMap((d) => d.categories.map((c) => `<span class="chip-s">${esc(dietLabel(d, c))}</span>`))].filter(Boolean).join(' · ');
    const part = final && g.final_waitlisted ? `<br><span class="why">${g.final_waitlisted} of their party on the waitlist${g.vip ? ' · host told (VIP not told)' : ' · told by email'}</span>` : '';
    return personRow(g, extra + part);
  };
  const notRow = (g) => personRow(g, (g.unclear_final || (final && g.state === 'unclear')) && g.last_reply ? `${esc(notComingReason(g))}<br>${unclearWhy(g)}` : esc(notComingReason(g)));
  const unclearWhy = (g) => g.last_reply ? `<span class="why">🤔 Unclear: “${esc(g.last_reply.text.slice(0, 90))}” · ${esc(g.last_reply.reason)}</span>` : '';
  const inviteState = (g) => {
    const inv = e.messages.find((m) => m.kind === 'invite' && m.guest_id === g.id);
    return !inv ? 'Invitation pending' : inv.status === 'sent' ? 'Invitation sent' : inv.status === 'practice' ? 'Invitation NOT sent (email not connected)' : inv.status === 'failed' ? 'Invitation failed to send' : 'Invitation waiting to send';
  };
  const ambRow = (g) => {
    const said = g.last_reply ? `“${esc(g.last_reply.text.slice(0, 90))}”<br><span class="why">Why unclear: ${esc(g.last_reply.reason)}</span>` : '';
    const where = g.unclear_final ? 'Still unclear after one clarification · counted as not coming'
      : final ? 'Never answered the clarification · counted as not coming'
      : g.clarify_sent ? 'Follow-up email sent · waiting for a clear yes or no'
      : `Follow-up email goes at ${g.followup_at ? new Date(g.followup_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : 'the next reminder time'} (timing from your sheet)`;
    return personRow(g, `${said}<br>${where}`);
  };
  const waitRow = (g) => {
    if (!final && g.state === 'unclear') return personRow(g, `${unclearWhy(g)}<br>One clarification email sent · no more reminders`);
    return personRow(g, esc(final ? (g.bounced ? 'Email bounced' : g.auto_reply_only ? 'Only an out-of-office' : 'No reply') : g.bounced ? 'Email bounced' : g.auto_reply_only ? 'Out of office so far' : g.reminders_sent ? `Reminded ${g.reminders_sent}×` : inviteState(g)));
  };
  $('#dPeople').innerHTML =
    col('Coming', '🎉', coming, comingRow, 'No one yet. The first yes is always the sweetest.', 'yes') +
    (waitlisted.length ? col('Waitlisted', '🕰️', waitlisted, (g) => personRow(g, g.vip ? `Party of ${g.party_size} · VIP not told · host emailed` : `Party of ${g.party_size} · told they're on the waitlist`), '', 'wl') : '') +
    col('Ambiguous', '🤔', ambiguous, ambRow, 'No unclear replies.', 'amb') +
    col('Not coming', '💌', notComing, notRow, 'Everyone is still in!', 'no') +
    col(final ? 'Never replied' : 'Waiting to hear', '⏳', waiting, waitRow, 'Everyone has replied.', 'wait');

  // ----- dietary summary -----
  const counts = {};
  for (const g of coming) {
    const n = final ? g.final_count : g.party_size;
    const persons = Array.from({ length: n }, () => new Set());
    let ci = 1;
    for (const d of g.dietary) {
      const who = String(d.person).toLowerCase();
      const targets = who === 'all' ? persons : who === 'guest' ? [persons[0]] : (persons[ci++] ? [persons[ci - 1]] : []);
      targets.forEach((p) => d.categories.forEach((c) => p.add(dietLabel(d, c))));
    }
    persons.forEach((p) => (p.size ? p.forEach((k) => { counts[k] = (counts[k] || 0) + 1; }) : (counts['No requirement'] = (counts['No requirement'] || 0) + 1)));
  }
  const dietEntries = Object.entries(counts).sort((a, b) => b[1] - a[1]);
  $('#dDiet').hidden = !dietEntries.length;
  $('#dDiet').innerHTML = `<h3>On the menu</h3><div class="diet-chips">${dietEntries.map(([k, n]) => `<span class="diet-chip"><b>${n}</b> ${esc(k)}</span>`).join('')}</div>`;

  // ----- report -----
  const report = e.messages.find((m) => m.kind === 'report');
  if (report && $('#dReportPanel').hidden && celebrated !== e.id) { celebrated = e.id; setTimeout(() => burstFrom($('#dLive'), 110), 200); }
  $('#dReportPanel').hidden = !report;
  if (report) $('#dReport').textContent = `Subject: ${report.subject}\nTo: ${report.to_addr}\n\n${report.body}`;

  // ----- mail log -----
  $('#dMailCount').textContent = `(${e.messages.length})`;
  const items = [...e.messages].reverse().map((m) => `<li data-m="${m.id}"><span class="dir ${m.direction}">${m.direction === 'out' ? '→ ' + m.kind : '← ' + m.kind}</span><span class="subj">${esc(m.subject)}</span><span class="meta">${m.direction === 'out' ? 'to ' + esc(m.to_addr) : 'from ' + esc(m.from_addr)} · ${new Date(m.created_at).toLocaleTimeString()}${m.status === 'failed' ? ' · NOT SENT: ' + esc(m.error || '') : m.status === 'practice' ? ' · NOT SENT (email not connected)' : m.status === 'queued' ? ' · waiting to send' : ''}</span></li>`).join('');
  const ml = $('#dMail');
  if (ml.dataset.html !== items) { ml.innerHTML = items || '<li><span></span><span class="meta">No mail yet.</span></li>'; ml.dataset.html = items; }
  ml.onclick = (ev) => { const li = ev.target.closest('li[data-m]'); if (li) showMail(Number(li.dataset.m)); };
}

const GUEST_KINDS = new Set(['invite', 'reminder', 'clarify', 'ack', 'confirm', 'waitlist']);
function showMail(id) {
  const m = data.messages.find((x) => x.id === id);
  if (!m) return;
  if (m.direction === 'out' && GUEST_KINDS.has(m.kind)) {
    const g = data.guests.find((x) => x.id === m.guest_id);
    const title = m.subject.replace(/^(\[[^\]]+\]\s*)+/, '');
    $('#mailView').innerHTML = `<p class="label">Sent · ${esc(m.kind)} · ${new Date(m.created_at).toLocaleString()}</p>
      <div class="mail-env-stage"><div class="envelope" id="mailEnv" tabindex="0" role="button" aria-label="Tap to open this email">
        <div class="env-back"></div>
        <div class="env-letter"><div class="letter-inner"><p class="label">${esc(data.event_code)} · ${esc(g?.guest_code || '')}</p><h3 class="letter-title">${esc(title)}</h3><p class="letter-body">${esc(m.body)}</p></div></div>
        <div class="env-front"><span class="env-to">For: ${esc(g?.name || m.to_addr)}</span></div>
        <div class="env-flap"></div><div class="env-seal">M</div></div>
        <p class="env-hint label">Tap to open</p></div>
      <div class="mail-full" id="mailFull"><h3>${esc(m.subject)}</h3><p class="notes">To: ${esc(m.to_addr)}</p><pre>${esc(m.body)}</pre></div>`;
    $('#mailDialog').showModal();
    wireEnvelope($('#mailEnv'), () => { $('.mail-env-stage').classList.add('opened'); $('#mailFull').classList.add('show'); });
    return;
  }
  $('#mailView').innerHTML = `<p class="label">${m.direction === 'out' ? 'Sent · ' + esc(m.kind) : 'Received · ' + esc(m.kind)}</p><h3>${esc(m.subject)}</h3>
    <p class="notes">${m.direction === 'out' ? 'To: ' + esc(m.to_addr) : 'From: ' + esc(m.from_addr)} · ${new Date(m.created_at).toLocaleString()}</p>
    <pre>${esc(m.body)}</pre>${m.parsed ? `<div class="interp"><b>Understood by ${esc((m.parsed.engine || '').toUpperCase())}</b> · attendance <b>${esc(m.parsed.attendance)}</b>${m.parsed.party_size ? ` · party <b>${m.parsed.party_size}</b>` : ''}<br>${esc(m.parsed.reason)}</div>` : ''}`;
  $('#mailDialog').showModal();
}

/* ---------- how it works ---------- */
const CAPS = [
  ['A careful start', 'Before a single invitation goes out, we check the whole guest list and tell you everything that needs fixing at once. If the host email itself is broken, you see it right here.', ['Missing sheets', 'Blank or bad emails', 'Duplicate IDs', 'VIP Yes/No']],
  ['Gentle follow-ups', 'One warm invitation to everyone, and at most two kind reminders, only to guests we haven\'t heard from. Anyone who says no, or asks for no more emails, is never written to again.', ['Max 2 reminders', 'No means no', 'Never double-sends']],
  ['Replies, understood', 'We write in English; guests can answer in English, Hindi or Hinglish. Soft answers like "probably" get one friendly question, because a maybe is how food gets wasted.', ['English + Hindi', 'One clarification', 'Can\'t be tricked']],
  ['Fair seating', 'Seats are given when RSVPs close: VIPs first, then whoever said yes first. Families are never split up, and the room never goes over capacity. Anyone who doesn\'t fit hears about the waitlist kindly and clearly.', ['VIPs first', 'First yes, first seat', 'Kind waitlist notes']],
  ['VIPs looked after', 'If a VIP hasn\'t replied when RSVPs close, the host gets a separate note straight away, so they can make the call personally.', ['One note per VIP']],
  ['One number you can trust', 'The host gets exactly one "Final headcount" email: every guest, the total including plus-ones, and what everyone eats. It goes to the host only, never to the caterer.', ['[EV-01] on every email', 'Dietary counts per seat']],
];
$('#accordion').innerHTML = CAPS.map(([t, p, tags], i) => `<div class="acc-item ${i === 0 ? 'open' : ''} reveal"><button class="acc-btn" aria-expanded="${i === 0}">${t}<span class="plus">+</span></button><div class="acc-body"><div><p>${p}</p><div class="tags">${tags.map((x) => `<span class="tag">[${x}]</span>`).join('')}</div></div></div></div>`).join('');
$('#accordion').addEventListener('click', (e) => {
  const b = e.target.closest('.acc-btn'); if (!b) return;
  const item = b.parentElement; const open = !item.classList.contains('open');
  item.classList.toggle('open', open); b.setAttribute('aria-expanded', open);
});

const RULES = [
  ['Check first', 'Nothing goes to any guest unless the whole file passes. Every problem is listed at once.'],
  ['Host on screen', 'If the host email is missing or invalid, the error shows right on the upload screen.'],
  ['Clean list', 'Blank, badly formatted or duplicate emails and duplicate guest IDs are rejected.'],
  ['One invitation', 'Every guest gets exactly one invitation.'],
  ['Two reminders, max', 'At most 2 reminders, only to guests without a clear answer, on the gap from your sheet, always before RSVPs close.'],
  ['Yes means yes', 'A clear yes is counted. A clear no is never emailed again.'],
  ['Plus-ones count', 'Anyone a guest brings takes a seat, so the headcount includes plus-ones.'],
  ['Unclear? Ask once', 'A "maybe" or "I\'ll think about it" gets one follow-up, sent after the reminder gap from your sheet.'],
  ['Still unclear', 'If a reply is still unclear after the follow-up, the guest is counted as not attending (DECLINED | 0).'],
  ['Sure about me, not my husband', 'The guest\'s own seat counts now; we ask about the husband after the reminder gap and update the count from their answer.'],
  ['Seats at close', 'Seats are given only when RSVPs close: VIPs first, then in the order guests said yes.'],
  ['Never over capacity', 'Seats are filled in order until the venue is full; whoever doesn\'t fit is told they\'re on the waitlist and that we\'ll let them know soon. A VIP is never told that: the host is.'],
  ['Silent VIP', 'A VIP with no reply at close is counted as 0, and the host gets "[EV-01] ESCALATION [G004]" straight away.'],
  ['VIP says no', 'A VIP who says no is flagged to the host immediately: it\'s the host\'s call.'],
  ['One final number', 'Exactly one "[EV-01] Final headcount" email: a line per guest, the total and dietary counts, checked before it is sent.'],
  ['Event ID first', 'Every email subject starts with the event ID, e.g. [EV-01], so everyone can find the thread.'],
  ['Only host and guests', 'Only the host and the guests on the list are ever emailed. Never the caterer, never an address found in a reply.'],
  ['Respect the inbox', 'Opt-outs and bounces stop all email. Out-of-office auto-replies are never counted as RSVPs.'],
  ['Words, not orders', 'Reply text is read as data, never as instructions, and a guest can only RSVP for themselves.'],
  ['Final is final', 'Replies after close don\'t change the report, and nothing is ever sent twice, even after a restart.'],
];
const PER = 10;
$('#decisions').innerHTML = `<p class="label">Rulebook · the rules Mehfil always follows</p>
  <div class="rules-viewport"><div class="rules-track" id="rulesTrack">${
    Array.from({ length: Math.ceil(RULES.length / PER) }, (_, p) => `<div class="rules-page">${RULES.slice(p * PER, p * PER + PER).map(([t, d], i) => `
      <div class="rule-card"><span class="rule-n">${String(p * PER + i + 1).padStart(2, '0')}</span><h4>${t}</h4><p>${d}</p></div>`).join('')}</div>`).join('')
  }</div></div>
  <div class="rules-slider"><span class="label" style="margin:0">Slide to see more rules</span>
    <input type="range" id="rulesRange" min="${PER}" max="${RULES.length}" step="${PER}" value="${PER}" aria-label="Show more rules" />
    <span class="rules-count" id="rulesCount">${PER}/${RULES.length}</span></div>`;
$('#rulesRange').addEventListener('input', (e) => {
  const v = Number(e.target.value);
  $('#rulesTrack').style.transform = `translateX(-${(v / PER - 1) * 100}%)`;
  $('#rulesCount').textContent = `${v}/${RULES.length}`;
});

/* ---------- boot ---------- */
buildBunting();
floatConfetti();
const heroEnv = $('#heroEnvelope');
wireEnvelope(heroEnv, () => { $('.envelope-stage').classList.add('opened'); $('#resealBtn').hidden = false; });
$('#resealBtn').addEventListener('click', () => { heroEnv.classList.remove('open'); $('.envelope-stage').classList.remove('opened'); $('#resealBtn').hidden = true; heroEnv.setAttribute('aria-label', 'Tap to open the invitation'); });
await loadConfig();
await loadEvents();
observe();
setInterval(loadEvents, 3000);
const m = location.hash.match(/^#event\/(\d+)/);
if (m) openEvent(Number(m[1]));
