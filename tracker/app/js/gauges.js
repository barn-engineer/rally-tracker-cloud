/*!
 * gauges.js - lightweight SVG gauges and bars for Rally Tracker.
 * Replaces the Google Charts gauges: no external library, crisp at any size,
 * and cheap enough to update several times a second on a phone.
 *
 *   Gauges.set('rpm', 5400)      Gauges.clear()
 *   Bars.set('tps', 42, '42%')   Bars.clear()     (also fills any <b data-live="tps"> elsewhere on the page)
 *
 * Edit GAUGE_DEFS below to change ranges, colour zones or units.
 * (Define your own GAUGE_DEFS before this file loads to override the defaults.)
 */
var GAUGE_DEFS = (typeof GAUGE_DEFS !== 'undefined') ? GAUGE_DEFS : [
    // size 'lg' = the two big gauges; zones colour both the value arc and a thin inner band
    {id: 'speed', label: 'SPEED',      unit: '',   min: 0,  max: 100,  size: 'lg',
        zones: [{from: 75, to: 90, color: 'warn'}, {from: 90, to: 100, color: 'bad'}]},
    {id: 'rpm',   label: 'RPM',        unit: '',   min: 0,  max: 8000, size: 'lg',
        zones: [{from: 6500, to: 7000, color: 'warn'}, {from: 7000, to: 8000, color: 'bad'}]},
    {id: 'clt',   label: 'COOLANT',    unit: '\u00B0C', min: 0,  max: 120,
        zones: [{from: 90, to: 100, color: 'warn'}, {from: 100, to: 120, color: 'bad'}]},
    {id: 'afr',   label: 'AFR',        unit: '',   min: 10, max: 20, decimals: 1,
        zones: [{from: 15, to: 17, color: 'warn'}, {from: 17, to: 20, color: 'bad'}]},
    {id: 'iat',   label: 'INLET AIR',  unit: '\u00B0C', min: -5, max: 50, base: 'info'},
    {id: 'afrt',  label: 'AFR TARGET', unit: '',   min: 10, max: 20, decimals: 1, hidden: true,
        zones: [{from: 15, to: 17, color: 'warn'}, {from: 17, to: 20, color: 'bad'}]}
];

var Gauges = (function () {
    'use strict';
    var NS = 'http://www.w3.org/2000/svg';
    var CX = 50, CY = 52, R = 38, RZ = 29.5, START = 135, SWEEP = 270;
    var items = {}, live = {}, built = false;

    function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

    function el(tag, attrs, parent) {
        var e = document.createElementNS(NS, tag);
        for (var k in attrs) { e.setAttribute(k, attrs[k]); }
        if (parent) { parent.appendChild(e); }
        return e;
    }

    function polar(r, deg) {
        var a = deg * Math.PI / 180;
        return [CX + r * Math.cos(a), CY + r * Math.sin(a)];
    }

    // SVG arc path, clockwise from fromDeg to toDeg (0deg = 3 o'clock, y points down)
    function arc(r, fromDeg, toDeg) {
        var p0 = polar(r, fromDeg), p1 = polar(r, toDeg);
        var large = (toDeg - fromDeg) > 180 ? 1 : 0;
        return 'M' + p0[0].toFixed(2) + ' ' + p0[1].toFixed(2) +
            ' A' + r + ' ' + r + ' 0 ' + large + ' 1 ' + p1[0].toFixed(2) + ' ' + p1[1].toFixed(2);
    }

    function angleFor(def, v) { return START + SWEEP * clamp((v - def.min) / (def.max - def.min), 0, 1); }

    function build() {
        var host = document.getElementById('gauges');
        if (!host || built) { return; }
        built = true;
        host.innerHTML = '';

        GAUGE_DEFS.forEach(function (def) {
            var cell = document.createElement('div');
            cell.className = 'g g-' + def.id + (def.size === 'lg' ? ' g-lg' : '') + (def.hidden ? ' is-hidden' : '');
            host.appendChild(cell);

            var svg = el('svg', {viewBox: '0 0 100 100', role: 'img', 'aria-label': def.label}, cell);
            el('path', {'class': 'g-track', d: arc(R, START, START + SWEEP)}, svg);
            (def.zones || []).forEach(function (z) {
                el('path', {'class': 'g-zone c-' + z.color, d: arc(RZ, angleFor(def, z.from), angleFor(def, z.to))}, svg);
            });
            var val = el('path', {'class': 'g-val c-' + (def.base || 'ok'), d: arc(R, START, START + SWEEP),
                pathLength: '100', 'stroke-dasharray': '0 100'}, svg);
            var text = el('text', {'class': 'g-text', x: 50, y: 58}, svg);
            text.textContent = '--';
            if (def.unit) { el('text', {'class': 'g-unit', x: 50, y: 69}, svg).textContent = def.unit; }
            el('text', {'class': 'g-label', x: 50, y: 95}, svg).textContent = def.label;

            items[def.id] = {def: def, val: val, text: text};
        });

        // elements elsewhere on the page that mirror a value, e.g. <b data-live="speed">
        var mirrors = document.querySelectorAll('[data-live]');
        for (var i = 0; i < mirrors.length; i++) {
            var id = mirrors[i].getAttribute('data-live');
            (live[id] = live[id] || []).push(mirrors[i]);
        }
    }

    function fmt(def, n) {
        return def.decimals ? n.toFixed(def.decimals) : String(Math.round(n));
    }

    function colourFor(def, n) {
        var c = def.base || 'ok';
        (def.zones || []).forEach(function (z) { if (n >= z.from && n <= z.to) { c = z.color; } });
        return c;
    }

    function show(id, textStr, pct, colour) {
        var g = items[id];
        if (g) {
            g.text.textContent = textStr;
            g.val.setAttribute('stroke-dasharray', pct.toFixed(2) + ' 100');
            g.val.setAttribute('class', 'g-val c-' + colour + (pct < 0.4 ? ' is-empty' : ''));
        }
        (live[id] || []).forEach(function (e) { e.textContent = textStr; });
    }

    function set(id, value) {
        build();
        var g = items[id];
        if (!g) { return; }
        var n = Number(value);
        if (value === null || value === '' || !isFinite(n)) { show(id, '--', 0, g.def.base || 'ok'); return; }
        var pct = clamp((n - g.def.min) / (g.def.max - g.def.min), 0, 1) * 100;
        show(id, fmt(g.def, n), pct, colourFor(g.def, n));
    }

    function clear() {
        build();
        Object.keys(items).forEach(function (id) { show(id, '--', 0, items[id].def.base || 'ok'); });
    }

    if (typeof document !== 'undefined') {
        if (document.readyState === 'loading') { document.addEventListener('DOMContentLoaded', build); } else { build(); }
    }
    return {build: build, set: set, clear: clear, _arc: arc, _items: items};
})();

var Bars = (function () {
    'use strict';
    var IDS = ['tps', 'engmap', 'pulse', 'duty'];
    var live = null;

    // elements elsewhere on the page that mirror a bar's text, e.g. <b data-live="tps"> in the summary strip
    function mirrors(id) {
        if (!live) {
            live = {};
            var els = document.querySelectorAll('[data-live]');
            for (var i = 0; i < els.length; i++) {
                var k = els[i].getAttribute('data-live');
                (live[k] = live[k] || []).push(els[i]);
            }
        }
        return live[id] || [];
    }

    function set(id, pct, text) {
        var f = document.getElementById(id);
        if (!f) { return; }
        var p = Number(pct);
        f.style.width = (isFinite(p) ? Math.max(0, Math.min(100, p)) : 0) + '%';
        var v = document.getElementById(id + '-val');
        if (v) { v.textContent = text; }
        mirrors(id).forEach(function (e) { e.textContent = text; });
    }
    function clear() { IDS.forEach(function (id) { set(id, 0, '--'); }); }
    return {set: set, clear: clear};
})();
