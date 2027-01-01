'use strict';
/*
 * The analysis page (trial, 1.49.0), for RallyDash's admin. It opens runs from the person's own device and works them out in the
 * browser (analysis-sums.js): no run is sent anywhere, so nobody's tracking is shown to the admin here. As on the rest of the site,
 * everything shown goes on the page as text, and there are no scripts or styles in the page itself (the site forbids them).
 */
const $ = id => document.getElementById(id), S = RDSums, CFG = window.RD_CONFIG || {};
const el = (tag, text, cls) => { const e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; };
const mph = v => (v * S.MPH).toFixed(0), g = v => v.toFixed(2) + ' g', clock = s => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');
const miles = m => (m / 1609.344).toFixed(2), secs = s => (s >= .05 ? '+' : s <= -.05 ? '−' : '') + Math.abs(s).toFixed(1) + ' s';
const ONE = '#338ced', TWO = '#e76624', PLAIN = '#6d6048', INK = '#f1e6cf', MUTED = '#a8977a', RAMP = ['#1757ac', '#257de0', '#519ced', '#84b9f3', '#cce3fd'];
let A = null, B = null, TAB = 'bends', PICK = null, SORT = 'no', LEAST = .2, CMP = null, PART = 0, HITS = [], SPOT = null, VIEW = null;

async function start() {
  const signedIn = await RDAuth.init({domain: CFG.authDomain, clientId: CFG.clientId, redirect: location.origin + '/', key: 'rd_account'});
  if (!signedIn) { RDAuth.signIn('/analysis.html'); return; }
  let me = {}, r = null;
  try { r = await fetch((CFG.api || '/api') + '/me', {headers: {Authorization: 'Bearer ' + await RDAuth.idToken()}, cache: 'no-store'}); me = await r.json(); } catch (e) { r = null; }
  if (!r) { $('gate').textContent = 'RallyDash didn\'t answer. Check your internet, then open this page again.'; return; }
  if (r.status === 401) { RDAuth.forget(); RDAuth.signIn('/analysis.html'); return; }
  if (!r.ok || !me.admin) { $('gate').textContent = 'This page is a trial, for RallyDash\'s admin only.'; return; }
  if (!me.mfa) { $('gate').textContent = 'Switch on two-factor sign-in first, on the Account page.'; return; }
  $('gate').hidden = true; $('page').hidden = false;
}

// ------------------------------------------------------------------ opening runs
const NAME = /^(gps|motion)-(\d{8}-\d{6}).*\.csv$/;
const WANT = {gps: ['t_ms', 'lat', 'long', 'speed_mph', 'used'], motion: ['t_ms', 'long_g', 'lat_g', 'vert_g', 'yaw_dps', 'mounted', 'ax', 'ay', 'az']};
const when = n => new Date(+n.slice(0, 4), n.slice(4, 6) - 1, +n.slice(6, 8), +n.slice(9, 11), +n.slice(11, 13)).toLocaleString('en-GB', {weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit'});
async function read(files) {
  const src = {};
  for (const f of files) {
    const inside = /\.zip$/i.test(f.name) || /zip/.test(f.type) ? await S.unzip(f) : {[f.name]: {bytes: f.size, open: async () => f.stream()}};
    for (const n in inside) { const m = NAME.exec(n); if (m) (src[m[2]] = src[m[2]] || {})[m[1]] = inside[n]; }
  }
  const names = Object.keys(src);
  if (!names.length) throw new Error('there is no run in it. Choose a zip from the controller\'s Runs page');
  if (names.length > 1) throw new Error('there is more than one run there. Choose one at a time');
  const d = {};
  for (const k of ['gps', 'motion']) if (src[names[0]][k]) d[k] = await S.numbers(await src[names[0]][k].open(), WANT[k], src[names[0]][k].bytes, n => { $('msg').textContent = 'Reading ' + (n / 1048576).toFixed(0) + ' MB…'; });
  const r = S.prepare(d); r.name = names[0]; r.hasFile = !!d.motion;
  return r;
}
async function open(input, second) {
  const files = [...input.files]; input.value = '';
  if (!files.length) return;
  $('msg').className = 'msg ok'; $('msg').textContent = 'Reading…';
  await new Promise(r => setTimeout(r, 30));
  try {
    const r = await read(files);
    if (second) { B = r; TAB = 'compare'; } else { A = r; if (!A.motion) TAB = 'compare'; else if (TAB === 'compare' && !B) TAB = 'bends'; }
    CMP = B ? S.compare(A, B) : null; PART = 0; PICK = null;
    $('msg').textContent = '';
  } catch (e) { $('msg').className = 'msg'; $('msg').textContent = 'Couldn\'t open it: ' + e.message + '.'; return; }
  show();
}
$('fileA').onchange = () => open($('fileA'), false);
$('fileB').onchange = () => open($('fileB'), true);
$('dropB').onclick = () => { B = CMP = null; PICK = null; if (A.motion) TAB = 'bends'; show(); };
$('whole').onclick = () => { PICK = null; show(); };
document.querySelectorAll('[data-tab]').forEach(b => { b.onclick = () => { TAB = b.dataset.tab; PICK = null; show(); }; });

// ------------------------------------------------------------------ what is shown
function show() {
  $('result').hidden = $('labB').hidden = false; $('dropB').hidden = !B; $('labA').firstChild.textContent = 'Open a different run';
  $('names').textContent = B ? 'First run: ' + when(A.name) + '. Second run: ' + when(B.name) + '.' : when(A.name) + '. It was read on this device: nothing was sent to RallyDash.';
  const s = S.summary(A), bs = A.motion ? S.bends(A, LEAST) : [];
  $('tiles').textContent = '';
  const tile = (v, t) => { const d = el('div'); d.append(el('b', v), t); $('tiles').append(d); };
  tile(miles(s.metres) + ' miles', 'Distance'); tile(clock(s.driving), 'Time over 10 mph'); tile(mph(s.top) + ' mph', 'Top speed');
  if (A.motion) { tile(String(bs.length), 'Bends'); tile(g(s.usual), 'Grip used, under this 95% of the time'); tile(g(s.most), 'Most grip used'); tile((s.brake * 100).toFixed(0) + '%', 'Of driving, braking'); tile((s.turn * 100).toFixed(0) + '%', 'Of driving, in bends'); }
  const notes = [];
  if (!A.motion) notes.push(!A.drove ? 'The car hardly moved in this run, so there is nothing to work out.' : A.hasFile ? 'The motion sensors hadn\'t learned which way the car faces, or the phone was out of its holder, so there are no bends or rough road to show.' : 'This run has no motion file, so there are no bends or rough road to show.');
  if (A.again) notes.push('The phone had the car\'s forward direction wrong for part of this run, so braking and cornering have been worked out again.');
  $('notes').textContent = notes.join(' ');
  document.querySelectorAll('[data-tab]').forEach(b => { const on = b.dataset.tab === TAB; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
  $('detail').textContent = $('list').textContent = $('key').textContent = ''; $('whole').hidden = PICK == null; HITS = []; SPOT = null;
  if (TAB === 'bends') showBends(bs); else if (TAB === 'rough') showRough(); else showCompare();
}
const key = (colour, text) => { const s = el('span'), i = el('i'); i.style.background = colour; s.append(i, text); $('key').append(s); };
/** cols: [name, value for sorting, text]. rows are clickable. */
function table(cols, rows, sort, setSort, id) {
  const t = el('table'), h = el('tr'), box = el('div', null, 'scroll'), head = el('thead'), body = el('tbody');
  cols.forEach(c => { const th = el('th'), b = el('button', c[0]); b.type = 'button'; if (sort === c[3]) b.className = 'on'; b.onclick = () => { setSort(c[3]); show(); }; th.append(b); h.append(th); });
  const col = cols.find(c => c[3] === sort) || cols[0], first = col === cols[0];
  [...rows].sort((a, b) => first ? col[1](a) - col[1](b) : col[1](b) - col[1](a)).forEach(r => {
    const tr = el('tr', null, 'pick' + (id(r) === PICK ? ' on' : ''));
    cols.forEach((c, i) => { const td = el('td'); if (i) td.textContent = c[2](r); else { const b = el('button', c[2](r)); b.type = 'button'; td.append(b); } tr.append(td); });
    tr.onclick = () => { PICK = id(r); show(); }; body.append(tr);
  });
  head.append(h); t.append(head, body); box.append(t); $('list').append(box);
  const on = body.querySelector('.on'); if (on) box.scrollTop = Math.max(0, on.offsetTop - 120);
}
const bandOf = (r, a, b) => { const o = []; for (let i = Math.max(0, a); i <= Math.min(r.n - 1, b); i++) o.push(i); return o; };

function showBends(bs) {
  $('mapTitle').textContent = 'Where the bends are';
  if (!A.motion) { $('list').append(el('p', 'There are no bends to show without motion readings.', 'small')); drawMap([{r: A, colour: () => PLAIN}], [], null); return; }
  const b = bs.find(x => x.no === PICK), top = Math.max(.3, ...bs.map(x => x.grip)), shade = v => RAMP[Math.min(4, Math.floor(v / top * 5))];
  key(shade(.01), 'little grip used'); key(shade(top), 'most (' + g(top) + ')');
  if (b) {
    $('detail').append(el('h2', 'Bend ' + b.no + ', to the ' + (b.left ? 'left' : 'right')));
    const say = ['In at ' + mph(b.entry) + ' mph, slowest ' + mph(b.slow) + ' mph.'];
    say.push(b.braked ? 'Braked for ' + b.braked.toFixed(1) + ' s (up to ' + g(b.brake) + ')' + (b.into > .25 ? ', ' + b.into.toFixed(1) + ' s of it after turning in.' : ', and finished before turning in.') : 'No real braking for it.');
    $('detail').append(el('p', say.join(' '), 'small'));
    const ix = bandOf(A, b.a - 50, b.b + 40), x = ix.map(i => A.d[i] - A.d[b.a]);
    chart('Speed', 'mph', x, [{v: ix.map(i => A.v[i] * S.MPH), colour: ONE, name: 'speed'}], [0, A.d[b.b] - A.d[b.a]]);
    chart('Force', 'g: up is accelerating, or towards the inside of the bend', x, [{v: ix.map(i => A.f[i]), colour: ONE, name: 'accelerating (− braking)'}, {v: ix.map(i => A.s[i] * (b.left ? 1 : -1)), colour: TWO, name: 'cornering'}], [0, A.d[b.b] - A.d[b.a]], true);
  } else $('detail').append(el('p', 'Choose a bend, in the list or on the map, to see how it was driven. Choose a heading to sort by it.', 'small'));
  const lab = el('label', 'Count as a bend'), sel = el('select'); for (const [v, t] of [[.15, 'from 0.15 g (gentle)'], [.2, 'from 0.20 g'], [.3, 'from 0.30 g'], [.4, 'from 0.40 g (hard)']]) { const o = el('option', t); o.value = v; o.selected = v === LEAST; sel.append(o); }
  sel.onchange = () => { LEAST = +sel.value; PICK = null; show(); }; lab.append(sel); $('list').append(lab);
  table([['Bend', x => x.no, x => x.no + (x.left ? ' left' : ' right'), 'no'], ['Miles in', x => x.d, x => miles(x.d), 'd'], ['In, mph', x => x.entry, x => mph(x.entry), 'entry'], ['Slowest', x => x.slow, x => mph(x.slow), 'slow'],
    ['Braking', x => x.brake, x => x.braked ? g(x.brake) : '–', 'brake'], ['Braking after turn-in', x => x.into, x => x.into ? x.into.toFixed(1) + ' s' : '–', 'into'], ['Grip used', x => x.grip, x => g(x.grip), 'grip'], ['Accelerating out', x => x.exit, x => g(x.exit), 'exit']],
    bs, SORT, v => { SORT = v; }, x => x.no);
  drawMap([{r: A, colour: () => PLAIN}], bs.map(x => ({i: x.apex, id: x.no, colour: shade(x.grip), text: String(x.no)})), b ? [b.a - 50, b.b + 40] : null);
}

let RSORT = 'shake';
function showRough() {
  $('mapTitle').textContent = 'How rough the road was';
  if (!A.motion) { $('list').append(el('p', 'There is no rough road to show without motion readings.', 'small')); drawMap([{r: A, colour: () => PLAIN}], [], null); return; }
  const q = S.rough(A), by = new Map(q.list.map(x => [x.d / 50, x])), lev = x => !x ? PLAIN : RAMP[Math.min(4, Math.max(0, Math.floor((x.shake / q.usual - .5) / .5)))];
  key(RAMP[0], 'smoother than usual'); key(RAMP[2], 'about 1½ to 2 times rougher'); key(RAMP[4], 'over 2½ times'); key(PLAIN, 'slow, or no reading');
  const p = q.list.find(x => x.d === PICK);
  if (p) {
    $('detail').append(el('h2', miles(p.d) + ' miles in, at ' + clock(A.t[p.a])), el('p', (p.shake / q.usual).toFixed(1) + ' times as rough as usual for this run, at ' + mph(p.v) + ' mph. Hardest jolt ' + p.hit.toFixed(1) + ' g.', 'small'));
    const ix = bandOf(A, p.a - 40, p.b + 40), x = ix.map(i => A.d[i] - p.d);
    chart('Jolts', 'g up or down, the hardest in each tenth of a second', x, [{v: ix.map(i => A.hit[i]), colour: ONE, name: 'jolt'}], [0, 50], false, 0);
    chart('Speed', 'mph', x, [{v: ix.map(i => A.v[i] * S.MPH), colour: ONE, name: 'speed'}], [0, 50]);
  } else $('detail').append(el('p', 'The 30 roughest 50-metre stretches. "Usual" is the middle of this run. The tyres, dampers and speed all change it, so compare runs in the same car at about the same speed. A knock to the phone looks like a jolt.', 'small'));
  const worst = [...q.list].sort((a, b) => b.shake - a.shake).slice(0, 30);
  table([['Miles in', x => x.d, x => miles(x.d), 'd'], ['Time', x => x.a, x => clock(A.t[x.a]), 'a'], ['Times rougher than usual', x => x.shake, x => (x.shake / q.usual).toFixed(1), 'shake'], ['Hardest jolt', x => x.hit, x => x.hit.toFixed(1) + ' g', 'hit'], ['Speed, mph', x => x.v, x => mph(x.v), 'v']], worst, RSORT, v => { RSORT = v; }, x => x.d);
  drawMap([{r: A, colour: i => lev(by.get(Math.floor(A.d[i] / 50)))}], worst.slice(0, 10).map(x => ({i: Math.round((x.a + x.b) / 2), id: x.d, colour: lev(x), text: ''})), p ? [p.a - 40, p.b + 40] : null);
}

let CSORT = 'no';
function showCompare() {
  $('mapTitle').textContent = 'The road both runs share';
  const say = t => $('list').append(el('p', t, 'small'));
  if (!B) { say('Press Compare with another run, and choose a second run of the same road. The two are lined up by place, so you can see where one was quicker.'); drawMap([{r: A, colour: () => PLAIN}], [], null); return; }
  if (!CMP.stretches.length) { say(CMP.reversed ? 'These runs are of the same road in opposite directions, so they can\'t be compared.' : 'These runs don\'t share 200 metres of road or more in the same direction, so there is nothing to compare.'); drawMap([{r: A, colour: () => PLAIN}, {r: B, colour: () => TWO}], [], null); key(PLAIN, 'first run'); key(TWO, 'second run'); return; }
  if (CMP.stretches.length > 1) {
    const lab = el('label', 'Shared stretch'), sel = el('select'); CMP.stretches.slice(0, 20).forEach((p, i) => { const o = el('option', miles(p[p.length - 1].d - p[0].d) + ' miles, from ' + miles(p[0].d) + ' miles into the first run'); o.value = i; o.selected = i === PART; sel.append(o); });
    sel.onchange = () => { PART = +sel.value; PICK = null; show(); }; lab.append(sel); $('detail').append(lab);
  }
  const p = CMP.stretches[PART], end = p[p.length - 1], rows = A.motion ? S.bendsCompared(A, S.bends(A, LEAST), p) : [], pick = rows.find(r => r.bend.no === PICK);
  const lost = end.lost; $('detail').append(el('p', 'Over ' + miles(end.d - p[0].d) + ' miles, the second run took ' + (Math.abs(lost) < .05 ? 'the same time' : Math.abs(lost).toFixed(1) + ' s ' + (lost > 0 ? 'longer' : 'less')) + ': ' + clock(end.t - p[0].t) + ', then ' + clock(end.t2 - p[0].t2) + '. GPS places each run to within a few metres, so differences under about half a second in one bend mean little.', 'small'));
  const cut = pick ? p.filter(x => x.d >= A.d[pick.bend.a] - 80 && x.d <= A.d[pick.bend.b] + 80) : p, zero = pick ? cut[0].lost : 0;
  if (pick) $('detail').append(el('h2', 'Bend ' + pick.bend.no + ', to the ' + (pick.bend.left ? 'left' : 'right')));
  const x = cut.map(q => q.d - cut[0].d), band = pick ? [80, A.d[pick.bend.b] - A.d[pick.bend.a] + 80] : null;
  chart('Speed', 'mph', x, [{v: cut.map(q => q.v * S.MPH), colour: ONE, name: 'first run'}, {v: cut.map(q => q.v2 * S.MPH), colour: TWO, name: 'second run'}], band);
  chart('Time lost by the second run', 'seconds: rising is losing time, falling is gaining', x, [{v: cut.map(q => q.lost - zero), colour: TWO, name: 'second run'}], band, true);
  if (rows.length) table([['Bend', r => r.bend.no, r => r.bend.no + (r.bend.left ? ' left' : ' right'), 'no'], ['Second run\'s time', r => r.lost, r => secs(r.lost), 'lost'], ['Slowest, first', r => r.slow, r => mph(r.slow) + ' mph', 'slow'], ['Slowest, second', r => r.slow2, r => mph(r.slow2) + ' mph', 'slow2']], rows, CSORT, v => { CSORT = v; }, r => r.bend.no);
  // gaining or losing here: over 200 m
  const rate = new Map(p.map((q, i) => { const a = p[Math.max(0, i - 20)], b = p[Math.min(p.length - 1, i + 20)]; return [Math.round(q.d / 5), b.lost - a.lost]; }));
  key(TWO, 'second run losing time'); key(ONE, 'gaining'); key(MUTED, 'about the same'); key('#3a3222', 'not shared');
  drawMap([{r: A, colour: i => { const v = rate.get(Math.round(A.d[i] / 5)); return v === undefined ? '#3a3222' : v > .5 ? TWO : v < -.5 ? ONE : MUTED; }}], rows.map(r => ({i: r.bend.apex, id: r.bend.no, colour: INK, text: String(r.bend.no)})), pick ? [pick.bend.a - 50, pick.bend.b + 50] : null);
}

// ------------------------------------------------------------------ drawing
function canvas(c) {
  const w = c.clientWidth, h = c.clientHeight, k = window.devicePixelRatio || 1; c.width = Math.round(w * k); c.height = Math.round(h * k);
  const x = c.getContext('2d'); x.setTransform(k, 0, 0, k, 0, 0); x.clearRect(0, 0, w, h); x.font = '13px system-ui, "Segoe UI", sans-serif'; return {x, w, h};
}
let AGAIN = () => {};
/** The route, coloured, with dots to choose. near: the part to show ([from, to], in tenths of a second), or null for all of it. */
function drawMap(lines, dots, near) {
  AGAIN = () => drawMap(lines, dots, near);
  const {x, w, h} = canvas($('map')), r0 = lines[0].r, cos = Math.cos(r0.lat[0] * Math.PI / 180);
  let l = Infinity, r = -Infinity, t = -Infinity, b = Infinity;
  for (const o of lines) for (let i = near && o.r === r0 ? Math.max(0, near[0]) : 0, e = near && o.r === r0 ? Math.min(o.r.n - 1, near[1]) : near ? -1 : o.r.n - 1; i <= e; i++) { const X = o.r.lon[i] * cos, Y = o.r.lat[i]; l = Math.min(l, X); r = Math.max(r, X); b = Math.min(b, Y); t = Math.max(t, Y); }
  const k = Math.min((w - 60) / Math.max(r - l, 1e-4), (h - 60) / Math.max(t - b, 1e-4)), PX = v => w / 2 + (v * cos - (l + r) / 2) * k, PY = v => h / 2 - (v - (t + b) / 2) * k;
  x.lineCap = x.lineJoin = 'round'; x.lineWidth = near ? 6 : 4;
  for (const o of lines) {
    let colour = null, px = 0, py = 0;
    for (let i = 0; i < o.r.n; i++) {
      const X = PX(o.r.lon[i]), Y = PY(o.r.lat[i]), c = o.colour(i);
      if (i && Math.hypot(X - px, Y - py) < 1.5 && i < o.r.n - 1) continue;
      if (c !== colour) { if (colour) x.stroke(); x.beginPath(); x.strokeStyle = c; if (i) x.moveTo(px, py); else x.moveTo(X, Y); colour = c; }
      x.lineTo(X, Y); px = X; py = Y;
    }
    x.stroke();
  }
  VIEW = {r: r0, X: PX, Y: PY, near, closer: part => drawMap(lines, dots, part)};
  // what was chosen in the list is the marked place, until somewhere else on the route is
  if (SPOT == null && near) { const d = dots.find(q => q.id === PICK); SPOT = d ? d.i : Math.round((near[0] + near[1]) / 2); }
  HITS = dots.map(d => ({x: PX(r0.lon[d.i]), y: PY(r0.lat[d.i]), id: d.id}));
  const said = [];
  dots.forEach((d, j) => {
    const p = HITS[j], on = d.id === PICK; if (p.x < -20 || p.x > w + 20 || p.y < -20 || p.y > h + 20) return;
    x.beginPath(); x.arc(p.x, p.y, on ? 8 : 5, 0, 7); x.fillStyle = d.colour; x.fill(); x.lineWidth = 2; x.strokeStyle = on ? '#ffb21a' : '#15110a'; x.stroke();
    if (!d.text || !on && said.some(q => Math.hypot(q.x - p.x, q.y - p.y) < 26)) return;
    said.push(p); x.fillStyle = INK; x.fillText(d.text, Math.min(w - 20, p.x + 10), Math.max(14, p.y - 8));
  });
  if (SPOT != null) { x.beginPath(); x.arc(PX(r0.lon[SPOT]), PY(r0.lat[SPOT]), 12, 0, 7); x.lineWidth = 3; x.strokeStyle = '#ffb21a'; x.stroke(); }
  showSpot(r0);
}
/** The marked place in words, and a link to it. Google is told of that one place only when the link is pressed, and nothing before. */
function showSpot(r) {
  const p = $('spot'); p.textContent = '';
  if (SPOT == null) { p.textContent = 'Press anywhere on the route to open that place in Google Maps.'; return; }
  const a = el('a', 'Open in Google Maps');
  a.href = 'https://www.google.com/maps/search/?api=1&query=' + r.lat[SPOT].toFixed(6) + '%2C' + r.lon[SPOT].toFixed(6); a.target = '_blank'; a.rel = 'noopener noreferrer';
  p.append((PICK == null ? 'Press the route again to move the mark. ' : '') + miles(r.d[SPOT]) + ' miles in, at ' + clock(r.t[SPOT]) + (r.v[SPOT] === r.v[SPOT] ? ', ' + mph(r.v[SPOT]) + ' mph' : '') + '. ', a);
}
$('map').onclick = e => {
  const b = $('map').getBoundingClientRect(), x = e.clientX - b.left, y = e.clientY - b.top, near = HITS.map(q => ({id: q.id, d: Math.hypot(q.x - x, q.y - y)})).sort((p, q) => p.d - q.d)[0];
  if (near && near.d < 14) { PICK = near.id; show(); return; }
  if (!VIEW) return;
  let best = -1, off = 40;
  for (let i = 0; i < VIEW.r.n; i++) { const d = Math.hypot(VIEW.X(VIEW.r.lon[i]) - x, VIEW.Y(VIEW.r.lat[i]) - y); if (d < off) { off = d; best = i; } }
  if (best < 0) return;
  SPOT = best;
  if (VIEW.near) { AGAIN(); return; }
  // on the whole route a fingertip covers hundreds of metres: go closer (300 m each way), where a second press is exact
  const r = VIEW.r; let from = best, to = best;
  while (from > 0 && r.d[best] - r.d[from] < 300) from--;
  while (to < r.n - 1 && r.d[to] - r.d[best] < 300) to++;
  $('whole').hidden = false; VIEW.closer([from, to]);
};
/** A graph against metres of road. band: the part to shade. Pointing at it (or touching) reads it out. */
function chart(name, about, xs, series, band, zero, least) {
  const c = el('canvas'), read = el('p', '', 'read'); $('detail').append(el('h2', name), el('p', about, 'small'), c, read);
  const legend = () => { read.textContent = ''; if (series.length > 1) series.forEach(s => { const q = el('span', null, 'key'), i = el('i'); i.style.background = s.colour; q.style.display = 'inline'; q.style.marginRight = '16px'; q.append(i, s.name); read.append(q); }); };
  let lo = zero ? 0 : least != null ? least : Infinity, hi = zero ? 0 : -Infinity;
  for (const s of series) for (const v of s.v) if (v === v) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  if (!(hi > lo)) { hi = (hi === hi && isFinite(hi) ? hi : 0) + 1; lo = isFinite(lo) ? lo : 0; }
  const pad = (hi - lo) * .08, L = 44, x0 = xs[0], x1 = xs[xs.length - 1]; hi += pad; if (least == null) lo -= pad;
  const draw = at => {
    const {x, w, h} = canvas(c), H = h - 20, X = v => L + (v - x0) / (x1 - x0 || 1) * (w - L - 6), Y = v => H - (v - lo) / (hi - lo) * (H - 6);
    if (band) { x.fillStyle = '#2a210f'; x.fillRect(X(band[0]), 0, X(band[1]) - X(band[0]), H); }
    const nice = (a, b, n) => { const q = (b - a) / n, p = Math.pow(10, Math.floor(Math.log10(q))), s = [1, 2, 5, 10].map(k => k * p).find(k => k >= q), o = []; for (let v = Math.ceil(a / s) * s; v <= b; v += s) o.push([v, s]); return o; };
    x.fillStyle = MUTED; x.strokeStyle = '#33270f'; x.lineWidth = 1; x.textAlign = 'right';
    for (const [v, s] of nice(lo, hi, 4)) { x.beginPath(); x.moveTo(L, Y(v)); x.lineTo(w, Y(v)); x.stroke(); x.fillText((Math.abs(v) < s / 1e6 ? 0 : v).toFixed(Math.max(0, -Math.floor(Math.log10(s) + 1e-9))), L - 6, Math.max(10, Y(v) + 4)); }
    x.textAlign = 'center'; const u = x1 - x0 > 3000 ? 1609.344 : 1; for (const [q, s] of nice(x0 / u, x1 / u, w < 420 ? 3 : 6)) if (X(q * u) > L + 10 && X(q * u) < w - 28) x.fillText(u > 1 ? q.toFixed(s < 1 ? 1 : 0) + ' miles' : Math.round(q) + ' m', X(q * u), h - 4);
    x.textAlign = 'left'; x.lineWidth = 2; x.lineJoin = 'round';
    for (const s of series) { x.beginPath(); x.strokeStyle = s.colour; let on = false; s.v.forEach((v, i) => { if (v !== v) { on = false; return; } if (on) x.lineTo(X(xs[i]), Y(v)); else x.moveTo(X(xs[i]), Y(v)); on = true; }); x.stroke(); }
    if (at != null) { x.strokeStyle = INK; x.lineWidth = 1; x.beginPath(); x.moveTo(X(xs[at]), 0); x.lineTo(X(xs[at]), H); x.stroke(); }
  };
  const small = Math.max(...series.map(s => Math.max(...s.v.filter(v => v === v).map(Math.abs), 0))) < 10;
  c.onpointermove = c.onpointerdown = e => { const b = c.getBoundingClientRect(), v = x0 + (e.clientX - b.left - L) / (b.width - L - 6) * (x1 - x0); let i = S.at(xs, v); i = Math.min(xs.length - 1, Math.max(0, i)); draw(i); read.textContent = Math.round(xs[i]) + ' m: ' + series.filter(s => s.v[i] === s.v[i]).map(s => s.name + ' ' + s.v[i].toFixed(small ? 2 : 0)).join(', '); };
  c.onpointerleave = () => { draw(); legend(); };
  c.redraw = draw; draw(); legend();
}
let WIDE = innerWidth;
addEventListener('resize', () => { if (A && innerWidth !== WIDE) { WIDE = innerWidth; AGAIN(); document.querySelectorAll('#detail canvas').forEach(c => c.redraw()); } });
start();
