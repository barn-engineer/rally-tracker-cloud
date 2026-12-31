// The analysis page's sums (site/analysis-sums.js), on made-up runs with known answers.   node test_analysis.js
'use strict';
const S = require('./site/analysis-sums.js');
let fails = 0;
const check = (ok, what) => { if (!ok) fails++; console.log((ok ? 'ok    ' : 'FAIL  ') + what); };
let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }, gauss = () => Math.sqrt(-2 * Math.log(rnd())) * Math.cos(6.2832 * rnd());
/**
 * A run: legs of [seconds, turning in degrees a second (+ left), speeding up in m/s²], as the logs would have it: GPS once a second and
 * 0.6 s late with some error, motion 100 times a second, the phone turned `turned` degrees in the car.
 */
function run({legs, turned = 0, noise = 1, back = false, bump = null, wrong = 0, t0 = 1.79e12}) {
  let x = 0, y = 0, h = 0, v = 10, t = 0, d = 0; const gps = [], mot = [], c = Math.cos(turned * Math.PI / 180), s = Math.sin(turned * Math.PI / 180);
  const cw = Math.cos(wrong * Math.PI / 180), sw = Math.sin(wrong * Math.PI / 180);
  for (const [secs, turn, acc] of legs) for (let i = 0; i < secs * 100; i++) {
    const w = turn * Math.PI / 180; v += acc * .01; h += w * .01; x += Math.cos(h) * v * .01; y += Math.sin(h) * v * .01; d += v * .01; t += .01;
    const f = acc + gauss() * .3, l = w * v + gauss() * .3, up = S_G + gauss() * .4 + (bump && d > bump && d < bump + 50 ? 6 * Math.sin(t * 60) : 0);
    mot.push([t0 + t * 1000, (f * cw + l * sw) / S_G, (l * cw - f * sw) / S_G, up / S_G, turn, 1, f * c - l * s, f * s + l * c, up]);
    if (Math.round(t * 100) % 100 === 0) gps.push([t0 + t * 1000 + 600, 52 + (y + gauss() * noise) / 111195, 1 + (x + gauss() * noise) / (111195 * Math.cos(52 * Math.PI / 180)), v * 2.236936, 1]);
  }
  if (back) { const e = gps.map(g => g[0]); gps.reverse().forEach((g, i) => { g[0] = e[i]; }); }
  const cols = (rows, names) => { const o = {n: rows.length}; names.forEach((k, i) => { o[k] = Float64Array.from(rows, r => r[i]); }); return o; };
  return {gps: cols(gps, ['t_ms', 'lat', 'long', 'speed_mph', 'used']), motion: cols(mot, ['t_ms', 'long_g', 'lat_g', 'vert_g', 'yaw_dps', 'mounted', 'ax', 'ay', 'az']), metres: d};
}
const S_G = 9.80665;
// straight, brake, left, straight, brake, right, ... with something different each time
const road = slow => [[10, 0, .5], [4, 0, -1.5], [5, 18, 0], [6, 0, 1.2], [5, 0, -1.4], [4, -22, 0], [8, 0, 1], [20, 0, 0], [5, 0, -1.2], [6, 14, 0], [5, 0, 1.2], [slow, 0, 0], [6, 0, -1], [5, -16, 0], [10, 0, .6], [30, 0, 0]];

const one = run({legs: road(10), turned: 35, bump: 600}), A = S.prepare(one);
check(A.motion && Math.abs(A.d[A.n - 1] - one.metres) < one.metres * .03, 'distance: ' + A.d[A.n - 1].toFixed(0) + ' m of ' + one.metres.toFixed(0));
const b = S.bends(A, .2);
check(b.length === 4 && b.map(x => x.left ? 'L' : 'R').join('') === 'LRLR', 'four bends, the right ways: ' + b.map(x => x.left ? 'L' : 'R').join(''));
check(b.every((x, i) => Math.abs(x.angle - [90, 88, 84, 80][i]) < 12), 'how far each turns: ' + b.map(x => x.angle.toFixed(0)));
check(b.every(x => x.braked > 2 && x.brake > .08 && x.brake < .2 && x.into < .8), 'braked for, in a straight line: ' + b.map(x => x.braked.toFixed(1) + '/' + x.into.toFixed(1)));
check(b.every(x => x.entry > x.slow + 3), 'in faster than the slowest: ' + b.map(x => x.entry.toFixed(0) + '>' + x.slow.toFixed(0)));
check(S.bends(A, .9).length === 0, 'none at 0.9 g');
const q = S.rough(A), worst = [...q.list].sort((x, y) => y.shake - x.shake)[0];
check(Math.abs(worst.d - 600) <= 50 && worst.shake > 3 * q.usual, 'the rough stretch found: at ' + worst.d + ' m, ' + (worst.shake / q.usual).toFixed(1) + ' times usual');
const W = S.prepare(run({legs: road(10), turned: 35, wrong: 90}));
check(W.again && S.bends(W, .2).map(x => x.left ? 'L' : 'R').join('') === 'LRLR', 'forward wrong by a quarter turn: worked out again');
// the phone out of its holder: no bends made up from it
const gone = run({legs: road(10)}); gone.motion.mounted.fill(0);
const N = S.prepare(gone); check(!N.motion && S.bends(N, .2).length === 0 && S.rough(N).list.length === 0, 'phone out of its holder: nothing from its readings');

// the same road: identical but for GPS error, then with one stretch driven slower
const same = S.compare(A, S.prepare(run({legs: road(10), turned: 80})));
check(same.stretches.length === 1 && same.stretches[0].every(p => Math.abs(p.lost) < .7), 'the same drive twice: no time lost beyond GPS error: ' + Math.max(...same.stretches[0].map(p => Math.abs(p.lost))).toFixed(2) + ' s');
const r1 = S.prepare(run({legs: road(10)}));
check(S.compare(r1, S.prepare(run({legs: road(10), back: true}))).stretches.length === 0 && S.compare(r1, S.prepare(run({legs: road(10), back: true}))).reversed, 'the road the other way: refused, and says so');
const straight = [[60, 0, 0]], slower = [[10, 0, 0], [2, 0, -2], [20, 0, 0], [2, 0, 2], [40, 0, 0]], P = S.compare(S.prepare(run({legs: straight, noise: .5})), S.prepare(run({legs: slower, noise: .5})));
// at 10 m/s, 24 s in the slow part cover 2*8 + 20*6 + 2*8 = 152 m: 15.2 s for the first run, so 8.8 s lost
const l = P.stretches[0]; check(P.stretches.length === 1 && Math.abs(l[l.length - 1].lost - 8.8) < .5, 'time lost where it was slower: ' + l[l.length - 1].lost.toFixed(1) + ' s of 8.8');
check(Math.abs(l.find(p => p.d >= 90).lost) < .5, 'and none before that');
const far = run({legs: road(10)}); far.gps.lat = far.gps.lat.map(v => v + .05);
const F = S.compare(r1, S.prepare(far)); check(!F.stretches.length && !F.reversed, 'different roads: nothing to compare');
let said = ''; try { S.prepare({motion: one.motion}); } catch (e) { said = e.message; } check(/no GPS/.test(said), 'no GPS file: says so');
console.log(fails ? 'FAILED ' + fails : 'all passed'); process.exit(fails ? 1 : 0);
