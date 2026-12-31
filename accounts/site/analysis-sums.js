'use strict';
/*
 * RallyDash analysis (trial, 1.49.0): the sums. No page code here, so that test_analysis.js can check them with node.
 *
 * Reading the files and finding the car's forward direction are copies of the controller's Runs page (rallydash-android, runs.html):
 * change both together. The rest is the start of docs/ANALYSIS-SPEC.md: bends, rough road, and two runs of the same road.
 * It only measures. Advice waits for real stages, as the spec says.
 */
const RDSums = (() => {
/**
 * A log's wanted columns as arrays of numbers (an empty cell is NaN). Works through the bytes as they arrive, making no text:
 * an hour of motion is about 50 MB. A last line without its end is still being written, and is left out.
 */
async function numbers(stream, want, bytes, progress) {
  const wide = {t_ms: 1, lat: 1, long: 1}, c = {};
  let cap = Math.max(1000, Math.ceil((bytes || 1e6) / 60)), n = 0, map = null, head = '', col = 0, cur = 0, got = 0, told = 0;
  let neg = false, any = false, frac = 0, v = 0, odd = false;
  let row, arrays;
  const grow = () => { cap *= 2; want.forEach((k, i) => { if (c[k]) { const b = new c[k].constructor(cap); b.set(c[k]); c[k] = b; arrays[i] = b; } }); };
  const r = stream.getReader();
  for (;;) {
    const {done, value} = await r.read();
    if (done) break;
    for (let i = 0; i < value.length; i++) {
      const b = value[i];
      if (!map) {
        if (b !== 10) { head += String.fromCharCode(b); if (head.length > 5000) throw new Error('not one of RallyDash\'s files'); continue; }
        const names = head.trim().split(',');
        if (!names.includes('t_ms')) throw new Error('not one of RallyDash\'s files');
        map = names.map(k => want.indexOf(k));
        arrays = want.map(k => names.includes(k) ? (c[k] = wide[k] ? new Float64Array(cap) : new Float32Array(cap)) : null);
        row = new Float64Array(want.length).fill(NaN);
        cur = map[0];
        continue;
      }
      if (b === 44 || b === 10) {
        if (cur >= 0) row[cur] = any && !odd ? (neg ? -v : v) / (frac || 1) : NaN;
        neg = any = odd = false; frac = v = 0; col++;
        if (b === 10) {
          if (row[0] > 0) { if (n === cap) grow(); for (let k = 0; k < arrays.length; k++) if (arrays[k]) arrays[k][n] = row[k]; n++; }
          row.fill(NaN); col = 0;
        }
        cur = col < map.length ? map[col] : -1;
      } else if (cur >= 0) {
        if (b >= 48 && b <= 57) { v = v * 10 + b - 48; any = true; if (frac) frac *= 10; }
        else if (b === 46) frac = 1; else if (b === 45 && !any) neg = true; else if (b !== 13) odd = true;
      }
    }
    got += value.length;
    if (progress && got - told > 5e5) { told = got; progress(got); }
  }
  if (!map) return null;
  for (const k in c) c[k] = c[k].subarray(0, n);
  c.n = n;
  // the phone's clock can be put right during a run: back into order, as everything below looks times up
  let ordered = true;
  for (let i = 1; i < n && ordered; i++) ordered = c.t_ms[i] >= c.t_ms[i - 1];
  if (!ordered) {
    const o = Uint32Array.from({length: n}, (_, i) => i).sort((a, b) => c.t_ms[a] - c.t_ms[b] || a - b);
    for (const k in c) if (k !== 'n') c[k] = c[k].constructor.from(o, i => c[k][i]);
  }
  return n ? c : null;
}
/** What's in a zip: name -> how to read it. From the list at its end, as sizes aren't known when it's packed. */
async function unzip(file) {
  const tail = new DataView(await file.slice(Math.max(0, file.size - 66000)).arrayBuffer()), out = {};
  let e = tail.byteLength - 22;
  while (e >= 0 && tail.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error(file.name + ' isn\'t complete, or isn\'t a zip file. Download it again');
  const d = new DataView(await file.slice(tail.getUint32(e + 16, true), tail.getUint32(e + 16, true) + tail.getUint32(e + 12, true)).arrayBuffer());
  for (let p = 0; p + 46 <= d.byteLength && d.getUint32(p, true) === 0x02014b50;) {
    const how = d.getUint16(p + 10, true), packed = d.getUint32(p + 20, true), full = d.getUint32(p + 24, true), nl = d.getUint16(p + 28, true), at = d.getUint32(p + 42, true);
    const name = new TextDecoder().decode(new Uint8Array(d.buffer, p + 46, nl)).split('/').pop();
    out[name] = {bytes: full, open: async () => {
      const h = new DataView(await file.slice(at, at + 30).arrayBuffer()), from = at + 30 + h.getUint16(26, true) + h.getUint16(28, true);
      const s = file.slice(from, from + packed).stream();
      if (how === 0) return s;
      if (typeof DecompressionStream === "undefined") throw new Error('This browser is too old to open a zip. Unzip it first, then open the files in it');
      return s.pipeThrough(new DecompressionStream('deflate-raw'));
    }};
    p += 46 + nl + d.getUint16(p + 30, true) + d.getUint16(p + 32, true);
  }
  return out;
}
/** The first place in t (in order) at or after x. */
const at = (t, x) => { let a = 0, b = t.length; while (a < b) { const m = (a + b) >> 1; if (t[m] < x) a = m + 1; else b = m; } return a; };
const near = (t, x) => { const i = at(t, x); return i > 0 && (i >= t.length || x - t[i - 1] < t[i] - x) ? i - 1 : i; };
/** Averaged over half a second: a car's own braking and cornering, without the engine's shake and the road's bumps. */
function smooth(t, v, half) {
  const out = new Float32Array(v.length);
  let a = 0, b = 0, sum = 0, n = 0;
  for (let i = 0; i < v.length; i++) {
    while (b < v.length && t[b] <= t[i] + half) { if (v[b] === v[b]) { sum += v[b]; n++; } b++; }
    while (t[a] < t[i] - half) { if (v[a] === v[a]) { sum -= v[a]; n--; } a++; }
    out[i] = v[i] === v[i] && n ? sum / n : NaN;
  }
  return out;
}
function metres(la1, lo1, la2, lo2) {
  const k = Math.PI / 180, x = (lo2 - lo1) * k * Math.cos((la1 + la2) / 2 * k), y = (la2 - la1) * k;
  return Math.sqrt(x * x + y * y) * 6371000;
}
/** Braking and cornering again, from the raw readings: the same as the controller's Runs page (runs.html) and Motion.gpsFix. */
function redirect(m, t, g) {
  if (!m.ax || !m.ay || !m.az || !m.long_g || !m.lat_g || !m.yaw_dps || !g) return false;
  let changed = false;
  for (let from = 0; from < m.n;) {
    if (m.mounted && m.mounted[from] === 0) { from++; continue; }
    let to = from; const up = [0, 0, 0];
    while (to < m.n && !(m.mounted && m.mounted[to] === 0)) { up[0] += m.ax[to]; up[1] += m.ay[to]; up[2] += m.az[to]; to++; }
    const k = Math.hypot(...up), u = up.map(x => x / k), on = [0, 0, 0], left = [0, 0, 0], H = [0, 0, 0];
    let hh = 0, a = 0, l = 0, car = 0, n = 0, was = -1;
    for (let i = at(g.t, t[from]); i < g.t.length && g.t[i] <= t[to - 1]; i++) {
      const dt = was < 0 ? 0 : g.t[i] - g.t[was];
      if (dt > 0 && dt < .9) continue;
      const p = was; was = i;
      if (p < 0 || dt > 2.5) continue;
      const v0 = g.v[p] * .44704, v1 = g.v[i] * .44704, x = at(t, g.t[p]), y = at(t, g.t[i]);
      if (!(Math.min(v0, v1) >= 2) || y - x < 5) continue;
      const h = [0, 0, 0]; let yaw = 0;
      for (let j = x; j < y; j++) { h[0] += m.ax[j]; h[1] += m.ay[j]; h[2] += m.az[j]; yaw += m.yaw_dps[j]; }
      const go = (v1 - v0) / dt, side = yaw / (y - x) * Math.PI / 180 * (v0 + v1) / 2;
      if (!(Math.hypot(go, side) >= .6)) continue;
      const along = (h[0] * u[0] + h[1] * u[1] + h[2] * u[2]) / (y - x);
      for (let j = 0; j < 3; j++) { h[j] = h[j] / (y - x) - along * u[j]; on[j] += h[j] * go; left[j] += h[j] * side; H[j] += h[j]; hh += h[j] * h[j]; }
      a += go; l += side; car += go * go + side * side; n++;
    }
    if (n >= 20 && car >= 100) {
      const c = left.map((x, j) => x - H[j] * l / n), f = [c[1] * u[2] - c[2] * u[1], c[2] * u[0] - c[0] * u[2], c[0] * u[1] - c[1] * u[0]].map((x, j) => x + on[j] - H[j] * a / n);
      const s = Math.hypot(...f), agree = s / Math.sqrt((hh - H.reduce((q, x) => q + x * x, 0) / n) * (car - (a * a + l * l) / n));
      if (agree >= .6) {
        const F = f.map(x => x / s / 9.80665), L = [u[1] * F[2] - u[2] * F[1], u[2] * F[0] - u[0] * F[2], u[0] * F[1] - u[1] * F[0]];
        let off = 0, most = 0, w = 0;
        for (let j = from; j < to; j++) {
          const x = m.ax[j] * F[0] + m.ay[j] * F[1] + m.az[j] * F[2], y = m.ax[j] * L[0] + m.ay[j] * L[1] + m.az[j] * L[2];
          // how different, over about 2 s, whatever the sampling
          w += ((x - m.long_g[j]) - w) * .005 || 0; most = Math.max(most, Math.abs(w)); off++;
          m.long_g[j] = x; m.lat_g[j] = y;
        }
        if (off && most > .05) changed = true;
      }
    }
    from = to;
  }
  return changed;
}

const G = 9.80665, STEP = .1, MPH = 2.236936;
// GPS says where the car was a little late: about this much on a real drive (30 Dec 2026)
const GPS_LATE = .6;
const median = a => { const b = Float64Array.from(a).sort(); return b.length ? b[b.length >> 1] : 0; };

/** One run on an even clock, ten times a second: speed (m/s), distance (m), place (m east and north), forward and sideways g, shake. */
function prepare(d) {
  const g = d.gps, m = d.motion;
  if (!g) throw new Error('there is no GPS file in it');
  const keep = [];
  for (let i = 0; i < g.n; i++) if ((!g.used || g.used[i] !== 0) && g.lat[i] === g.lat[i] && g.long[i] === g.long[i] && g.speed_mph[i] === g.speed_mph[i]) keep.push(i);
  if (keep.length < 30) throw new Error('it has too few good GPS readings');
  const t0 = g.t_ms[keep[0]], gt = Float64Array.from(keep, i => (g.t_ms[i] - t0) / 1000), v = Float64Array.from(keep, i => g.speed_mph[i] / MPH);
  const lat = Float64Array.from(keep, i => g.lat[i]), lon = Float64Array.from(keep, i => g.long[i]), dist = new Float64Array(keep.length);
  for (let i = 1; i < gt.length; i++) dist[i] = dist[i - 1] + (v[i] < .67 && v[i - 1] < .67 ? 0 : metres(lat[i - 1], lon[i - 1], lat[i], lon[i]));
  const n = Math.floor((gt[gt.length - 1] - gt[0]) / STEP) + 1, F = () => new Float32Array(n).fill(NaN);
  const r = {t0, n, t: Float64Array.from({length: n}, (_, i) => i * STEP), v: F(), d: new Float64Array(n), lat: new Float64Array(n), lon: new Float64Array(n), f: F(), s: F(), shake: F(), hit: F(), yaw: F(), motion: false, drove: false};
  for (let i = 0, k = 0; i < n; i++) {
    while (k < gt.length - 2 && gt[k + 1] <= r.t[i]) k++;
    const span = gt[k + 1] - gt[k], q = Math.min(1, Math.max(0, (r.t[i] - gt[k]) / (span || 1)));
    r.d[i] = dist[k] + q * (dist[k + 1] - dist[k]); r.lat[i] = lat[k] + q * (lat[k + 1] - lat[k]); r.lon[i] = lon[k] + q * (lon[k + 1] - lon[k]);
    if (span <= 3) r.v[i] = v[k] + q * (v[k + 1] - v[k]);
  }
  r.drove = r.v.filter(v => v > 4.5).length > 100;
  if (m && m.long_g && m.lat_g && m.vert_g && m.yaw_dps) {
    // on the clock of the GPS's own places: what the phone felt GPS_LATE earlier than the fix arrived
    const t = Float64Array.from(m.t_ms, x => (x - t0) / 1000 + GPS_LATE);
    for (let i = 0; i < m.n; i++) if (m.mounted && m.mounted[i] === 0) m.long_g[i] = m.lat_g[i] = m.vert_g[i] = m.yaw_dps[i] = NaN;
    r.again = redirect(m, t, {t: gt, v: Float64Array.from(v, x => x * MPH)});
    const f = smooth(t, m.long_g, .25), s = smooth(t, m.lat_g, .25), y = smooth(t, m.yaw_dps, .25), z = smooth(t, m.vert_g, .25);
    for (let i = 0, a = 0; i < n; i++) {
      while (a < m.n && t[a] < r.t[i] - STEP / 2) a++;
      let sum = 0, k = 0, hit = 0;
      for (let b = a; b < m.n && t[b] < r.t[i] + STEP / 2; b++) { const h = m.vert_g[b] - z[b]; if (h === h) { sum += h * h; k++; hit = Math.max(hit, Math.abs(h)); } }
      if (!k) continue;
      const c = Math.min(m.n - 1, a + (k >> 1));
      r.f[i] = f[c]; r.s[i] = s[c]; r.yaw[i] = y[c]; r.shake[i] = sum / k; r.hit[i] = hit;
    }
    // what's left standing over a whole drive is the levelling, not the driving
    const on = []; for (let i = 0; i < n; i++) if (r.v[i] > 4.5 && r.f[i] === r.f[i]) on.push(i);
    if (on.length > 600) { const mf = median(on.map(i => r.f[i])), ms = median(on.map(i => r.s[i])); for (let i = 0; i < n; i++) { r.f[i] -= mf; r.s[i] -= ms; } }
    r.motion = on.length > 100;
  }
  return r;
}

/** The whole run in a few figures. */
function summary(r) {
  let drive = 0, brake = 0, go = 0, turn = 0, top = 0, felt = 0; const grip = [], d0 = r.d[r.n - 1];
  for (let i = 0; i < r.n; i++) {
    if (r.v[i] > top) top = r.v[i];
    if (!(r.v[i] > 4.5)) continue;
    drive++;
    if (r.f[i] !== r.f[i]) continue;
    felt++;
    if (r.f[i] < -.08) brake++; if (r.f[i] > .08) go++; if (Math.abs(r.s[i]) > .15) turn++;
    grip.push(Math.hypot(r.f[i], r.s[i]));
  }
  grip.sort((a, b) => a - b);
  return {metres: d0, driving: drive * STEP, top, brake: brake / (felt || 1), go: go / (felt || 1), turn: turn / (felt || 1), usual: grip.length ? grip[Math.floor(grip.length * .95)] : null, most: grip.length ? grip[grip.length - 1] : null};
}

/** Each bend: sideways force of at least `least` g one way, for a second or more. */
function bends(r, least) {
  const out = [];
  let cur = null;
  const end = () => { if (cur && (cur.b - cur.a) * STEP >= 1) out.push(cur); cur = null; };
  for (let i = 0; i < r.n; i++) {
    if (!(r.v[i] > 4.5) || !(Math.abs(r.s[i]) > least)) continue;
    const side = Math.sign(r.s[i]);
    if (cur && side === cur.side && i - cur.b <= 5) cur.b = i; else { end(); cur = {side, a: i, b: i}; }
  }
  end();
  return out.map((c, k) => {
    let apex = c.a; for (let i = c.a; i <= c.b; i++) if (Math.abs(r.s[i]) > Math.abs(r.s[apex])) apex = i;
    const from = Math.max(0, c.a - 40), to = Math.min(r.n - 1, c.b + 20);
    let entry = 0, slow = Infinity, brake = 0, exit = 0, grip = 0, braked = 0, into = 0, angle = 0;
    for (let i = from; i <= to; i++) {
      if (i <= c.a) entry = Math.max(entry, r.v[i] || 0);
      if (i >= c.a - 10 && i <= c.b + 5 && r.v[i] < slow) slow = r.v[i];
      if (i <= apex && r.f[i] < -.08) { braked += STEP; brake = Math.min(brake, r.f[i]); if (i >= c.a) into += STEP; }
      if (i >= apex && r.f[i] > exit) exit = r.f[i];
      if (i >= c.a && i <= c.b) { grip = Math.max(grip, Math.hypot(r.f[i], r.s[i])); angle += (r.yaw[i] || 0) * STEP; }
    }
    if (braked < .3) { braked = 0; brake = 0; into = 0; }
    return {no: k + 1, left: c.side > 0, a: c.a, b: c.b, apex, d: r.d[apex], t: r.t[apex], entry, slow, brake: -brake, braked, into, exit, side: Math.abs(r.s[apex]), grip, angle: Math.abs(angle)};
  });
}

/** Every 50 m of road: how much the car shook up and down (g), and its hardest jolt. Slow stretches (under 10 mph) are left out. */
function rough(r) {
  const by = new Map();
  for (let i = 0; i < r.n; i++) {
    if (!(r.v[i] > 4.5) || r.shake[i] !== r.shake[i]) continue;
    const k = Math.floor(r.d[i] / 50); let b = by.get(k);
    if (!b) by.set(k, b = {d: k * 50, a: i, b: i, sum: 0, n: 0, hit: 0, v: 0});
    b.b = i; b.sum += r.shake[i]; b.n++; b.hit = Math.max(b.hit, r.hit[i]); b.v += r.v[i];
  }
  const list = [...by.values()].filter(b => b.n >= 8).map(b => ({d: b.d, a: b.a, b: b.b, shake: Math.sqrt(b.sum / b.n), hit: b.hit, v: b.v / b.n}));
  return {list, usual: median(list.map(b => b.shake))};
}

/** Every 5 m along a run: where, which way it was going, and when. */
function along(r) {
  const k = Math.PI / 180, out = [];
  for (let i = 1, d = 0; i < r.n; i++) while (d <= r.d[i] && r.d[i] > r.d[i - 1]) {
    const q = Math.max(0, (d - r.d[i - 1]) / (r.d[i] - r.d[i - 1]));
    out.push({d, t: r.t[i - 1] + q * STEP, v: r.v[i], lat: r.lat[i - 1] + q * (r.lat[i] - r.lat[i - 1]), lon: r.lon[i - 1] + q * (r.lon[i] - r.lon[i - 1])}); d += 5;
  }
  if (!out.length) return out;
  const c = Math.cos(out[0].lat * k) * 6371000 * k;
  for (const p of out) { p.x = p.lon * c; p.y = p.lat * 6371000 * k; }
  out.forEach((p, i) => { const a = out[Math.max(0, i - 2)], b = out[Math.min(out.length - 1, i + 2)], l = Math.hypot(b.x - a.x, b.y - a.y) || 1; p.hx = (b.x - a.x) / l; p.hy = (b.y - a.y) / l; });
  return out;
}

/**
 * Two runs of the same road. Each place in the second is found on the first (within 20 m, going the same way), so that they line up by
 * place and not by time. Returns the shared stretches, longest first: for every 5 m of the first run, the second's time and speed there,
 * and how much time it had lost (+) or gained (-) since the stretch began. The runs can only be lined up as well as GPS allows.
 */
function compare(A, B) {
  const a = along(A), b = along(B), cells = new Map(), key = (x, y) => Math.floor(x / 30) + ',' + Math.floor(y / 30);
  if (a.length < 40 || b.length < 40) return {stretches: [], reversed: false};
  const cos = Math.cos(a[0].lat * Math.PI / 180) * 6371000 * Math.PI / 180; for (const p of b) p.x = p.lon * cos;     // on the first run's own scale
  a.forEach((p, i) => { const k = key(p.x, p.y); if (!cells.has(k)) cells.set(k, []); cells.get(k).push(i); });
  let other = 0, same = 0;
  const near = p => {
    const out = [], cx = Math.floor(p.x / 30), cy = Math.floor(p.y / 30); let back = false;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const q of cells.get((cx + i) + ',' + (cy + j)) || []) {
      const s = a[q], dx = p.x - s.x, dy = p.y - s.y, off = Math.hypot(dx, dy), way = p.hx * s.hx + p.hy * s.hy;
      if (off > 20) continue;
      if (way > .64) out.push({q, off, d: s.d + dx * s.hx + dy * s.hy}); else if (way < -.64) back = true;
    }
    if (out.length) same++; else if (back) other++;
    return out;
  };
  const chains = []; let cur = null, lost = 0;
  b.forEach((p, j) => {
    const c = near(p);
    if (!c.length) return;
    if (cur && j - cur.j <= 40) {
      const ok = c.filter(x => x.q >= cur.q - 1 && x.q <= cur.q + (j - cur.j) * 1.5 + 6).sort((x, y) => x.off - y.off)[0];
      if (ok) { cur.q = Math.max(cur.q, ok.q); cur.j = j; lost = 0; if (ok.d > cur.list[cur.list.length - 1].d) cur.list.push({d: ok.d, t: p.t, v: p.v}); return; }
      if (++lost < 10) return;
    }
    const first = c.sort((x, y) => x.off - y.off)[0];
    cur = {q: first.q, j, list: [{d: first.d, t: p.t, v: p.v}]}; chains.push(cur); lost = 0;
  });
  const stretches = chains.map(c => {
    const l = c.list, from = Math.max(0, Math.ceil(l[0].d / 5)), to = Math.min(a.length - 1, Math.floor(l[l.length - 1].d / 5)), pts = [];
    for (let i = from, k = 0; i <= to; i++) {
      while (k < l.length - 2 && l[k + 1].d < a[i].d) k++;
      const q = (a[i].d - l[k].d) / (l[k + 1].d - l[k].d), t2 = l[k].t + q * (l[k + 1].t - l[k].t);
      pts.push({d: a[i].d, t: a[i].t, t2, v: a[i].v, v2: l[k].v + q * (l[k + 1].v - l[k].v), lat: a[i].lat, lon: a[i].lon});
    }
    if (pts.length) {
      // over 50 m: GPS puts the car a metre or two forward or back each second, which isn't time gained or lost
      const raw = pts.map(p => p.t2 - p.t), soft = raw.map((_, i) => { const w = Math.min(5, i, raw.length - 1 - i); let s = 0; for (let j = i - w; j <= i + w; j++) s += raw[j]; return s / (2 * w + 1); });
      pts.forEach((p, i) => { p.lost = soft[i] - soft[0]; });
    }
    return pts;
  }).filter(p => p.length >= 40).sort((x, y) => y.length - x.length);
  return {stretches, reversed: !stretches.length && other > same && other >= 40};
}
/** For each bend of the first run in a shared stretch, from 50 m before it to 50 m after: the second run's time lost, and both slowest speeds. */
function bendsCompared(A, list, pts) {
  return list.map(b => {
    const from = A.d[b.a] - 50, to = A.d[b.b] + 50, p = pts.filter(x => x.d >= from && x.d <= to);
    if (from < pts[0].d || to > pts[pts.length - 1].d || p.length < 5) return null;
    return {bend: b, lost: p[p.length - 1].lost - p[0].lost, slow: Math.min(...p.map(x => x.v)), slow2: Math.min(...p.map(x => x.v2))};
  }).filter(Boolean);
}
return {numbers, unzip, prepare, summary, bends, rough, compare, bendsCompared, metres, at, MPH};
})();
if (typeof module !== 'undefined') module.exports = RDSums;
