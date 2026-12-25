/* Rally Control: a control-centre view of every car.
 *
 * For each car: a mirror of the in-car RallyDash dashboard (RallyDash 1.5.0 layout, drawn from the car's own
 * "dash" settings when it has sent them, otherwise the stock layout), and under it the other parameters:
 * g-meter, GPS quality, 10-minute trends and recent events. Page-wide: possible-off alerts and an event log.
 *
 * Data: get_vehicles (vehicles_url in setglobal.js)
 *   ?full=1              every second: each car's whole newest message
 *   &dash=1              at start and every minute: each car's newest dashboard layout
 *   &events_since=<ms>   every 10 seconds: recent motion events of all cars
 * Engine values are shown as they arrive, never interpolated (RallyDash design doc, "Building the web view").
 */
(function () {
'use strict';

var POLL_MS = 1000, DASH_MS = 60000, EVENTS_MS = 10000;
var STALE_S = 5;                 // after this long with no message, the dash shows the no-data look
var TREND_MS = 10 * 60 * 1000;   // trend lines cover the last 10 minutes
var SHOW_CARS_HEARD_H = 24;      // cars heard from in the last day are shown unless switched off

/* ------------------------------------------------------------------ */
/*  Small helpers                                                      */
/* ------------------------------------------------------------------ */
function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; }
function num(v) { if (v === null || v === undefined || v === '') return null; var n = typeof v === 'number' ? v : parseFloat(v); return isFinite(n) ? n : null; }
function pad2(n) { return (n < 10 ? '0' : '') + n; }
function hhmmss(ms) { var d = new Date(ms); return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds()); }
function ago(s) {
    if (s < 1) return 'now';
    if (s < 60) return Math.round(s) + ' s ago';
    if (s < 3600) return Math.round(s / 60) + ' min ago';
    if (s < 86400) return (s / 3600).toFixed(1) + ' h ago';
    return Math.round(s / 86400) + ' days ago';
}
function store(k, v) { try { if (v === undefined) return JSON.parse(localStorage.getItem(k)); localStorage.setItem(k, JSON.stringify(v)); } catch (e) { return null; } }
function vehiclesUrl() { return (typeof vehicles_url !== 'undefined' && vehicles_url) ? vehicles_url : null; }
function mapLink(id) { return './?v=' + encodeURIComponent(id); }

/* ------------------------------------------------------------------ */
/*  Decoding a message                                                 */
/* ------------------------------------------------------------------ */
// Speeduino: the ecu field is the ECU's reply as comma-separated hex bytes (RallyDash design doc, "Data").
function decodeSpeeduino(hex, dash) {
    if (typeof hex !== 'string' || !hex) return null;
    var b = hex.split(',').map(function (x) { return parseInt(x, 16); });
    if (b.length < 25 || b.slice(0, 25).some(isNaN)) return null;
    var n = b.length, u16 = function (i) { return b[i] + 256 * b[i + 1]; };
    var squirts = num(dash && dash.squirts) || num(typeof INJ_SQUIRTS !== 'undefined' ? INJ_SQUIRTS : null) || 1;
    var lb = num(dash && dash.launch_byte); if (lb === null) lb = 74;
    var rpm = u16(14), pwUs = u16(20);
    var d = {
        bytes: n,
        rpm: rpm,
        clt: b[7] - 40, iat: b[6] - 40,
        afr: b[10] / 10, afr_target: b[19] / 10,
        batt: b[9] / 10,
        map: u16(4),
        tps: b[24] / 2,
        adv: n > 23 ? (b[23] > 127 ? b[23] - 256 : b[23]) : null,
        pw: pwUs / 1000,
        duty: rpm > 0 ? Math.min(100, pwUs / 1000 * rpm * squirts / 1200) : 0,
        dwell: b[3] / 10, ego: b[11], ve: b[18],
        running: !!(b[2] & 1), cranking: !!(b[2] & 2),
        ase: !!(b[2] & 4), wue: !!(b[2] & 8),
        accel: !!(b[2] & 16) || !!(b[2] & 64), decel: !!(b[2] & 32) || !!(b[2] & 128),
        dfco: !!(b[1] & 16), fuel_cut_boost: !!(b[1] & 32)
    };
    if (n > 31) {
        d.launch_hard = !!(b[31] & 1); d.launch_soft = !!(b[31] & 2);
        d.hard_limit = !!(b[31] & 4); d.soft_limit = !!(b[31] & 8);
        d.error = !!(b[31] & 32); d.sync = !!(b[31] & 128);
        d.idle = !!(b[31] & 64); d.boost_cut = !!(b[31] & 16) || d.fuel_cut_boost;
        d.boost = b[29] * 2; d.boost_duty = b[30];
    }
    if (n > 40) d.baro = b[40];
    if (n > lb && lb >= 0) { d.clutch = !!(b[lb] & 32); d.armed = !!(b[lb] & 64); d.clutch_fault = !!(b[lb] & 128); }
    if (n > 102) { d.vss = u16(100); d.gear = b[102]; }
    if (n > 104) { d.fuel_press = b[103]; d.oil_press = b[104]; }
    if (n > 111) d.fuel_temp = b[111] - 40;
    if (n > 82) { d.half_sync = !!(b[82] & 16); d.nitrous = !!(b[82] & 2); d.fuel2 = !!(b[82] & 4); }
    if (n > 83) d.protect = ['RPM', 'MAP', 'OIL', 'AFR', 'COOLANT'].filter(function (x, i) { return b[83] & (1 << i); });
    if (n > 106) { d.vvt_error = !!(b[106] & 6); d.fan = !!(b[106] & 8); d.staging = !!(b[106] & 32); }
    if (n > 110) d.outputs = b[110];
    if (n > 120) d.emap = u16(119);
    return d;
}

var OBD_KEYS = ['rpm', 'clt_c', 'iat_c', 'tps_pct', 'map_kpa', 'afr', 'load_pct', 'batt_v', 'advance_deg', 'maf_gs', 'oil_c', 'kmh'];
function isObd(p) { return !!p && OBD_KEYS.some(function (k) { return num(p[k]) !== null; }); }

// Everything the dash and the extras need from one message, with no-data where it is too old.
function readMessage(p, dash, stale) {
    var r = {p: p || {}, s: null, obd: false, engine: false};
    if (!p || stale) return r;
    r.s = decodeSpeeduino(p.ecu, dash);
    r.obd = !r.s && isObd(p);
    r.engine = !!r.s || r.obd;
    return r;
}

/* ------------------------------------------------------------------ */
/*  Gauge catalogue                                                    */
/* ------------------------------------------------------------------ */
// The in-car gauges come from RallyDash's web/fields.js. This is the same idea for the values an AWS message
// carries; ids follow RallyDash's examples (clt, g_lat, gps_speed, oil_press). Unknown ids show unlit, labelled.
//   label, unit, whole digits, decimals, get(r) -> number or null, note(r) -> text, limit: 'high'|'low'|'both'
function S(k) { return function (r) { return r.s && r.s[k] !== undefined ? r.s[k] : null; }; }
function O(k) { return function (r) { return r.obd ? num(r.p[k]) : null; }; }
function SO(sk, ok) { return function (r) { return r.s ? (r.s[sk] !== undefined ? r.s[sk] : null) : r.obd ? num(r.p[ok]) : null; }; }
function P(k) { return function (r) { return num(r.p[k]); }; }
var FIELDS = {
    clt:        {label: 'Coolant',      unit: '°C',  d: 3, f: 0, get: SO('clt', 'clt_c')},
    iat:        {label: 'Inlet air',    unit: '°C',  d: 3, f: 0, get: SO('iat', 'iat_c')},
    afr:        {label: 'Air–fuel', unit: '',        d: 2, f: 1, get: SO('afr', 'afr'),
                 note: function (r) { return r.s && r.s.afr_target ? 'target ' + r.s.afr_target.toFixed(1) : ''; }},
    afr_target: {label: 'AFR target',   unit: '',        d: 2, f: 1, get: S('afr_target')},
    batt:       {label: 'Battery',      unit: 'V',       d: 2, f: 1, get: SO('batt', 'batt_v'), limit: 'low'},
    map:        {label: 'Manifold',     unit: 'kPa',     d: 3, f: 0, get: SO('map', 'map_kpa')},
    tps:        {label: 'Throttle',     unit: '%',       d: 3, f: 0, get: SO('tps', 'tps_pct')},
    adv:        {label: 'Ignition',     unit: '°',   d: 3, f: 0, get: SO('adv', 'advance_deg'), note: function () { return 'advance'; }},
    duty:       {label: 'Injector duty', unit: '%',      d: 3, f: 0, get: S('duty')},
    load:       {label: 'Engine load',  unit: '%',       d: 3, f: 0, get: O('load_pct')},
    rpm:        {label: 'Engine rpm',   unit: '',        d: 4, f: 0, get: SO('rpm', 'rpm')},
    pw:         {label: 'Pulse width',  unit: 'ms',      d: 2, f: 1, get: S('pw')},
    ve:         {label: 'VE',           unit: '%',       d: 3, f: 0, get: S('ve')},
    ego:        {label: 'EGO corr',     unit: '%',       d: 3, f: 0, get: S('ego')},
    dwell:      {label: 'Dwell',        unit: 'ms',      d: 2, f: 1, get: S('dwell')},
    boost:      {label: 'Boost target', unit: 'kPa',     d: 3, f: 0, get: S('boost')},
    baro:       {label: 'Baro',         unit: 'kPa',     d: 3, f: 0, get: S('baro')},
    fuel_press: {label: 'Fuel press',   unit: '',        d: 3, f: 0, get: S('fuel_press')},
    oil_press:  {label: 'Oil press',    unit: '',        d: 3, f: 0, get: S('oil_press')},
    fuel_temp:  {label: 'Fuel temp',    unit: '°C',  d: 3, f: 0, get: S('fuel_temp')},
    oil_temp:   {label: 'Oil temp',     unit: '°C',  d: 3, f: 0, get: O('oil_c')},
    maf:        {label: 'Air flow',     unit: 'g/s',     d: 3, f: 1, get: O('maf_gs')},
    fuel_level: {label: 'Fuel level',   unit: '%',       d: 3, f: 0, get: O('fuel_level_pct'), limit: 'low'},
    stft:       {label: 'Fuel trim S',  unit: '%',       d: 2, f: 0, get: O('stft_pct'), limit: 'both'},
    ltft:       {label: 'Fuel trim L',  unit: '%',       d: 2, f: 0, get: O('ltft_pct'), limit: 'both'},
    g_lon:      {label: 'Accel/brake',  unit: 'g',       d: 1, f: 2, get: P('g_lon'), limit: 'both'},
    g_lat:      {label: 'Cornering',    unit: 'g',       d: 1, f: 2, get: P('g_lat'), limit: 'both'},
    g_vert:     {label: 'Vertical',     unit: 'g',       d: 1, f: 2, get: P('g_vmax'), limit: 'both'},
    yaw:        {label: 'Yaw rate',          unit: '°/s', d: 3, f: 0, get: P('yaw'), limit: 'both'},
    gps_speed:  {label: 'GPS speed',    unit: 'mph',     d: 3, f: 0, get: P('speed')},
    heading:    {label: 'Heading',      unit: '°',   d: 3, f: 0, get: P('course')},
    alt:        {label: 'Altitude',     unit: 'm',       d: 4, f: 0, get: P('alt')},
    sats:       {label: 'Satellites',   unit: '',        d: 2, f: 0, get: P('sats')},
    gear:       {label: 'Gear',         unit: '',        d: 1, f: 0, get: S('gear')},
    vss:        {label: 'Car speed',    unit: '',        d: 3, f: 0, get: SO('vss', 'kmh')}
};
var ALIASES = {coolant: 'clt', iat_c: 'iat', inlet: 'iat', air_fuel: 'afr', battery: 'batt', batt_v: 'batt', map_kpa: 'map',
               throttle: 'tps', tps_pct: 'tps', advance: 'adv', ign: 'adv', ignition: 'adv', inj_duty: 'duty', load_pct: 'load',
               oil_c: 'oil_temp', speed: 'gps_speed', course: 'heading', altitude: 'alt', fuel_pressure: 'fuel_press',
               oil_pressure: 'oil_press', g_vmax: 'g_vert', kmh: 'vss'};
function field(id) {
    var k = FIELDS[id] ? id : ALIASES[id];
    return k ? FIELDS[k] : {label: String(id), unit: '', d: 3, f: 0, get: function () { return null; }, unknown: true};
}
// The stock eight depend on the car's engine data (RallyDash 1.8.0, fields.js stockFor(source)).
var STOCK = {
    speeduino: ['clt', 'iat', 'afr', 'batt', 'map', 'tps', 'adv', 'duty'],
    obd:       ['clt', 'iat', 'batt', 'load', 'map', 'tps', 'adv', 'maf'],
    none:      ['gps_speed', 'heading', 'alt', 'sats', 'g_lon', 'g_lat', 'g_vert', 'yaw']
};
function kindOf(p, dash) {
    var src = dash && dash.source ? String(dash.source).toLowerCase() : '';
    if (STOCK[src]) return src;
    if (!p) return 'speeduino';
    if (decodeSpeeduino(p.ecu, dash)) return 'speeduino';
    return isObd(p) ? 'obd' : 'none';
}

/* ------------------------------------------------------------------ */
/*  Status lights (RallyDash 1.7.0 "lamps")                            */
/* ------------------------------------------------------------------ */
// Speeduino status bits, as in the design doc's table (fields.js LAMPS). get(s) -> null when the reply is too
// short to carry the bit (drawn with a dashed border), else {on, cls, text}. cls: on | good | warn | alarm.
function lamp(on, cls, text) { return {on: !!on, cls: cls || 'on', text: text}; }
function bit(k, cls, need) { return function (s) { return (need && s.bytes <= need) || s[k] === undefined ? null : lamp(s[k], cls); }; }
var LAMPS = {
    sync:      {label: 'Sync', get: function (s) {
                    if (s.sync === undefined) return null;
                    if (s.sync && s.half_sync) return lamp(true, 'warn', 'HALF SYNC');
                    if (s.sync) return lamp(true, 'good', 'FULL SYNC');
                    return s.rpm > 0 ? lamp(true, 'alarm', 'NO SYNC') : lamp(false, '', 'SYNC'); }},
    running:   {label: 'Running', get: bit('running', 'good')},
    cranking:  {label: 'Cranking', get: bit('cranking', 'on')},
    ase:       {label: 'ASE', get: bit('ase', 'on')},
    wue:       {label: 'WUE', get: bit('wue', 'on')},
    accel:     {label: 'Accel enrich', get: bit('accel', 'on')},
    decel:     {label: 'Decel enrich', get: bit('decel', 'on')},
    dfco:      {label: 'DFCO', get: bit('dfco', 'on')},
    idle:      {label: 'Idle control', get: bit('idle', 'on')},
    rev_limit: {label: 'Rev limit', get: function (s) { return s.hard_limit === undefined ? null : lamp(s.hard_limit || s.soft_limit, 'warn'); }},
    launch:    {label: 'Launch', get: function (s) { return s.launch_hard === undefined ? null : lamp(s.launch_hard || s.launch_soft, 'warn'); }},
    boost_cut: {label: 'Boost cut', get: bit('boost_cut', 'warn')},
    error:     {label: 'ECU error', get: bit('error', 'alarm')},
    nitrous:   {label: 'Nitrous', get: bit('nitrous', 'on')},
    fuel2:     {label: 'Fuel table 2', get: bit('fuel2', 'on')},
    protect:   {label: 'Protect', get: function (s) {
                    if (!s.protect) return null;
                    return s.protect.length ? lamp(true, 'alarm', 'PROTECT ' + s.protect.join(' ')) : lamp(false, 'alarm'); }},
    vvt_error: {label: 'VVT error', get: bit('vvt_error', 'alarm')},
    fan:       {label: 'Fan', get: bit('fan', 'good')},
    staging:   {label: 'Staging', get: bit('staging', 'on')},
    clutch:    {label: 'Clutch', get: bit('clutch', 'on')},
    armed:     {label: 'Armed', get: bit('armed', 'good')}
};
for (var oi = 1; oi <= 8; oi++) (function (i) {
    LAMPS['out' + i] = {label: 'Output ' + i, get: function (s) { return s.outputs === undefined ? null : lamp(s.outputs & (1 << (i - 1)), 'on'); }};
})(oi);
var LAMP_ALIASES = {ecu_error: 'error', revlimit: 'rev_limit', rev: 'rev_limit', protection: 'protect', engine_protect: 'protect',
                    vvt: 'vvt_error', table2: 'fuel2', fuel_table2: 'fuel2', after_start: 'ase', warmup: 'wue'};
function lampDef(id) {
    id = String(id);
    var m = /^(?:out|output|pout|prog_out)_?(\d)$/.exec(id);
    var k = LAMPS[id] ? id : LAMP_ALIASES[id] || (m ? 'out' + m[1] : null);
    return k ? LAMPS[k] : {label: id, get: function () { return null; }, unknown: true};
}

/* ------------------------------------------------------------------ */
/*  Alarm rules (RallyDash defaults; the car's own limits win)          */
/* ------------------------------------------------------------------ */
var DEFAULT_ALARMS = {coolant_warn: 98, coolant_alarm: 105, iat_warn: 60, battery_low: 12, afr_lean: 15.5, afr_lean_tps: 50, afr_lean_rpm: 2500};
function carAlarms(dash) {
    var a = {}, src = (dash && dash.alarms) || {};
    Object.keys(DEFAULT_ALARMS).forEach(function (k) { a[k] = num(src[k]) !== null ? num(src[k]) : DEFAULT_ALARMS[k]; });
    return a;
}
function tileLevel(key, fdef, v, r, tile, al) {
    if (v === null) return '';
    var rpm = r.s ? r.s.rpm : r.obd ? num(r.p.rpm) : null, tps = r.s ? r.s.tps : r.obd ? num(r.p.tps_pct) : null;
    var lvl = '';
    // built-in rules
    if (key === 'clt') lvl = v >= al.coolant_alarm ? 'alarm' : v >= al.coolant_warn ? 'warn' : '';
    else if (key === 'iat') lvl = v >= al.iat_warn ? 'warn' : '';
    else if (key === 'batt') lvl = (v < al.battery_low && rpm !== null && rpm > 400) ? 'warn' : '';
    else if (key === 'afr') lvl = (v > al.afr_lean && tps !== null && tps >= al.afr_lean_tps && rpm !== null && rpm >= al.afr_lean_rpm) ? 'alarm' : '';
    // the tile's own limits: at or above; at or below for battery and fuel level; either way for g, trims, yaw
    var dir = fdef.limit || 'high';
    var hit = function (lim) {
        lim = num(lim);
        if (lim === null) return false;
        return dir === 'low' ? v <= lim : dir === 'both' ? Math.abs(v) >= Math.abs(lim) : v >= lim;
    };
    if (tile && hit(tile.alarm)) lvl = 'alarm';
    else if (tile && lvl !== 'alarm' && hit(tile.warn)) lvl = 'warn';
    return lvl;
}

/* ------------------------------------------------------------------ */
/*  Digits (DSEG7: "8"s for the unlit segments, "!" is a blank digit)   */
/* ------------------------------------------------------------------ */
function segText(v, d, f, empty) {
    var ghost = new Array(d + 1).join('8') + (f ? '.' + new Array(f + 1).join('8') : '');
    if (v === null || v === undefined || !isFinite(v)) {
        // no value: dashes (rpm, speed, gear), or nothing over the unlit 8s (gauges; the point stays unlit too)
        return {ghost: ghost, text: empty === 'dash' ? ghost.replace(/8/g, '-') : ''};
    }
    var max = Math.pow(10, d) - Math.pow(10, -f), neg = v < 0, a = Math.abs(v);
    if (neg && d < 2) { a = 0; neg = false; }
    var lim = neg ? Math.pow(10, d - 1) - Math.pow(10, -f) : max;
    if (a > lim) a = lim;                                   // too big for the digits: all 9s
    var s = a.toFixed(f), parts = s.split('.'), whole = parts[0];
    if (neg) whole = '-' + whole;
    while (whole.length < d) whole = '!' + whole;
    return {ghost: ghost, text: whole + (f ? '.' + parts[1] : '')};
}
function digits(cls) {
    var w = el('span', 'dg' + (cls ? ' ' + cls : ''));
    w.appendChild(el('span', 'gh'));
    w.appendChild(el('span', 'v'));
    return w;
}
function setDigits(w, v, d, f, empty) {
    var t = segText(v, d, f, empty);
    if (w.firstChild.textContent !== t.ghost) w.firstChild.textContent = t.ghost;
    if (w.lastChild.textContent !== t.text) w.lastChild.textContent = t.text;
}

/* ------------------------------------------------------------------ */
/*  One car's dash mirror                                              */
/* ------------------------------------------------------------------ */
function layoutOf(dash, kind) {
    var tiles = (dash && Array.isArray(dash.tiles) && dash.tiles.length) ? dash.tiles : 'stock';
    kind = STOCK[kind] ? kind : 'speeduino';
    var list = tiles === 'stock' ? STOCK[kind].map(function (f) { return {f: f}; }) : tiles.map(function (t) { return typeof t === 'string' ? {f: t} : t; });
    var lamps = (dash && Array.isArray(dash.lamps)) ? dash.lamps.slice(0, 12).map(function (l) { return typeof l === 'string' ? {f: l} : l; }) : [];
    return {
        kind: kind, lamps: lamps,
        tiles: list.slice(0, 12), stock: tiles === 'stock',
        showGear: dash ? dash.show_gear !== false : true,
        speedSource: (dash && dash.speed_source) || 'gps',
        speedUnit: (dash && dash.speed_unit) === 'kmh' || (dash && dash.speed_unit) === 'km/h' ? 'kmh' : 'mph',
        shiftStart: num(dash && dash.shift_start) || 5500,
        shiftRpm: num(dash && dash.shift_rpm) || 7000,
        revScale: num(dash && dash.rev_scale) || 8000,
        alarms: carAlarms(dash),
        rev: (dash && dash.rev ? String(dash.rev) : 'stock') + '|' + (tiles === 'stock' ? kind : '')
    };
}

function buildDash(car) {
    var L = car.layout, root = el('div', 'dash'), inn = el('div', 'dash-in');
    var nt = L.tiles.length;
    inn.classList.add(nt <= 4 ? 't4' : nt > 8 ? 't12' : 't8');
    root.appendChild(inn);

    var rev = el('div', 'rev'); car.ui = {rev: rev, segs: []};
    for (var i = 0; i < 32; i++) {
        var s = el('i');
        if ((i / 32) * L.revScale >= L.shiftStart) s.className = 'hi';
        rev.appendChild(s); car.ui.segs.push(s);
    }
    inn.appendChild(rev);

    var showSpeed = L.speedSource !== 'none';
    var hero = el('div', 'hero' + ((L.showGear && showSpeed) ? '' : ' one'));
    var b1 = el('div', 'blk'), cap = el('div', 'cap');
    cap.appendChild(document.createTextNode('Engine rpm'));
    car.ui.badge = el('span', 'badge'); car.ui.badge.style.display = 'none';
    cap.appendChild(car.ui.badge);
    b1.appendChild(cap);
    car.ui.rpm = digits('rpm'); b1.appendChild(car.ui.rpm);
    hero.appendChild(b1);
    hero.appendChild(el('div', 'sp'));
    if (showSpeed) {
        var b2 = el('div', 'blk right');
        b2.appendChild(el('div', 'cap', 'Speed ' + (L.speedUnit === 'kmh' ? 'km/h' : 'mph')));
        car.ui.speed = digits(); b2.appendChild(car.ui.speed); hero.appendChild(b2);
    }
    if (L.showGear) {
        var b3 = el('div', 'blk right');
        b3.appendChild(el('div', 'cap', 'Gear'));
        car.ui.gear = digits(); b3.appendChild(car.ui.gear); hero.appendChild(b3);
    }
    inn.appendChild(hero);

    car.ui.tiles = [];
    var rows = [el('div', 'tiles')];
    if (nt > 4) rows.push(el('div', 'tiles'));
    if (nt > 8) rows.push(el('div', 'tiles'));
    L.tiles.forEach(function (t, i) {
        var key = FIELDS[t.f] ? t.f : (ALIASES[t.f] || t.f);
        var fd = field(t.f);
        var tile = el('div', 'tile'), top = el('div', 'top'), lab = el('span', 'lab', fd.label), note = el('span', 'note');
        top.appendChild(lab); top.appendChild(note); tile.appendChild(top);
        var val = el('div', 'val'), dg = digits();
        val.appendChild(dg); val.appendChild(el('span', 'unit', fd.unit)); tile.appendChild(val);
        if (fd.unknown) tile.title = 'Gauge "' + t.f + '" is not known to this page yet';
        rows[Math.min(rows.length - 1, Math.floor(i / 4))].appendChild(tile);
        car.ui.tiles.push({key: key, def: fd, tile: tile, note: note, dg: dg, lab: lab, conf: t});
    });
    rows.forEach(function (r) { inn.appendChild(r); });

    // status lights row (none in the stock layout: then it takes no space)
    car.ui.lamps = [];
    if (L.lamps.length) {
        var lr = el('div', 'lamps');
        // more than six lights: two rows, so the labels stay readable
        lr.style.gridTemplateColumns = 'repeat(' + Math.min(6, L.lamps.length) + ', minmax(0, 1fr))';
        if (L.lamps.length > 6) inn.classList.add('lamps2');
        L.lamps.forEach(function (l) {
            var def = lampDef(l.f), label = (l.label ? String(l.label) : def.label).slice(0, 16);
            var box = el('span', 'lamp nodata', label);
            if (def.unknown) box.title = 'Status light "' + l.f + '" is not known to this page yet';
            lr.appendChild(box);
            car.ui.lamps.push({def: def, box: box, label: label, custom: !!l.label});
        });
        inn.appendChild(lr);
        rows.push(lr);
    }
    // rev strip, hero (takes the space left), the tile rows and lights, status line
    inn.style.gridTemplateRows = 'calc(var(--u) * 5) 1fr ' + rows.map(function () { return 'auto'; }).join(' ') +
                                 ' minmax(calc(var(--u) * 5), auto)';

    var st = el('div', 'status');
    car.ui.lights = {};
    ['ECU', 'Signal', 'GPS', 'Online'].forEach(function (n) {
        var l = el('span', 'light'); l.appendChild(el('i')); l.appendChild(document.createTextNode(n));
        st.appendChild(l); car.ui.lights[n] = l;
    });
    st.appendChild(el('span', 'sp'));
    car.ui.sim = el('span', 'sim', 'SIMULATED'); car.ui.sim.style.display = 'none'; st.appendChild(car.ui.sim);
    car.ui.kind = el('span', 'kind'); st.appendChild(car.ui.kind);
    inn.appendChild(st);
    return root;
}

function renderDash(car) {
    var L = car.layout, u = car.ui, msg = car.msg;
    var age = msg ? (Date.now() - msg.t) / 1000 : Infinity;
    var stale = age > STALE_S;
    var r = readMessage(msg && msg.p, car.dash, stale);
    var p = r.p;

    // rpm, rev strip, shift light
    var rpm = r.s ? r.s.rpm : r.obd ? num(p.rpm) : null;
    setDigits(u.rpm, rpm, 4, 0, 'dash');
    var lit = rpm === null ? 0 : Math.max(0, Math.min(32, Math.round(rpm / L.revScale * 32)));
    var shift = rpm !== null && rpm >= L.shiftRpm;
    u.segs.forEach(function (s, i) { s.classList.toggle('on', i < lit); });
    u.rev.classList.toggle('shift', shift);
    u.rev.classList.toggle('blink', shift);

    // rpm flags and badges (Speeduino status bytes)
    var flag = false, badge = null;
    if (r.s) {
        flag = !!(r.s.hard_limit || r.s.soft_limit || r.s.launch_hard || r.s.launch_soft || (rpm > 0 && r.s.sync === false));
        if (r.s.clutch_fault) badge = ['fault', 'CLUTCH FAULT'];
        else if (r.s.launch_hard || r.s.launch_soft) badge = ['limit', 'LAUNCH LIMIT'];
        else if (r.s.armed) badge = ['armed', 'LAUNCH ARMED'];
    }
    u.rpm.classList.toggle('flag', flag);
    if (badge) { u.badge.className = 'badge ' + badge[0]; u.badge.textContent = badge[1]; u.badge.style.display = ''; }
    else u.badge.style.display = 'none';

    // speed and gear
    if (u.speed) {
        var spd = null;
        if (!stale && msg) {
            if (L.speedSource === 'gps') {
                spd = num(p.speed);
                if (spd !== null && L.speedUnit === 'kmh') spd *= 1.609344;
            } else if (r.obd && num(p.kmh) !== null) {
                spd = num(p.kmh); if (L.speedUnit === 'mph') spd /= 1.609344;
            } else if (r.s && r.s.vss !== undefined) {
                spd = r.s.vss;                       // already in the car's VSS units
            } else {
                spd = num(p.speed); if (spd !== null && L.speedUnit === 'kmh') spd *= 1.609344;
            }
        }
        setDigits(u.speed, spd === null ? null : Math.round(spd), 3, 0, 'dash');
    }
    if (u.gear) {
        var g = r.s && r.s.gear !== undefined ? r.s.gear : null;
        var gt = segText(null, 1, 0, 'dash');
        u.gear.firstChild.textContent = gt.ghost;
        u.gear.lastChild.textContent = g === null ? '-' : g === 0 ? 'n' : String(Math.min(9, g));
    }

    // tiles
    u.tiles.forEach(function (t) {
        var fd = t.def;
        var key = t.key;
        if (t.lab.textContent !== fd.label) t.lab.textContent = fd.label;
        var v = (stale || !msg) ? null : fd.get(r);
        setDigits(t.dg, v, fd.d, fd.f, 'blank');
        var unitEl = t.dg.nextSibling; if (unitEl.textContent !== fd.unit) unitEl.textContent = fd.unit;
        t.note.textContent = (v !== null && fd.note) ? fd.note(r) : '';
        var lvl = tileLevel(key, fd, v, r, t.conf, L.alarms);
        t.tile.classList.toggle('warn', lvl === 'warn');
        t.tile.classList.toggle('alarm', lvl === 'alarm');
    });

    // Speeduino status lights
    u.lamps.forEach(function (l) {
        var st = r.s ? l.def.get(r.s) : null;
        var cls = 'lamp' + (st === null ? ' nodata' : st.on ? ' ' + (st.cls || 'on') : '');
        var text = (st && st.text && !l.custom) ? st.text : l.label;
        if (l.box.className !== cls) l.box.className = cls;
        if (l.box.textContent !== text) l.box.textContent = text;
    });

    // status lights: what they mean for a viewer (design doc, "Building the web view")
    var lat = num(p.lat), sats = num(p.sats);
    var gpsOk = !!msg && age <= STALE_S && lat !== null && !(sats !== null && sats < 4);
    setLight(u.lights.ECU, r.engine);
    setLight(u.lights.Signal, !!msg && age <= 2.5);
    setLight(u.lights.GPS, gpsOk);
    setLight(u.lights.Online, !!msg && age <= 10);
    u.sim.style.display = (msg && String(p.test) === '1') ? '' : 'none';
    u.kind.textContent = r.s ? 'Speeduino' + (r.s.bytes < 100 ? ' (40 bytes)' : '') : r.obd ? 'OBD-II' : (msg && !stale ? 'GPS only' : '');
}
function setLight(l, ok) { l.classList.toggle('down', !ok); }

/* ------------------------------------------------------------------ */
/*  Other parameters under the dash                                    */
/* ------------------------------------------------------------------ */
function buildExtra(car) {
    var x = el('div', 'extra');
    var mw = el('div', 'cmapw'), mbar = el('div', 'bar');
    mbar.appendChild(el('h3', '', 'Position'));
    car.mapNote = el('span'); mbar.appendChild(car.mapNote);
    mw.appendChild(mbar);
    car.mapEl = el('div', 'cmap');
    car.mapEl.appendChild(el('div', 'ph', mapsReady ? '' : 'Loading map...'));
    mw.appendChild(car.mapEl);
    x.appendChild(mw);
    car.gmap = null;
    var gm = el('div', 'gm');
    gm.appendChild(el('h3', '', 'g-meter'));
    var ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '-1.6 -1.6 3.2 3.2'); svg.setAttribute('width', '96'); svg.setAttribute('height', '96');
    [1.5, 1, .5].forEach(function (rr) {
        var c = document.createElementNS(ns, 'circle'); c.setAttribute('r', rr); c.setAttribute('fill', 'none');
        c.setAttribute('stroke', 'var(--rule)'); c.setAttribute('stroke-width', '.04'); svg.appendChild(c);
    });
    var cross = document.createElementNS(ns, 'path'); cross.setAttribute('d', 'M-1.5 0H1.5M0 -1.5V1.5');
    cross.setAttribute('stroke', 'var(--rule)'); cross.setAttribute('stroke-width', '.04'); svg.appendChild(cross);
    var dot = document.createElementNS(ns, 'circle'); dot.setAttribute('r', '.17'); dot.setAttribute('fill', 'var(--ink)');
    svg.appendChild(dot);
    gm.appendChild(svg);
    var gt = el('div', 'gtxt', '--'); gm.appendChild(gt);
    x.appendChild(gm);

    var kvw = el('div'); kvw.appendChild(el('h3', '', 'Position and signal'));
    var kv = el('div', 'kv'), cells = {};
    [['sats', 'Satellites'], ['hdop', 'HDOP'], ['alt', 'Altitude'], ['course', 'Heading'], ['pts', 'GPS rate'], ['age', 'Last message']].forEach(function (k) {
        var c = el('div'); c.appendChild(el('span', '', k[1])); var b = el('b', '', '--'); c.appendChild(b); kv.appendChild(c); cells[k[0]] = b;
    });
    kvw.appendChild(kv); x.appendChild(kvw);

    var tr = el('div', 'trends'), trends = {};
    [['clt', 'Coolant', '°C'], ['batt', 'Battery', 'V'], ['speed', 'Speed', 'mph']].forEach(function (k) {
        var w = el('div', 'trend'), h = el('h3', '', k[1]);
        var line = el('div'); var now = el('span', 'now', '--'); var rng = el('span', 'rng');
        line.appendChild(now); line.appendChild(document.createTextNode(' ')); line.appendChild(rng);
        var s2 = document.createElementNS(ns, 'svg'); s2.setAttribute('viewBox', '0 0 300 46'); s2.setAttribute('preserveAspectRatio', 'none');
        var pl = document.createElementNS(ns, 'polyline'); pl.setAttribute('fill', 'none'); pl.setAttribute('stroke', 'var(--ink)');
        pl.setAttribute('stroke-width', '2'); pl.setAttribute('vector-effect', 'non-scaling-stroke');
        s2.appendChild(pl);
        w.appendChild(h); w.appendChild(s2); w.appendChild(line); tr.appendChild(w);
        trends[k[0]] = {line: pl, now: now, rng: rng, unit: k[2]};
    });
    x.appendChild(tr);

    var ev = el('div', 'evs'); ev.appendChild(el('h3', '', 'Recent events'));
    var ol = el('ol'); ev.appendChild(ol); x.appendChild(ev);

    car.ex = {dot: dot, gt: gt, cells: cells, trends: trends, evs: ol};
    return x;
}

function renderExtra(car) {
    var ex = car.ex, msg = car.msg, p = msg ? msg.p : {};
    var age = msg ? (Date.now() - msg.t) / 1000 : Infinity;
    var lon = num(p.g_lon), lat = num(p.g_lat);
    if (msg && age <= STALE_S && (lon !== null || lat !== null)) {
        lon = lon || 0; lat = lat || 0;
        ex.dot.setAttribute('cx', Math.max(-1.45, Math.min(1.45, -lat)).toFixed(3));
        ex.dot.setAttribute('cy', Math.max(-1.45, Math.min(1.45, lon)).toFixed(3));
        ex.dot.style.display = '';
        ex.gt.textContent = Math.abs(lon).toFixed(2) + ' g ' + (lon < -0.05 ? 'braking' : lon > 0.05 ? 'accel' : '') +
                            ' · ' + Math.abs(lat).toFixed(2) + ' g ' + (lat > 0.05 ? 'left' : lat < -0.05 ? 'right' : '');
    } else {
        ex.dot.style.display = 'none';
        ex.gt.textContent = msg && age <= STALE_S ? 'not sent by this car' : '--';
    }
    var c = ex.cells, f = function (v, d, u) { return v === null ? '--' : v.toFixed(d) + (u || ''); };
    c.sats.textContent = f(num(p.sats), 0);
    var hd = num(p.hdop); c.hdop.textContent = hd === null ? '--' : hd.toFixed(1) + (hd > 5 ? ' poor' : hd > 2 ? ' fair' : ' good');
    c.alt.textContent = f(num(p.alt), 0, ' m');
    c.course.textContent = f(num(p.course), 0, '°');
    var npts = typeof p.pts === 'string' && p.pts ? p.pts.split(';').length + 1 : (msg ? 1 : null);
    c.pts.textContent = npts === null ? '--' : npts + ' fix' + (npts > 1 ? 'es' : '') + '/msg';
    c.age.textContent = msg ? ago(age) : 'never';

    Object.keys(ex.trends).forEach(function (k) {
        var t = ex.trends[k], pts = car.hist.filter(function (h) { return h[k] !== null; });
        if (pts.length < 2) { t.line.setAttribute('points', ''); t.now.textContent = '--'; t.rng.textContent = ''; return; }
        var mins = Math.max(1, Math.round(Math.min(TREND_MS, Date.now() - pts[0].t) / 60000));
        var now = Date.now(), lo = Infinity, hi = -Infinity;
        // the line covers the history there is, from 1 to 10 minutes, so a new car's line is not a dot
        var spanMs = Math.max(60000, Math.min(TREND_MS, now - pts[0].t));
        pts.forEach(function (h) { lo = Math.min(lo, h[k]); hi = Math.max(hi, h[k]); });
        var span = Math.max(hi - lo, k === 'batt' ? 0.5 : 2), base = lo - (span - (hi - lo)) / 2;
        t.line.setAttribute('points', pts.map(function (h) {
            return Math.max(0, 300 - (now - h.t) / spanMs * 300).toFixed(1) + ',' + (43 - (h[k] - base) / span * 40).toFixed(1);
        }).join(' '));
        var d = k === 'batt' ? 1 : 0, last = pts[pts.length - 1][k];
        t.now.textContent = last.toFixed(d) + ' ' + t.unit;
        t.rng.textContent = 'min ' + lo.toFixed(d) + ', max ' + hi.toFixed(d) + ' (last ' + mins + ' min)';
    });
}

/* ------------------------------------------------------------------ */
/*  Events and alerts                                                  */
/* ------------------------------------------------------------------ */
var EVENT_STYLE = {
    brake: ['Braking', '#e53935'], corner: ['Cornering', '#d4900c'], jump: ['Jump', '#3b82f6'], impact: ['Impact', '#a855f7'],
    spin: ['Spin', '#0f9488'], stop: ['Sudden stop', '#6b7280'], possible_off: ['Possible off', '#111111'],
    resumed: ['Moving again', '#15803d'], crew_ok: ['Crew OK', '#15803d'], session_end: ['Run ended', '#6b7280'],
    stage_start: ['Stage start', '#2563eb'], stage_finish: ['Stage finish', '#111111']
};
// Crew messages (RallyDash 1.11.0): code -> short name, how loud, colour, what it means
var CREW = {
    at_start:   ['At start',   '',      '#2563eb', 'At the stage start'],
    clear:      ['Stage clear', '',     '#15803d', 'Stage clear: through the finish'],
    stopped_ok: ['Stopped OK', 'amber', '#d4900c', 'Stopped on the stage: OK, no help needed'],
    mechanical: ['Mechanical', 'amber', '#d4900c', 'Stopped: mechanical problem, crew OK'],
    retired:    ['Retired',    '',      '#6b7280', 'Retired: crew OK'],
    blocking:   ['Blocking',   'red',   '#d0281e', 'Stopped and blocking the stage: warn following cars'],
    need_help:  ['Need help',  'red',   '#d0281e', 'Need help: not medical'],
    sos:        ['SOS',        'sos',   '#d0281e', 'SOS: medical help needed'],
    text:       ['Message',    'msg',   '#2563eb', 'Message from the crew']
};
function crew(e) { return CREW[e.code] || ['Message', 'msg', '#2563eb', 'Message from the crew' + (e.code ? ' (' + e.code + ')' : '')]; }
var SETTLES_OFF = ['stopped_ok', 'mechanical', 'retired', 'clear'];   // these settle a possible_off (the car also sends crew_ok)

var events = {}, resolved = {}, sessionEnds = {}, okNotes = [], eventsFirst = true, retiredAt = {};
function evKey(e) { return e.vehicle_id + '|' + e.type + '|' + e.ms + (e.code ? '|' + e.code : ''); }
function offKey(v, ms) { return String(v) + '|' + String(Number(ms)); }
function isTestEv(e) { return e.test === true || String(e.test) === '1'; }
function showTest() { return typeof show_test_data !== 'undefined' && !!show_test_data; }
function alertAfter() { return (typeof alert_after !== 'undefined' && Array.isArray(alert_after)) ? alert_after : ['impact', 'spin']; }
// a crew message of one of these codes from this car at or after ms
function crewSince(vid, ms, codes) {
    return Object.keys(events).some(function (k) {
        var x = events[k];
        return x.type === 'crew_msg' && x.vehicle_id === vid && codes.indexOf(x.code) >= 0 && num(x.ms) >= ms;
    });
}
// How loudly an event is raised: 'sos' | 'red' | 'amber' | 'msg' | '' (log only)
function level(e) {
    if (e.type === 'possible_off') {
        if (alertAfter().indexOf(String(e.after || '')) < 0) return '';
        if (resolved[offKey(e.vehicle_id, e.ms)] || crewSince(e.vehicle_id, num(e.ms), SETTLES_OFF)) return '';
        return 'red';
    }
    if (e.type !== 'crew_msg') return '';
    var lv = crew(e)[1];
    if (lv === 'sos') return 'sos';                                               // never cleared automatically
    if (lv === 'red') return crewSince(e.vehicle_id, num(e.ms) + 1, ['clear']) ? '' : 'red';
    if (lv === 'amber') return crewSince(e.vehicle_id, num(e.ms) + 1, ['clear', 'at_start']) ? '' : 'amber';
    return lv;
}
function raises(e) { return level(e) === 'red' || level(e) === 'sos'; }
function fmtStage(s) {
    s = num(s); if (s === null) return '?';
    var neg = s < 0; s = Math.abs(s);
    var m = Math.floor(s / 60), r = s - m * 60;
    return (neg ? '-' : '') + m + ':' + (r < 10 ? '0' : '') + r.toFixed(1);
}
function evText(e) {
    var n = function (k, d) { var v = num(e[k]); return v === null ? '?' : (d === undefined ? v : v.toFixed(d)); };
    switch (e.type) {
        case 'brake': return 'Peak ' + (num(e.g) === null ? '?' : Math.abs(num(e.g)).toFixed(2)) + ' g for ' + n('dur', 1) + ' s, ' + n('v_in', 0) + ' → ' + n('v_out', 0) + ' mph';
        case 'corner': return (num(e.g) === null ? '?' : Math.abs(num(e.g)).toFixed(2)) + ' g ' + (e.dir || '') + ' for ' + n('dur', 1) + ' s at ' + n('v', 0) + ' mph';
        case 'jump': return 'Airborne ' + n('air_s', 2) + ' s, landing ' + n('g', 1) + ' g';
        case 'impact': return n('g', 1) + ' g at ' + n('v', 0) + ' mph';
        case 'spin': return n('dps', 0) + ' °/s ' + (e.dir || '') + ' for ' + n('dur', 1) + ' s';
        case 'stop': return 'From ' + n('v_in', 0) + ' mph to a standstill';
        case 'possible_off':
            var x = [];
            if (e.engine === 'running' || e.engine === 'stopped') x.push('engine ' + e.engine);
            if (num(e.peak_g) !== null) x.push('peak ' + n('peak_g', 1) + ' g');
            return 'No movement for ' + n('still_s', 0) + ' s after ' + (EVENT_STYLE[e.after] ? EVENT_STYLE[e.after][0].toLowerCase() : (e.after || 'an event')) +
                   (num(e.after_ms) !== null ? ' at ' + hhmmss(num(e.after_ms)) : '') + (x.length ? '; ' + x.join(', ') : '');
        case 'resumed': return 'Moving again after the possible off at ' + hhmmss(num(e.ref_ms) || 0);
        case 'crew_ok': return 'The crew pressed WE\'RE OK';
        case 'session_end': return {crew: 'The crew ended the run', app_closed: 'The app was closed', parked: 'Ended after 5 minutes parked'}[e.reason] || 'Run ended';
        case 'stage_start':
            return (e.stage || 'Stage') + ' started' + ({minute: ' (timed from the whole minute)', move: ' (as the car moved off)',
                                                         time: ' (at the armed time)', button: ' (Start pressed)'}[e.how] || '');
        case 'stage_finish':
            var t = num(e.time_s), bg = num(e.bogey_s);
            return (e.stage || 'Stage') + ' in ' + fmtStage(t) +
                   (bg !== null && t !== null ? ' (bogey ' + fmtStage(bg) + ', ' + (t - bg > 0 ? '+' : '') + fmtStage(t - bg) + ')' : '') +
                   (String(e.auto) === '1' ? ', stopped itself at the stage length' : ', Finish pressed') +
                   (num(e.dist_m) !== null ? ', ' + (num(e.dist_m) / 1000).toFixed(2) + ' km' : '') + ' (provisional)';
        case 'crew_msg':
            var c = crew(e);
            return c[3] + (e.text && e.code === 'text' ? ': “' + e.text + '”' : e.text && e.text !== c[3] ? ' (' + e.text + ')' : '') +
                   (e.stage ? ', ' + e.stage : '');
        default: return '';
    }
}
function takeEvents(list) {
    var before = {};
    Object.keys(events).forEach(function (k) { before[k] = level(events[k]); });
    var fresh = [];
    (list || []).forEach(function (e) {
        if (!e || !e.type || (isTestEv(e) && !showTest())) return;
        e.vehicle_id = String(e.vehicle_id);
        var k = evKey(e);
        if (events[k]) return;
        events[k] = e; fresh.push(e);
        if ((e.type === 'resumed' || e.type === 'crew_ok') && e.ref_ms !== undefined) resolved[offKey(e.vehicle_id, e.ref_ms)] = e;
        if (e.type === 'session_end' && (!sessionEnds[e.vehicle_id] || num(e.ms) > num(sessionEnds[e.vehicle_id].ms))) sessionEnds[e.vehicle_id] = e;
    });
    var cutoff = Date.now() - 2 * 3600 * 1000;
    Object.keys(events).forEach(function (k) { if ((num(events[k].ms) || 0) < cutoff) delete events[k]; });
    // retired: the newest "retired" for each car, unless it started a stage or reported at a start afterwards
    retiredAt = {};
    sortedEvents().slice().reverse().forEach(function (e) {
        if (e.type === 'crew_msg' && e.code === 'retired') retiredAt[e.vehicle_id] = num(e.ms);
        else if (e.type === 'stage_start' || (e.type === 'crew_msg' && e.code === 'at_start')) delete retiredAt[e.vehicle_id];
    });
    // a red or amber alert people could see, now settled: say why for a minute
    var gone = dismissed();
    Object.keys(before).forEach(function (k) {
        var was = before[k];
        if (!events[k] || gone.indexOf(k) >= 0 || !(was === 'red' || was === 'amber') || level(events[k])) return;
        var e = events[k], why = latestFrom(e.vehicle_id, num(e.ms));
        okNotes.push({vid: e.vehicle_id, until: Date.now() + 60000, text: '✓ ' + carName(e.vehicle_id) + ': ' + (why ? evText(why) : 'settled') +
                     (why ? ' at ' + hhmmss(num(why.ms)) : '')});
    });
    renderAlerts(fresh);
    renderLog();
    renderStages();
    Object.keys(cars).forEach(function (id) { renderCarEvents(cars[id]); renderMapEvents(cars[id]); });
}
// the newest crew_ok / resumed / settling crew message from a car after ms
function latestFrom(vid, ms) {
    return sortedEvents(function (x) {
        return x.vehicle_id === vid && num(x.ms) >= ms && (x.type === 'crew_ok' || x.type === 'resumed' ||
               (x.type === 'crew_msg' && SETTLES_OFF.indexOf(x.code) >= 0));
    })[0];
}
function dismissed() { return store('ui.dismissed') || []; }
function dismiss(k) { var d = dismissed(); if (d.indexOf(k) < 0) d.push(k); store('ui.dismissed', d.slice(-500)); renderAlerts([]); }
var LEVEL_ORDER = {sos: 0, red: 1, amber: 2, msg: 3};
// Alerts and messages go in the window of the car they came from. Only a car that isn't shown (unticked above)
// has its alerts in the band across the top, so nothing is ever hidden. The car's frame and its chip in the
// header take the colour of its most serious alert, and a new SOS or red alert brings that car into view.
function alertCard(k, e, lv, inCar) {
    var a = el('div', 'alert ' + lv), txt = el('div', 'txt');
    var when = hhmmss(num(e.ms)) + ' (' + ago((Date.now() - num(e.ms)) / 1000) + ')';
    var tail = (inCar ? ' at ' : ': ' + carName(e.vehicle_id) + ' at ') + when;
    var head;
    if (e.type === 'possible_off') head = '\u26A0 POSSIBLE OFF' + tail;
    else if (lv === 'sos') head = '\u2716 SOS \u2014 MEDICAL HELP NEEDED' + tail;
    else if (lv === 'red') head = '\u26A0 ' + crew(e)[0].toUpperCase() + tail;
    else if (lv === 'amber') head = crew(e)[0] + tail;
    else head = (inCar ? 'Message' : 'Message from ' + carName(e.vehicle_id)) + ' at ' + when;
    txt.appendChild(el('div', '', head));
    txt.appendChild(el('div', 'sub', evText(e)));
    if (e.type === 'possible_off') {
        var se = sessionEnds[e.vehicle_id], car = cars[e.vehicle_id], since;
        if (se && num(se.ms) > num(e.ms)) since = evText(se) + ' at ' + hhmmss(num(se.ms)) + ' (no more data expected).';
        else if (car && car.msg && car.msg.t > num(e.ms) + 5000) since = 'Data has arrived since: last ' + ago((Date.now() - car.msg.t) / 1000) + '.';
        else since = 'No data from the car since (the app may simply have been switched off).';
        txt.appendChild(el('div', 'sub', since));
    }
    if (lv === 'sos') txt.appendChild(el('div', 'sub', 'Stays until acknowledged here. Follow the event\'s own safety procedure (OK/SOS boards, radio).'));
    a.appendChild(txt);
    var btns = el('div', 'btns');
    var la = num(e.lat), lo = num(e.long);
    var show = el('a', '', 'Map'); show.href = mapLink(e.vehicle_id); show.target = '_blank'; show.rel = 'noopener';
    if (la !== null && lo !== null) show.title = la.toFixed(5) + ', ' + lo.toFixed(5);
    btns.appendChild(show);
    var b = el('button', '', lv === 'sos' ? 'Acknowledge' : 'Dismiss'); b.type = 'button';
    b.addEventListener('click', function () {
        if (lv === 'sos' && !window.confirm('Acknowledge the SOS from ' + carName(e.vehicle_id) + '?\n\nOnly do this once it is being dealt with. It will no longer show on this screen.')) return;
        dismiss(k);
    });
    btns.appendChild(b);
    a.appendChild(btns);
    return a;
}
function inView(id) { var c = cars[id]; return !!(c && c.el && c.el.isConnected && c.hAlerts); }
function renderAlerts(fresh) {
    var top = document.getElementById('alerts'), gone = dismissed(), keys = [];
    Object.keys(events).forEach(function (k) { if (level(events[k]) && gone.indexOf(k) < 0) keys.push(k); });
    keys.sort(function (a, b) {
        return (LEVEL_ORDER[level(events[a])] - LEVEL_ORDER[level(events[b])]) || (num(events[b].ms) - num(events[a].ms));
    });
    top.textContent = '';
    var worst = {};
    var keep = {};
    Object.keys(cars).forEach(function (id) { var h = cars[id].hAlerts; if (h) { keep[id] = h.scrollTop; h.textContent = ''; } });
    keys.forEach(function (k) {
        var e = events[k], lv = level(e), id = e.vehicle_id, here = inView(id);
        (here ? cars[id].hAlerts : top).appendChild(alertCard(k, e, lv, here));
        if (!worst[id] || LEVEL_ORDER[lv] < LEVEL_ORDER[worst[id]]) worst[id] = lv;
    });
    okNotes = okNotes.filter(function (n) { return n.until > Date.now(); });
    okNotes.forEach(function (n) {
        var here = n.vid && inView(n.vid);
        (here ? cars[n.vid].hAlerts : top).appendChild(el('div', 'alert ok', n.text));
    });
    Object.keys(keep).forEach(function (id) { cars[id].hAlerts.scrollTop = keep[id]; });   // a redraw never moves a box someone scrolled
    // frame and chip colours
    Object.keys(cars).forEach(function (id) {
        var c = cars[id], w = worst[id] || '';
        ['sos', 'red', 'amber', 'msg'].forEach(function (l) {
            if (c.el) c.el.classList.toggle('al-' + l, w === l);
            if (c.chip) c.chip.classList.toggle('al-' + l, w === l);
        });
    });
    // nothing scrolls by itself: a car scrolled out of view shows through its chip's colour in the header
    var newOnes = (fresh || []).filter(function (e) { return gone.indexOf(evKey(e)) < 0 && level(e); });
    var loud = newOnes.map(level);
    if (loud.indexOf('sos') >= 0) sound('sos');
    else if (loud.indexOf('red') >= 0) sound('red');
    else if (loud.indexOf('amber') >= 0 || loud.indexOf('msg') >= 0) sound('note');
}
function scrollToCar(id) {
    var c = cars[id], grid = document.getElementById('cc-grid');
    if (!c || !c.el || !grid) return;
    if (grid.scrollHeight > grid.clientHeight + 4) {                 // the kiosk layout: scroll the car area only
        grid.scrollTo({top: c.el.offsetTop - grid.offsetTop - 12, behavior: 'smooth'});
    } else if (grid.scrollHeight <= grid.clientHeight + 4 && getComputedStyle(document.body).overflowY !== 'hidden') {
        c.el.scrollIntoView({behavior: 'smooth', block: 'start'});   // phones: an ordinary page
    }
}

// Sound for new alerts (off until switched on: browsers only allow sound after a click)
var audio = null;
function soundOn() { return store('cc.sound') === true; }
function sound(kind) {
    if (navigator.vibrate) { try { navigator.vibrate(kind === 'sos' ? [600, 200, 600, 200, 600] : [400, 150, 400]); } catch (err) { /* not allowed */ } }
    if (!soundOn() || !audio) return;
    var pattern = kind === 'sos' ? [[880, 0, .25], [880, .35, .25], [880, .7, .25], [660, 1.2, .6]] :
                  kind === 'red' ? [[740, 0, .3], [740, .45, .3]] : [[520, 0, .15]];
    var t0 = audio.currentTime + .05;
    pattern.forEach(function (p) {
        var o = audio.createOscillator(), g = audio.createGain();
        o.frequency.value = p[0]; o.type = 'square';
        g.gain.setValueAtTime(0.0001, t0 + p[1]);
        g.gain.exponentialRampToValueAtTime(0.25, t0 + p[1] + .02);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + p[1] + p[2]);
        o.connect(g); g.connect(audio.destination);
        o.start(t0 + p[1]); o.stop(t0 + p[1] + p[2] + .05);
    });
}
function setSound(on) {
    store('cc.sound', !!on);
    var b = document.getElementById('cc-sound');
    if (b) { b.textContent = on ? 'Sound on' : 'Sound off'; b.classList.toggle('on', !!on); }
    if (on && !audio) { try { audio = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { audio = null; } }
    if (on && audio && audio.state === 'suspended') audio.resume();
}

// One finish per car per stage: the newest. A car can send a second finish for the same stage (Finish pressed again,
// or pressed after the trip meter stopped itself at the stage length); the newer one is its time, the older is dropped.
function stageFinishes() {
    var seen = {};
    return sortedEvents(function (e) { return e.type === 'stage_finish'; }).filter(function (e) {
        var k = e.vehicle_id + '|' + String(e.stage || '');
        if (seen[k]) return false;
        seen[k] = true;
        return true;
    });
}
// Provisional stage times from stage_finish events
function renderStages() {
    var tb = document.querySelector('#cc-stages tbody');
    if (!tb) return;
    tb.textContent = '';
    var list = stageFinishes();
    document.getElementById('cc-stages').style.display = list.length ? '' : 'none';
    list.forEach(function (e) {
        var t = num(e.time_s), bg = num(e.bogey_s), tr = el('tr');
        tr.appendChild(el('td', 't', hhmmss(num(e.ms))));
        tr.appendChild(el('td', '', e.stage || ''));
        tr.appendChild(el('td', '', carName(e.vehicle_id)));
        tr.appendChild(el('td', 'num', fmtStage(t)));
        tr.appendChild(el('td', 'num', bg === null ? '' : fmtStage(bg)));
        var d = el('td', 'num', bg === null || t === null ? '' : (t - bg > 0 ? '+' : '') + fmtStage(t - bg));
        if (bg !== null && t !== null) d.className += t > bg ? ' over' : ' under';
        tr.appendChild(d);
        tr.appendChild(el('td', '', String(e.auto) === '1' ? 'at stage length' : 'Finish pressed'));
        tr.appendChild(el('td', 'num', num(e.dist_m) === null ? '' : (num(e.dist_m) / 1000).toFixed(2) + ' km'));
        tb.appendChild(tr);
    });
}
function evBadge(type, e) {
    var st = (type === 'crew_msg' && e) ? [crew(e)[0], crew(e)[2]] : (EVENT_STYLE[type] || [type, '#555']);
    var s = el('span', 'etype', st[0]);
    s.style.background = st[1];
    return s;
}
// Routine driving events (braking, cornering, jumps, stops) come every few seconds on a stage, so they stay out of
// the lists. They are drawn on each car's small map instead, for the same 10 minutes as its line; the header
// button "Driving on map" switches that overlay (setting control_driving_events gives the default, normally on).
var DRIVING = ['brake', 'corner', 'jump', 'stop'];
function isDriving(e) { return DRIVING.indexOf(e.type) >= 0; }
function drivingOn() {
    var v = store('cc.driving');
    if (v === true || v === false) return v;
    return typeof control_driving_events === 'undefined' || !!control_driving_events;
}
function listed(e) { return !isDriving(e); }
function setDriving(on) {
    store('cc.driving', !!on);
    var b = document.getElementById('cc-driving');
    if (b) { b.textContent = on ? 'Driving on map' : 'Driving off map'; b.classList.toggle('on', !!on); }
    Object.keys(cars).forEach(function (id) { renderMapEvents(cars[id]); });
}
function sortedEvents(filter) {
    return Object.keys(events).map(function (k) { return events[k]; }).filter(listed).filter(filter || function () { return true; })
        .sort(function (a, b) { return num(b.ms) - num(a.ms); });
}
function renderCarEvents(car) {
    if (!car.ex) return;
    var ol = car.ex.evs, list = sortedEvents(function (e) { return e.vehicle_id === car.id; }).slice(0, 6);
    ol.textContent = '';
    if (!list.length) { ol.appendChild(el('li', 'none', 'None in the last 2 hours')); return; }
    list.forEach(function (e) {
        var li = el('li'); li.appendChild(el('time', '', hhmmss(num(e.ms)))); li.appendChild(evBadge(e.type, e));
        li.appendChild(el('span', '', evText(e))); ol.appendChild(li);
    });
}
function renderLog() {
    var tb = document.querySelector('#cc-log tbody'); tb.textContent = '';
    var list = sortedEvents().slice(0, 100);
    if (!list.length) { var tr0 = el('tr'), td0 = el('td', '', 'No events in the last 2 hours.'); td0.colSpan = 4; tr0.appendChild(td0); tb.appendChild(tr0); return; }
    list.forEach(function (e) {
        var tr = el('tr');
        tr.appendChild(el('td', 't', hhmmss(num(e.ms))));
        tr.appendChild(el('td', '', carName(e.vehicle_id)));
        var td = el('td'); td.appendChild(evBadge(e.type, e)); tr.appendChild(td);
        tr.appendChild(el('td', '', evText(e)));
        tb.appendChild(tr);
    });
}

/* ------------------------------------------------------------------ */
/*  Small map per car                                                  */
/* ------------------------------------------------------------------ */
// Each car's map shows where it is (arrow pointing the way it is going), its line for the last 10 minutes
// (every GPS fix, including those in pts) and its events. It follows the car unless someone pans it; it picks
// up following again 30 s after the last pan. The style (road, terrain, satellite) is chosen in the header.
var mapsReady = false;
var MAP_FOLLOW_PAUSE_MS = 30000;
function mapType() { var t = store('cc.maptype'); return t === 'terrain' || t === 'hybrid' ? t : 'roadmap'; }
function loadMaps() {
    if (typeof google === 'undefined' || !google.maps || !google.maps.importLibrary) return;
    google.maps.importLibrary('maps').then(function () {
        mapsReady = true;
        createBigMap();
        Object.keys(cars).forEach(function (id) { if (cars[id].mapEl) createCarMap(cars[id]); });
        draw();
    }).catch(function (e) { console.warn('Google Maps did not load:', e); });
}
function dist(a, b) {
    var R = 6371000, p1 = a.lat * Math.PI / 180, p2 = b.lat * Math.PI / 180, dp = p2 - p1, dl = (b.lng - a.lng) * Math.PI / 180;
    var x = Math.sin(dp / 2) * Math.sin(dp / 2) + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) * Math.sin(dl / 2);
    return 2 * R * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}
function bearing(a, b) {
    var p1 = a.lat * Math.PI / 180, p2 = b.lat * Math.PI / 180, dl = (b.lng - a.lng) * Math.PI / 180;
    return (Math.atan2(Math.sin(dl) * Math.cos(p2), Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl)) * 180 / Math.PI + 360) % 360;
}
function arrow(heading, live) {
    return {path: google.maps.SymbolPath.FORWARD_CLOSED_ARROW, scale: 6, rotation: heading || 0,
            fillColor: live ? '#3b9cff' : '#8a8f98', fillOpacity: 1, strokeColor: '#ffffff', strokeWeight: 2};
}
// Add a message's fixes (pts, then the message's own) to the car's track.
function addTrack(car, p, t) {
    var add = function (tt, la, lo) {
        if (!isFinite(la) || !isFinite(lo) || (la === 0 && lo === 0)) return;
        var last = car.track[car.track.length - 1];
        if (last && tt <= last.t) return;
        car.track.push({t: tt, lat: la, lng: lo});
    };
    if (typeof p.pts === 'string' && p.pts) {
        p.pts.split(';').forEach(function (e) {
            var f = e.split(',');
            if (f.length >= 3) add(t + parseFloat(f[0]), parseFloat(f[1]), parseFloat(f[2]));
        });
    }
    add(t, parseFloat(p.lat), parseFloat(p.long));
    var cut = Date.now() - TREND_MS;
    while (car.track.length > 2 && car.track[0].t < cut) car.track.shift();
}
function createCarMap(car) {
    if (!mapsReady || !car.mapEl || car.gmap) return;
    var last = car.track[car.track.length - 1];
    var lt = car.info && car.info.latest;
    var c = last ? {lat: last.lat, lng: last.lng} : (lt ? {lat: Number(lt.lat), lng: Number(lt.long)} : {lat: 52.6, lng: 1.2});
    car.mapEl.textContent = '';
    car.gmap = new google.maps.Map(car.mapEl, {
        center: c, zoom: 15, mapTypeId: mapType(), disableDefaultUI: true, zoomControl: true,
        gestureHandling: 'cooperative', clickableIcons: false, keyboardShortcuts: false
    });
    car.gtrail = new google.maps.Polyline({map: car.gmap, path: [], strokeColor: '#ff6a00', strokeOpacity: .9, strokeWeight: 4});
    car.gmarker = new google.maps.Marker({map: car.gmap, position: c, icon: arrow(0, false), zIndex: 10, title: car.name});
    car.gevents = {};
    car.followAfter = 0;
    car.gmap.addListener('dragstart', function () { car.followAfter = Date.now() + MAP_FOLLOW_PAUSE_MS; });
    renderMapEvents(car);
}
function renderMap(car) {
    if (!car.gmap) return;
    var tr = car.track, n = tr.length;
    var quiet = !car.msg || (Date.now() - car.msg.t) / 1000 > STALE_S;
    car.mapNote.textContent = !n ? 'no position in the last 15 minutes'
        : quiet ? 'last position ' + ago((Date.now() - tr[n - 1].t) / 1000)
        : 'line: last ' + Math.max(1, Math.round((tr[n - 1].t - tr[0].t) / 60000)) + ' min';
    if (!n) { car.gmarker.setVisible(false); car.gtrail.setPath([]); return; }
    var last = tr[n - 1], live = car.msg && (Date.now() - car.msg.t) / 1000 <= STALE_S;
    // heading: towards the newest fix from the last one at least 8 m behind it (held while stopped)
    for (var i = n - 2; i >= 0 && last.t - tr[i].t <= 15000; i--) {
        if (dist(tr[i], last) >= 8) { car.heading = bearing(tr[i], last); break; }
    }
    car.gmarker.setVisible(true);
    car.gmarker.setPosition(last);
    car.gmarker.setIcon(arrow(car.heading, live));
    if (car.trailN !== n || car.trailT !== last.t) {
        car.gtrail.setPath(tr.map(function (q) { return {lat: q.lat, lng: q.lng}; }));
        car.trailN = n; car.trailT = last.t;
    }
    if (Date.now() > car.followAfter) {
        var c = car.gmap.getCenter();
        if (!c || dist({lat: c.lat(), lng: c.lng()}, last) > 2) car.gmap.panTo(last);
    }
}
function renderMapEvents(car) {
    if (!car.gmap) return;
    var want = {};
    Object.keys(events).forEach(function (k) {
        var e = events[k], la = num(e.lat), lo = num(e.long);
        if (e.vehicle_id !== car.id || la === null || lo === null) return;
        if (isDriving(e) && (!drivingOn() || num(e.ms) < Date.now() - TREND_MS)) return;   // overlay: same 10 minutes as the line
        want[k] = true;
        if (car.gevents[k]) return;
        var st = e.type === 'crew_msg' ? [crew(e)[0], crew(e)[2]] : (EVENT_STYLE[e.type] || [e.type, '#555']);
        var big = e.type === 'possible_off' || e.type === 'impact' || (e.type === 'crew_msg' && (crew(e)[1] === 'sos' || crew(e)[1] === 'red'));
        car.gevents[k] = new google.maps.Marker({
            map: car.gmap, position: {lat: la, lng: lo}, zIndex: 5, title: st[0] + ' ' + hhmmss(num(e.ms)) + ': ' + evText(e),
            icon: {path: google.maps.SymbolPath.CIRCLE, scale: big ? 7 : isDriving(e) ? 3.5 : 5, fillColor: st[1], fillOpacity: isDriving(e) ? .85 : 1,
                   strokeColor: e.type === 'possible_off' ? '#ff3b30' : '#ffffff', strokeWeight: big ? 2.5 : 1.5}
        });
    });
    Object.keys(car.gevents).forEach(function (k) { if (!want[k]) { car.gevents[k].setMap(null); delete car.gevents[k]; } });
}

/* ------------------------------------------------------------------ */
/*  Cars and the page                                                  */
/* ------------------------------------------------------------------ */
var cars = {};          // id -> {id, name, info, msg {t, p}, dash, layout, hist[], el, ui, ex}
var order = [];
function carName(id) { var c = cars[id]; return (c && c.name) || String(id); }
function hiddenCars() { return store('cc.hidden') || []; }
function shown(id) {
    var h = hiddenCars();
    if (h.indexOf(id) >= 0) return false;
    var c = cars[id], lt = c && c.info && c.info.latest;
    var forced = store('cc.shown') || [];
    if (forced.indexOf(id) >= 0) return true;
    return !!lt && (Date.now() - Number(lt.gps_time)) < SHOW_CARS_HEARD_H * 3600 * 1000;
}
function setShown(id, on) {
    var h = hiddenCars().filter(function (x) { return x !== id; }), f = (store('cc.shown') || []).filter(function (x) { return x !== id; });
    if (on) f.push(id); else h.push(id);
    store('cc.hidden', h); store('cc.shown', f);
    layout();
}

function takeVehicles(list, withDash) {
    order = [];
    list.forEach(function (v) {
        var id = String(v.vehicle_id);
        order.push(id);
        var c = cars[id] || (cars[id] = {id: id, hist: [], track: [], dash: null, layout: null, heading: 0});
        c.name = v.name || (id === '1' ? 'Original tracker' : id);
        c.info = v;
        var lt = v.latest;
        if (lt && lt.payload) {
            var p = lt.payload, t = num(p.gps_ms) || num(lt.gps_time);
            if (!c.msg || t > c.msg.t) {
                c.msg = {t: t, p: p};
                addTrack(c, p, t);
                if (p.dash && typeof p.dash === 'object') c.dash = p.dash;
                var r = readMessage(p, c.dash, false);
                c.hist.push({t: t,
                    clt: r.s ? r.s.clt : r.obd ? num(p.clt_c) : null,
                    batt: r.s ? r.s.batt : r.obd ? num(p.batt_v) : null,
                    speed: num(p.speed)});
                var cut = Date.now() - TREND_MS;
                while (c.hist.length && c.hist[0].t < cut) c.hist.shift();
            }
        }
        if (withDash && v.dash && typeof v.dash === 'object') c.dash = v.dash;
        var L = layoutOf(c.dash, kindOf(c.msg && c.msg.p, c.dash));
        if (!c.layout || c.layout.rev !== L.rev || (c.el && !c.el.isConnected)) { c.layout = L; c.needsBuild = true; }
    });
    layout();
}

/* ---------- live video under the dash (1.36.0): the car's cameras, through the tracker's viewing pass ----------
   Only in a car's full view. The pass (GET .../video?c=<car>) comes only for a car with the Camera service, to its
   owner or holders of its public link; without it the panel stays hidden. Camera 1 / Camera 2 to switch. */
var VIDEO_BASE = (typeof livecam_base !== 'undefined' && livecam_base !== null ? String(livecam_base) : '').replace(/\/+$/, '');
var VIDEO_ICE = typeof iceServers !== 'undefined' && iceServers ? iceServers : [{urls: 'stun:stun.l.google.com:19302'}];
function buildVideo(c) {
    videoStop(c);
    var box = el('div', 'ccvid'), head = el('div', 'ccvid-h'), chips = el('div', 'ccvid-cams');
    head.appendChild(el('h3', '', 'Live video')); head.appendChild(chips);
    var v = el('video'); v.muted = true; v.autoplay = true; v.playsInline = true; v.setAttribute('playsinline', '');
    var msg = el('div', 'ccvid-msg', 'Connecting...');
    var screen = el('div', 'ccvid-screen'); screen.appendChild(v); screen.appendChild(msg);
    box.appendChild(head); box.appendChild(screen);
    box.hidden = true;
    v.addEventListener('playing', function () { msg.textContent = ''; });
    c.vid = {box: box, video: v, msg: msg, chips: chips, idx: 0, pc: null, res: null, seq: 0, timer: null, cams: null, on: true};
    setTimeout(function () { if (c.vid && c.vid.box === box) videoConnect(c); }, 300);
    return box;
}
function videoStop(c) {
    var V = c.vid;
    if (!V) return;
    V.on = false; V.seq++;
    clearTimeout(V.timer);
    videoTeardown(V);
    c.vid = null;
}
function videoTeardown(V) {
    if (V.pc) { try { V.pc.close(); } catch (e) { /* closed */ } V.pc = null; }
    if (V.res) { try { fetch(V.res, {method: 'DELETE', keepalive: true}).catch(function () {}); } catch (e) { /* ignore */ } V.res = null; }
    try { V.video.srcObject = null; } catch (e) { /* ignore */ }
}
function videoRetry(c, V, text, ms) {
    V.msg.textContent = text;
    clearTimeout(V.timer);
    V.timer = setTimeout(function () { if (c.vid === V && V.on) videoConnect(c); }, ms || 5000);
}
function videoChips(c, V) {
    var names = V.cams.map(function (k) { return k.name; }).join('|');
    if (V.chips.dataset.names !== names) {
        V.chips.dataset.names = names; V.chips.textContent = '';
        if (V.cams.length > 1) V.cams.forEach(function (k, i) {
            var b = el('button', 'cc-btn', k.name); b.type = 'button';
            b.addEventListener('click', function () { V.idx = i; videoChips(c, V); V.seq++; videoConnect(c); });
            V.chips.appendChild(b);
        });
    }
    Array.prototype.forEach.call(V.chips.children, function (b, i) { b.classList.toggle('on', i === V.idx); });
}
async function videoConnect(c) {
    var V = c.vid;
    if (!V || !V.on) return;
    var seq = ++V.seq;
    clearTimeout(V.timer);
    videoTeardown(V);
    var base = vehiclesUrl();
    if (!base || !window.RTCPeerConnection) return;
    var info;
    try {
        var r = await fetch(base.replace(/\/vehicles$/, '/video') + '?c=' + encodeURIComponent(c.id || V.id || detailId), {cache: 'no-store'});
        if (seq !== V.seq) return;
        if (r.status === 404 || r.status === 403 || r.status === 401) { V.box.hidden = true; if (V.box.parentNode) V.box.parentNode.classList.remove('hasvid'); return; }   // no Camera service: no panel
        if (!r.ok) { V.box.hidden = false; videoRetry(c, V, 'Live video unavailable (' + r.status + ') - retrying...', 15000); return; }
        info = await r.json();
    } catch (e) { if (seq === V.seq) { V.box.hidden = false; videoRetry(c, V, 'No connection - retrying...', 10000); } return; }
    if (seq !== V.seq) return;
    V.box.hidden = false;
    V.box.parentNode && V.box.parentNode.classList.add('hasvid');
    V.cams = info.cams && info.cams.length ? info.cams : [{name: 'Camera 1', url: info.url}];
    if (V.idx >= V.cams.length) V.idx = 0;
    videoChips(c, V);
    V.msg.textContent = 'Connecting to ' + V.cams[V.idx].name + '...';
    var url = VIDEO_BASE + V.cams[V.idx].url, pc;
    try { pc = new RTCPeerConnection({iceServers: VIDEO_ICE, bundlePolicy: 'max-bundle'}); }
    catch (e) { V.msg.textContent = 'Live video is not available in this browser'; return; }
    V.pc = pc;
    pc.addTransceiver('video', {direction: 'recvonly'});
    pc.ontrack = function (e) { if (seq === V.seq) { V.video.srcObject = e.streams[0] || new MediaStream([e.track]); V.video.play().catch(function () {}); } };
    pc.onconnectionstatechange = function () {
        if (seq !== V.seq) return;
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed') videoRetry(c, V, 'Video lost - reconnecting...', 3000);
    };
    try {
        await pc.setLocalDescription(await pc.createOffer());
        await new Promise(function (ok) {
            if (pc.iceGatheringState === 'complete') return ok();
            var t = setTimeout(ok, 1500);
            pc.addEventListener('icegatheringstatechange', function () { if (pc.iceGatheringState === 'complete') { clearTimeout(t); ok(); } });
        });
        if (seq !== V.seq) return;
        var res = await fetch(url, {method: 'POST', headers: {'Content-Type': 'application/sdp'}, body: pc.localDescription.sdp});
        if (seq !== V.seq) return;
        if (res.status === 404) { videoRetry(c, V, V.cams[V.idx].name + ' is not sending - waiting for it...', 5000); return; }
        if (res.status === 401 || res.status === 403) { videoRetry(c, V, 'The viewing pass was refused - asking again...', 10000); return; }
        if (!res.ok) { videoRetry(c, V, 'Video server error (' + res.status + ') - retrying...', 5000); return; }
        var loc = res.headers.get('Location');
        if (loc) V.res = new URL(loc, new URL(url, location.href).href).href;
        var answer = await res.text();
        if (seq !== V.seq) return;
        await pc.setRemoteDescription({type: 'answer', sdp: answer});
        // the pass lasts 6 hours: ask for a new one (and reconnect) a little before
        V.timer = setTimeout(function () { if (c.vid === V && V.on) videoConnect(c); }, 5.5 * 3600 * 1000);
    } catch (e) {
        if (seq === V.seq) videoRetry(c, V, 'Cannot reach the video server - retrying...', 5000);
    }
}

// Build or rebuild the grid (cars shown, in name order); then draw everything.
function layout() {
    var grid = document.getElementById('cc-grid'), chips = document.getElementById('cc-cars');
    chips.textContent = '';
    order.forEach(function (id) {
        var c = cars[id], lab = el('label', 'chip'), cb = el('input');
        cb.type = 'checkbox'; cb.checked = shown(id);
        cb.addEventListener('change', function () { setShown(id, cb.checked); });
        var dot = el('span', 'dot' + (c.msg && (Date.now() - c.msg.t) < 10000 ? ' live' : ''));
        var nm = el('span', 'nm', carLabel(id));
        nm.addEventListener('click', function (ev) { if (shown(id)) { ev.preventDefault(); openDetail(id); } });   // name: its full dashboard; box: show / hide
        lab.appendChild(cb); lab.appendChild(dot); lab.appendChild(nm);
        c.chip = lab;
        lab.title = c.msg ? 'Last message ' + ago((Date.now() - c.msg.t) / 1000) : 'No data in the last 15 minutes';
        chips.appendChild(lab);
    });
    // the grid (the full-dashboard panel) holds only the car opened from its card or the map
    if (detailId && order.indexOf(detailId) < 0) closeDetail();
    var want = detailId ? [detailId] : [];
    // remove cars no longer shown
    Array.prototype.slice.call(grid.children).forEach(function (n) { if (!n.dataset.id || want.indexOf(n.dataset.id) < 0) grid.removeChild(n); });
    if (!want.length) {
        renderAlerts([]);
        renderOverview();
        return;
    }
    want.forEach(function (id, i) {
        var c = cars[id];
        if (c.needsBuild || !c.el) {
            var art = el('article', 'car'); art.dataset.id = id;
            var head = el('div', 'car-head');
            c.hName = el('span', 'name', carLabel(id)); c.hAge = el('span', 'age');
            c.hRet = el('span', 'retbadge', 'RETIRED'); c.hRet.style.display = 'none';
            head.appendChild(c.hName); head.appendChild(c.hRet); head.appendChild(c.hAge); head.appendChild(el('span', 'sp'));
            var a = el('a', '', 'Show on map'); a.href = mapLink(id); a.target = '_blank'; a.rel = 'noopener'; head.appendChild(a);
            art.appendChild(head);
            c.hStage = el('div', 'stagebar'); c.hStage.style.display = 'none';
            art.appendChild(c.hStage);
            c.hAlerts = el('div', 'caralerts'); c.hAlerts.setAttribute('role', 'alert'); c.hAlerts.setAttribute('aria-live', 'assertive');
            art.appendChild(c.hAlerts);
            var body = el('div', 'carbody'), inner = el('div', 'carin');   // on a big screen the extras scroll inside the car's box
            // 1.36.0: the dash with the car's live video under it (when the car has the Camera service)
            var col = el('div', 'dashcol');
            col.appendChild(buildDash(c));
            col.appendChild(buildVideo(c));
            inner.appendChild(col);
            inner.appendChild(buildExtra(c));
            body.appendChild(inner); art.appendChild(body);
            if (c.el && c.el.parentNode) c.el.parentNode.replaceChild(art, c.el);
            c.el = art; c.needsBuild = false;
            renderCarEvents(c);
            createCarMap(c);
        }
        if (grid.children[i] !== c.el) grid.insertBefore(c.el, grid.children[i] || null);
    });
    renderAlerts([]);          // alerts follow their car into its window (or to the top band if it is hidden)
    fitRows();
    draw();
}
function openDetail(id) {
    detailId = id;
    var d = document.getElementById('cc-detail');
    d.hidden = false;
    document.getElementById('cc-detail-name').textContent = carLabel(id);
    layout();
    var c = cars[id];
    if (c && c.gmap) google.maps.event.trigger(c.gmap, 'resize');
    document.getElementById('cc-detail-close').focus();
}
function closeDetail() {
    var was = detailId;
    if (was && cars[was]) videoStop(cars[was]);
    detailId = null;
    var d = document.getElementById('cc-detail');
    if (d) d.hidden = true;
    var grid = document.getElementById('cc-grid');
    if (grid) grid.textContent = '';
    renderAlerts([]);
    var card = was && cars[was] && cars[was].card;
    if (card && card.isConnected) card.focus();
}
// Big screens: up to CONTROL_ROWS rows of cars share the height (two by default), so four cars fit on one
// 1920 x 1080 screen; more than that and the car area scrolls.
var CONTROL_ROWS = typeof control_rows !== 'undefined' && +control_rows >= 1 ? +control_rows : 2;
function fitRows() {
    var grid = document.getElementById('cc-grid');
    if (!grid) return;
    var n = grid.querySelectorAll(':scope > .car').length;
    var cols = (getComputedStyle(grid).gridTemplateColumns || '').split(' ').filter(Boolean).length || 1;
    grid.style.setProperty('--rows', String(Math.max(1, Math.min(CONTROL_ROWS, Math.ceil(n / cols)))));
}
window.addEventListener('resize', function () { clearTimeout(fitRows.t); fitRows.t = setTimeout(fitRows, 150); });

// The stage the crew has chosen on the trip meter (RallyDash 1.10.0): name, state, running time, bogey, length.
var STAGE_STATE = {idle: 'not started', armed_move: 'armed: starts as the car moves off', armed: 'armed: starts at the set time',
                   running: 'running', stopped: 'stopped'};
function renderStage(c) {
    var p = c.msg ? c.msg.p : null, age = c.msg ? (Date.now() - c.msg.t) / 1000 : Infinity;
    if (!p || !p.stage || age > 600) { c.hStage.style.display = 'none'; return; }
    c.hStage.style.display = '';
    var st = String(p.stage_state || ''), t = num(p.stage_s), bg = num(p.stage_bogey_s), len = num(p.stage_len_m);
    // between messages the running clock carries on from the last message's time
    if (st === 'running' && t !== null && age <= STALE_S) t += age;
    var parts = [];
    parts.push('<b>' + escapeHtml(p.stage) + '</b>');
    parts.push('<span class="st st-' + escapeHtml(st) + '">' + escapeHtml(STAGE_STATE[st] || st) + '</span>');
    if (t !== null && (st === 'running' || st === 'stopped')) {
        parts.push('<span class="clock">' + fmtStage(t) + '</span>');
        if (bg !== null) {
            var left = bg - t;
            parts.push('<span class="' + (left < 0 ? 'over' : '') + '">bogey ' + fmtStage(bg) + (left >= 0 ? ', ' + fmtStage(left) + ' left' : ', ' + fmtStage(-left) + ' over') + '</span>');
        }
    } else if (bg !== null) parts.push('<span>bogey ' + fmtStage(bg) + '</span>');
    if (len !== null) parts.push('<span>' + (len / 1000).toFixed(2) + ' km</span>');
    if (age > STALE_S) parts.push('<span class="old">as of ' + ago(age) + '</span>');
    c.hStage.innerHTML = parts.join('<i>·</i>');
}
function escapeHtml(x) { return String(x).replace(/[&<>"']/g, function (ch) { return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[ch]; }); }

function draw() {
    renderOverview();
    (detailId ? [detailId] : []).forEach(function (id) {
        var c = cars[id];
        if (!c || !c.ui) return;
        c.hName.textContent = carLabel(id);
        var age = c.msg ? (Date.now() - c.msg.t) / 1000 : null;
        c.hAge.textContent = age === null ? 'no data in the last 15 minutes' : ago(age);
        c.hAge.classList.toggle('stale', age === null || age > STALE_S);
        var ret = retiredAt[id] !== undefined;
        c.el.classList.toggle('retired', ret);
        c.hRet.style.display = ret ? '' : 'none';
        renderStage(c);
        renderDash(c);
        renderExtra(c);
        renderMap(c);
    });
}

/* ------------------------------------------------------------------ */
/*  The overview: every car on one map, a card each, the latest finish  */
/* ------------------------------------------------------------------ */
// The map shows each car shown (ticked in the header) as a dot in its colour, with its number (or the start of its
// name), and its line for the last 10 minutes. It keeps every car in view unless someone pans or zooms it; then it
// leaves the view alone for 5 minutes (All cars brings it back). A car with an SOS or red alert gets a red ring.
// Clicking a dot or a card opens that car's full dashboard, as the Control Centre always showed it.
var FLEET = ['#ffb21a', '#2ec4b6', '#b36bff', '#ff8fd1', '#9bd13b', '#3b9cff', '#ff8a3d', '#e8e2d0'];
var detailId = null;
var big = {map: null, markers: {}, trails: {}, fitted: false, followAfter: 0};
var BIG_PAUSE_MS = 5 * 60000;
function carColour(id) {
    var c = cars[id], v = c && c.info && c.info.colour;
    if (v && /^#[0-9a-f]{3,8}$/i.test(v)) return v;
    var i = order.indexOf(id);
    return FLEET[(i < 0 ? 0 : i) % FLEET.length];
}
function carNumber(id) { var c = cars[id], n = c && c.info && c.info.number; return n ? String(n) : ''; }
function carLabel(id) { var n = carNumber(id); return (n ? 'Car ' + n + ' \u00b7 ' : '') + carName(id); }
function dotText(id) { var n = carNumber(id); return n || (carName(id).split(/\s+/)[0] || '?').slice(0, 3); }
function worstLevel(id) {
    var gone = dismissed(), w = '';
    Object.keys(events).forEach(function (k) {
        var e = events[k];
        if (e.vehicle_id !== id || gone.indexOf(k) >= 0) return;
        var lv = level(e);
        if (lv && (!w || LEVEL_ORDER[lv] < LEVEL_ORDER[w])) w = lv;
    });
    return w;
}
function lastPos(c) {
    var tr = c.track, last = tr.length ? tr[tr.length - 1] : null;
    if (last) return last;
    var lt = c.info && c.info.latest, la = lt ? Number(lt.lat) : NaN, lo = lt ? Number(lt.long) : NaN;
    return isFinite(la) && isFinite(lo) && !(la === 0 && lo === 0) ? {lat: la, lng: lo, t: Number(lt.gps_time)} : null;
}
function createBigMap() {
    var box = document.getElementById('cc-bigmap');
    if (!mapsReady || big.map || !box) return;
    box.textContent = '';
    big.map = new google.maps.Map(box, {
        center: {lat: 54.6, lng: -2.4}, zoom: 6, mapTypeId: mapType(), disableDefaultUI: true, zoomControl: true,
        scaleControl: true, clickableIcons: false, keyboardShortcuts: true, gestureHandling: 'greedy'
    });
    var pause = function () { big.followAfter = Date.now() + BIG_PAUSE_MS; };
    big.map.addListener('dragstart', pause);
    big.map.addListener('zoom_changed', function () { if (big.zooming) return; pause(); });
    renderBigMap();
}
function fitAll(always) {
    if (!big.map) return;
    var pts = [];
    order.filter(shown).forEach(function (id) { var q = lastPos(cars[id]); if (q) pts.push(q); });
    if (!pts.length) return;
    if (!always && big.fitted) {
        var b = big.map.getBounds();
        if (b && pts.every(function (q) { return b.contains(q); })) return;     // all in view: leave it
    }
    big.zooming = true;
    if (pts.length === 1) { big.map.setCenter(pts[0]); big.map.setZoom(14); }
    else {
        var bb = new google.maps.LatLngBounds();
        pts.forEach(function (q) { bb.extend(q); });
        big.map.fitBounds(bb, 60);
        google.maps.event.addListenerOnce(big.map, 'idle', function () { if (big.map.getZoom() > 15) big.map.setZoom(15); });
    }
    setTimeout(function () { big.zooming = false; }, 600);
    big.fitted = true;
}
function renderBigMap() {
    if (!big.map) return;
    var seen = {};
    order.filter(shown).forEach(function (id) {
        var c = cars[id], q = lastPos(c);
        if (!q) return;
        seen[id] = true;
        var live = c.msg && (Date.now() - c.msg.t) / 1000 <= STALE_S, lv = worstLevel(id), loud = lv === 'red' || lv === 'sos';
        var col = retiredAt[id] !== undefined ? '#6b7280' : carColour(id);
        var icon = {path: google.maps.SymbolPath.CIRCLE, scale: 13, fillColor: col, fillOpacity: live ? 1 : .55,
                    strokeColor: loud ? '#ff3b30' : '#ffffff', strokeWeight: loud ? 5 : 2.5};
        var label = {text: dotText(id), color: '#0b0906', fontSize: '12px', fontWeight: '700'};
        var title = carLabel(id) + (live ? '' : ' (last heard ' + ago((Date.now() - (c.msg ? c.msg.t : q.t)) / 1000) + ')') + '. Click for its full dashboard.';
        var m = big.markers[id];
        if (!m) {
            m = big.markers[id] = new google.maps.Marker({map: big.map, position: q, icon: icon, label: label, title: title, zIndex: 20});
            m.addListener('click', function () { openDetail(id); });
        } else {
            m.setPosition(q); m.setIcon(icon); m.setLabel(label); m.setTitle(title);
            m.setZIndex(loud ? 30 : 20);
        }
        var t = big.trails[id];
        if (!t) t = big.trails[id] = new google.maps.Polyline({map: big.map, path: [], strokeColor: col, strokeOpacity: .85, strokeWeight: 4, zIndex: 5});
        if (t.n !== c.track.length || t.last !== q.t) {
            t.setPath(c.track.map(function (x) { return {lat: x.lat, lng: x.lng}; }));
            t.setOptions({strokeColor: col});
            t.n = c.track.length; t.last = q.t;
        }
    });
    Object.keys(big.markers).forEach(function (id) {
        if (seen[id]) return;
        big.markers[id].setMap(null); delete big.markers[id];
        if (big.trails[id]) { big.trails[id].setMap(null); delete big.trails[id]; }
    });
    if (!big.fitted || Date.now() > big.followAfter) fitAll(false);
}
// A card per car: number and name, what it's doing, rpm and speed, a line of readings.
function cardStatus(c) {
    var id = c.id, p = c.msg ? c.msg.p : null, age = c.msg ? (Date.now() - c.msg.t) / 1000 : null;
    if (retiredAt[id] !== undefined) return ['retired', 'ret'];
    var fin = sortedEvents(function (e) { return e.vehicle_id === id && e.type === 'stage_finish'; })[0];
    if (p && p.stage && String(p.stage_state) === 'running' && age !== null && age <= 600) return ['on ' + p.stage, 'live'];
    if (fin && Date.now() - num(fin.ms) < 10 * 60000) return ['finished ' + (fin.stage || 'stage'), 'fin'];
    var se = sessionEnds[id];
    if (se && c.msg && num(se.ms) >= c.msg.t - 5000) return ['run ended', 'off'];
    if (age === null) return ['no data today', 'off'];
    if (age > 60) return ['parked \u00b7 ' + ago(age), 'off'];
    if (age > STALE_S) return [ago(age), 'off'];
    return ['live', 'live'];
}
function renderCards() {
    var box = document.getElementById('cc-cards');
    if (!box) return;
    // by car number (cars without one after, by name)
    var want = order.filter(shown).slice().sort(function (a, b) {
        var na = parseInt(carNumber(a), 10), nb = parseInt(carNumber(b), 10);
        if (isFinite(na) || isFinite(nb)) { if (!isFinite(na)) return 1; if (!isFinite(nb)) return -1; if (na !== nb) return na - nb; }
        return carName(a).localeCompare(carName(b));
    });
    if (!want.length) {
        if (!box.querySelector('.cc-empty')) { box.textContent = ''; box.appendChild(el('div', 'cc-empty', order.length ? 'No cars have sent data in the last day. Tick a car above to show it.' : 'No cars found.')); }
        return;
    }
    var empty = box.querySelector('.cc-empty');
    if (empty) box.removeChild(empty);
    Array.prototype.slice.call(box.children).forEach(function (n) { if (want.indexOf(n.dataset.id) < 0) box.removeChild(n); });
    want.forEach(function (id, i) {
        var c = cars[id];
        if (!c.card) {
            var b = c.card = el('button', 'cc-card'); b.type = 'button'; b.dataset.id = id;
            b.addEventListener('click', function () { openDetail(id); });
            var h = el('div', 'cc-card-h');
            c.cDot = el('span', 'cdot'); c.cName = el('span', 'cname'); c.cState = el('span', 'cstate');
            h.appendChild(c.cDot); h.appendChild(c.cName); h.appendChild(c.cState); b.appendChild(h);
            var d = el('div', 'cc-card-d');
            c.cRpm = el('span', 'seg'); c.cSpd = el('span', 'seg');
            d.appendChild(c.cRpm); d.appendChild(el('span', 'u', 'rpm')); d.appendChild(c.cSpd); c.cSpdU = el('span', 'u', 'mph'); d.appendChild(c.cSpdU);
            b.appendChild(d);
            c.cLine = el('div', 'cc-card-l'); b.appendChild(c.cLine);
        }
        if (box.children[i] !== c.card) box.insertBefore(c.card, box.children[i] || null);
        var st = cardStatus(c), age = c.msg ? (Date.now() - c.msg.t) / 1000 : null, fresh = age !== null && age <= STALE_S;
        var r = readMessage(c.msg && c.msg.p, c.dash, !fresh), p = r.p;
        c.cDot.style.background = retiredAt[id] !== undefined ? '#6b7280' : carColour(id);
        c.cName.textContent = carLabel(id);
        c.cState.textContent = st[0]; c.cState.className = 'cstate ' + st[1];
        var rpm = r.s ? r.s.rpm : r.obd ? num(p.rpm) : null, spd = fresh ? num(p.speed) : null;
        c.cRpm.textContent = rpm === null || rpm === undefined ? '----' : String(Math.round(rpm));
        c.cSpd.textContent = spd === null ? '--' : String(Math.round(spd));
        var bits = [];
        var clt = r.s ? r.s.clt : r.obd ? num(p.clt_c) : null, afr = r.s ? r.s.afr : r.obd ? num(p.afr) : null;
        if (clt !== null && clt !== undefined) bits.push('Coolant ' + Math.round(clt) + ' \u00b0C');
        if (afr !== null && afr !== undefined) bits.push('AFR ' + Number(afr).toFixed(1));
        if (fresh && p.stage && String(p.stage_state) === 'running' && num(p.stage_s) !== null) bits.push(p.stage + ' ' + fmtStage(num(p.stage_s) + Math.min(age, STALE_S)));
        if (!bits.length) bits.push(fresh ? 'No engine data' : c.msg ? 'Last message ' + ago(age) : 'No data in the last day');
        c.cLine.textContent = bits.join(' \u00b7 ');
        var lv = worstLevel(id);
        ['sos', 'red', 'amber', 'msg'].forEach(function (l) { c.card.classList.toggle('al-' + l, lv === l); });
        c.card.classList.toggle('stale', !fresh);
        c.card.setAttribute('aria-label', carLabel(id) + ', ' + st[0] + '. Open its full dashboard.');
    });
}
// The newest stage finish (from the last 10 minutes), across the top of the cards.
function renderBanner() {
    var box = document.getElementById('cc-banner');
    if (!box) return;
    var e = stageFinishes().filter(function (x) { return shown(x.vehicle_id); })[0];
    if (!e || Date.now() - num(e.ms) > 10 * 60000) { box.hidden = true; return; }
    box.hidden = false;
    var key = evKey(e) + '|' + Math.floor((Date.now() - num(e.ms)) / 10000);
    if (box.dataset.key === key) return;
    box.dataset.key = key;
    // fastest so far: quicker than every other car's time on the same stage (and there is another)
    var t = num(e.time_s), others = stageFinishes().filter(function (x) { return x.stage === e.stage && x.vehicle_id !== e.vehicle_id && num(x.time_s) !== null; });
    var best = others.length > 0 && t !== null && others.every(function (x) { return num(x.time_s) >= t; });
    box.textContent = '';
    var h = el('div', 'bn-h');
    h.appendChild(el('span', 'bn-k', 'STAGE FINISH'));
    h.appendChild(el('span', 'bn-car', carLabel(e.vehicle_id)));
    h.appendChild(el('span', 'bn-ago', ago((Date.now() - num(e.ms)) / 1000)));
    box.appendChild(h);
    var l = el('div', 'bn-l');
    l.appendChild(el('span', '', (e.stage || 'Stage') + ' in'));
    l.appendChild(el('span', 'seg', fmtStage(t)));
    l.appendChild(el('span', 'bn-sub', (String(e.auto) === '1' ? 'at the stage length' : 'Finish pressed') + (best ? ' \u00b7 fastest so far' : '') + ' \u00b7 provisional'));
    box.appendChild(l);
}
function renderOverview() {
    renderBigMap();
    renderCards();
    renderBanner();
}

/* ------------------------------------------------------------------ */
/*  Polling                                                            */
/* ------------------------------------------------------------------ */
var busy = false, lastDash = 0, lastEvents = 0, failures = 0, noControl = false;
// The Control Centre comes with Rally control (a RallyDash service for the account): without it, say so.
function showNoControl(msg) {
    noControl = true;
    var acct = (typeof rd_api_base !== 'undefined' && rd_api_base ? String(rd_api_base).replace(/\/api\/?$/, '') : 'https://account.rally-tracker.co.uk') + '/#services';
    var g = document.getElementById('cc-over');
    g.innerHTML = '<div class="cc-empty" style="max-width:520px;margin:60px auto;text-align:center;line-height:1.5">'
        + '<div style="font-size:22px;font-weight:700;margin-bottom:8px">Rally control isn\u2019t on for this account</div>'
        + '<p></p><p><a class="cc-btn" style="display:inline-block;padding:10px 18px;border-radius:10px;background:#ffb21a;color:#1a1203;'
        + 'font-weight:700;text-decoration:none" target="_top">Add Rally control</a></p>'
        + '<p style="opacity:.7">The map (<a href="/map/">rally-tracker.co.uk/map</a>) shows your cars without it.</p></div>';
    g.querySelector('p').textContent = 'The Control Centre shows every car you can see on one screen, live, with their dashboards '
        + 'and crew messages. Add Rally control to your account on the account site\u2019s Services page.';
    g.querySelector('a.cc-btn').href = acct;
    document.getElementById('cc-msg').textContent = '';
}
function poll() {
    if (noControl) return;
    var base = vehiclesUrl();
    if (!base) {
        document.getElementById('cc-msg').textContent = window.__setglobalError
            ? 'js/setglobal.js could not be loaded (' + window.__setglobalError + ').'
            : 'vehicles_url is not set in js/setglobal.js, so there is no list of cars to show.';
        document.getElementById('cc-grid').innerHTML = '';
        return;
    }
    if (busy) return;
    busy = true;
    var u = new URL(base, window.location.href), now = Date.now();
    u.searchParams.set('full', '1');
    var wantDash = now - lastDash >= DASH_MS, wantEvents = now - lastEvents >= EVENTS_MS;
    if (wantDash) u.searchParams.set('dash', '1');
    if (wantEvents) u.searchParams.set('events_since', String(now - (eventsFirst ? 120 : 3) * 60000));
    var ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, 8000) : null;
    fetch(u.toString(), {cache: 'no-store', signal: ctl ? ctl.signal : undefined}).then(function (res) {
        if (res.status === 402) {
            return res.json().catch(function () { return {}; }).then(function (j) { showNoControl(j.message); return {vehicles: null, skip: true}; });
        }
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
    }).then(function (data) {
        if (data && data.skip) return;
        if (!data || !Array.isArray(data.vehicles)) throw new Error('unexpected reply');
        failures = 0;
        document.getElementById('cc-msg').textContent = '';
        if (wantDash) lastDash = now;
        takeVehicles(data.vehicles, wantDash);
        if (wantEvents && Array.isArray(data.events)) { lastEvents = now; eventsFirst = false; takeEvents(data.events); }
    }).catch(function (e) {
        failures++;
        if (failures >= 3) document.getElementById('cc-msg').textContent = 'Cannot reach the vehicle service (' + (e && e.message || 'error') + '). Retrying every second.';
    }).then(function () { if (timer) clearTimeout(timer); busy = false; });
}

function tick() {
    var d = new Date();
    document.getElementById('cc-clock').textContent = pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
    draw();                      // ages, staleness, lights
    if (okNotes.length) renderAlerts([]);
}

function setTheme(t) {
    document.body.classList.toggle('day', t === 'day');
    document.body.classList.toggle('night', t !== 'day');
    document.getElementById('cc-theme').textContent = t === 'day' ? 'Night' : 'Day';
    store('cc.theme', t);
}

function start() {
    setTheme(store('cc.theme') === 'day' ? 'day' : 'night');
    document.getElementById('cc-theme').addEventListener('click', function () {
        setTheme(document.body.classList.contains('day') ? 'night' : 'day');
    });
    setSound(soundOn());
    setDriving(drivingOn());
    var ds = document.getElementById('cc-dashsize');
    var setDash = function (v) {
        if (['s', 'm', 'l'].indexOf(v) < 0) v = 'm';
        document.body.classList.remove('dash-s', 'dash-m', 'dash-l'); document.body.classList.add('dash-' + v);
        ds.value = v; store('cc.dash', v);
    };
    setDash(store('cc.dash') || (typeof control_dash_size !== 'undefined' ? String(control_dash_size).charAt(0) : 'm'));
    ds.addEventListener('change', function () { setDash(ds.value); });
    document.getElementById('cc-driving').addEventListener('click', function () { setDriving(!drivingOn()); });
    document.getElementById('cc-sound').addEventListener('click', function () { setSound(!soundOn()); if (soundOn()) sound('note'); });
    var mt = document.getElementById('cc-maptype');
    mt.value = mapType();
    mt.addEventListener('change', function () {
        store('cc.maptype', mt.value);
        Object.keys(cars).forEach(function (id) { if (cars[id].gmap) cars[id].gmap.setMapTypeId(mt.value); });
        if (big.map) big.map.setMapTypeId(mt.value);
    });
    document.getElementById('cc-fit').addEventListener('click', function () { big.followAfter = 0; fitAll(true); });
    document.getElementById('cc-detail-close').addEventListener('click', closeDetail);
    document.addEventListener('keydown', function (ev) { if (ev.key === 'Escape' && detailId) closeDetail(); });
    loadMaps();
    renderLog();
    renderStages();
    poll();
    setInterval(poll, POLL_MS);
    setInterval(tick, 500);
}

// exposed for testing
window.RallyControl = {decodeSpeeduino: decodeSpeeduino, segText: segText, takeVehicles: takeVehicles, takeEvents: takeEvents,
                       cars: cars, layoutOf: layoutOf, draw: draw, setTheme: setTheme, openDetail: openDetail, closeDetail: closeDetail};

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
