/*!
 * sessions.js - "Recorded sessions" list inside the replay panel.
 *
 * Asks the get_sessions endpoint (lambda/get_sessions.mjs) which blocks of data exist,
 * newest first, grouped by day. Tap one and it fills in the replay start time and duration
 * and loads it. "Load older" goes further back in time.
 *
 * Settings (define in setglobal.js before this file loads, all optional):
 *   sessions_url     address of the get_sessions endpoint
 *   sessions_car     the car/device number (the c=1 in your other URLs)
 *   sessions_config  overrides, e.g. {gapS: 300, daysPerPage: 14}
 */
var Sessions = (function () {
    'use strict';

    var DAY = 86400;
    var CFG = {
        url: (typeof sessions_url !== 'undefined' && sessions_url) ? sessions_url
            : 'https://6a4tnzhrte.execute-api.eu-west-1.amazonaws.com/test/get_sessions',
        car: (typeof sessions_car !== 'undefined') ? sessions_car : 1,
        gapS: 120,              // silence longer than this ends a session
        daysPerPage: 7,         // how far back each request looks
        maxEmptyPages: 4,       // keep looking this many empty pages back before stopping
        minBlockS: 10,          // ignore blips shorter than this
        maxSegmentS: 3600,      // replay loads at most this much at once (the largest Duration option)
        earliest: 1704067200,   // never look before 1 Jan 2024
        timeoutMs: 30000
    };
    if (typeof sessions_config !== 'undefined' && sessions_config) {
        for (var k in sessions_config) { CFG[k] = sessions_config[k]; }
    }

    var S = {blocks: [], oldest: null, loading: false, loaded: false, done: false, error: null, status: '', selected: null};
    var ui = {};

    // ---------- pure helpers ----------

    function pad(n) { return (n < 10 ? '0' : '') + n; }

    function toLocalInput(d) {
        return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
            'T' + pad(d.getHours()) + ':' + pad(d.getMinutes());
    }

    function fmtTime(ts) { var d = new Date(ts * 1000); return pad(d.getHours()) + ':' + pad(d.getMinutes()); }

    function fmtDur(s) {
        s = Math.round(s);
        if (s < 60) { return s + ' s'; }
        var m = Math.round(s / 60);
        if (m < 60) { return m + ' min'; }
        var h = Math.floor(m / 60), r = m % 60;
        return h + ' h' + (r ? ' ' + r + ' min' : '');
    }

    function fmtDay(ts) {
        var d = new Date(ts * 1000), now = new Date(Date.now());
        var opts = {weekday: 'short', day: 'numeric', month: 'short'};
        if (d.getFullYear() !== now.getFullYear()) { opts.year = 'numeric'; }
        return d.toLocaleDateString(undefined, opts);
    }

    function dayKey(ts) { var d = new Date(ts * 1000); return d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate(); }

    // Join blocks that touch or overlap (e.g. one session split across two requests). Newest first.
    function mergeBlocks(list, gapS) {
        var a = list.slice().sort(function (x, y) { return x.start - y.start; });
        var out = [];
        a.forEach(function (b) {
            var last = out[out.length - 1];
            if (last && b.start - last.end <= gapS) {
                last.end = Math.max(last.end, b.end);
                last.count += b.count;
            } else {
                out.push({start: b.start, end: b.end, count: b.count});
            }
        });
        return out.reverse();
    }

    // Split a session into pieces the replay can load in one go. Pieces start on a whole minute,
    // because the replay's start box only holds hours and minutes.
    function segmentsOf(b) {
        var first = Math.floor(b.start / 60) * 60, out = [];
        for (var s = first; s < b.end || out.length === 0; s += CFG.maxSegmentS) {
            out.push({start: s, end: Math.min(b.end, s + CFG.maxSegmentS)});
        }
        out.forEach(function (seg, i) { seg.part = i + 1; seg.parts = out.length; });
        return out;
    }

    // smallest Duration option that covers `needS` seconds (or the largest one)
    function durationOption(select, needS) {
        var best = null, largest = null;
        for (var i = 0; i < select.options.length; i++) {
            var v = Number(select.options[i].value);
            if (!largest || v > Number(largest.value)) { largest = select.options[i]; }
            if (v >= needS && (!best || v < Number(best.value))) { best = select.options[i]; }
        }
        return best || largest;
    }

    // ---------- talking to the endpoint ----------

    function fetchWindow(fromS, toS) {
        var url = CFG.url + (CFG.url.indexOf('?') < 0 ? '?' : '&') +
            'c=' + encodeURIComponent(CFG.car) + '&s=' + fromS + '&f=' + toS + '&gap=' + CFG.gapS;
        var ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        var timer = ctl ? setTimeout(function () { ctl.abort(); }, CFG.timeoutMs) : null;
        return fetch(url, ctl ? {signal: ctl.signal} : undefined).then(function (res) {
            if (timer) { clearTimeout(timer); }
            if (!res.ok) { throw new Error('HTTP ' + res.status); }
            return res.json();
        }).then(function (raw) {
            var data = raw;
            // tolerate an API Gateway "proxy" wrapper: {statusCode, body: "<json string>"}
            if (data && typeof data.body === 'string') { try { data = JSON.parse(data.body); } catch (e) { /* reported below */ } }
            if (!data || !Array.isArray(data.blocks)) {
                // show what actually came back - it usually points straight at the problem
                console.warn('get_sessions: unexpected reply', raw);
                var text = typeof raw === 'string' ? raw : JSON.stringify(raw);
                throw new Error('unexpected reply: ' + String(text).slice(0, 80));
            }
            return data;
        }, function (e) {
            if (timer) { clearTimeout(timer); }
            throw e;
        });
    }

    function loadMore() {
        if (S.loading || S.done) { return Promise.resolve(); }
        S.loading = true;
        S.error = null;
        S.status = S.loaded ? 'Looking further back...' : 'Looking for recorded sessions...';
        render();

        var to = S.oldest === null ? Math.floor(Date.now() / 1000) : S.oldest;
        var emptyPages = 0, found = 0;

        function step() {
            var from = Math.max(to - CFG.daysPerPage * DAY, CFG.earliest);
            return fetchWindow(from, to).then(function (r) {
                S.blocks = mergeBlocks(S.blocks.concat(r.blocks), CFG.gapS);
                var covered = r.truncated ? Number(r.scannedFrom) : from;
                if (!(covered < to)) { covered = to - 1; }          // always make progress
                to = S.oldest = Math.max(covered, CFG.earliest);
                found += r.blocks.filter(function (b) { return b.end - b.start >= CFG.minBlockS; }).length;
                if (to <= CFG.earliest) { S.done = true; return; }
                if (found > 0) { return; }
                if (++emptyPages >= CFG.maxEmptyPages) { return; }
                S.status = 'Nothing yet - looking back to ' + fmtDay(to) + '...';
                render();
                return step();
            });
        }

        return step().catch(function (e) {
            S.error = 'Could not load sessions (' + (e && e.message ? e.message : e) + ')';
        }).then(function () {
            S.loading = false;
            S.loaded = true;
            S.status = '';
            render();
        });
    }

    // ---------- UI ----------

    function visibleBlocks() {
        return S.blocks.filter(function (b) { return b.end - b.start >= CFG.minBlockS; });
    }

    function render() {
        if (!ui.list) { return; }
        var blocks = visibleBlocks();
        ui.count.textContent = S.loaded && !S.error ? String(blocks.length) : '';
        ui.list.textContent = '';

        var lastDay = null;
        blocks.forEach(function (b) {
            if (dayKey(b.start) !== lastDay) {
                lastDay = dayKey(b.start);
                var h = document.createElement('div');
                h.className = 'sess-day';
                h.textContent = fmtDay(b.start);
                ui.list.appendChild(h);
            }
            segmentsOf(b).forEach(function (seg) {
                var row = document.createElement('button');
                row.type = 'button';
                row.className = 'sess' + (S.selected === seg.start ? ' on' : '');
                var t = document.createElement('span');
                t.className = 'sess-t';
                t.textContent = fmtTime(seg.start) + ' \u2013 ' + fmtTime(seg.end);
                var d = document.createElement('span');
                d.className = 'sess-d';
                d.textContent = fmtDur(seg.end - seg.start) + (seg.parts > 1 ? '  \u00B7  part ' + seg.part + ' of ' + seg.parts : '');
                row.appendChild(t);
                row.appendChild(d);
                row.addEventListener('click', function () { pick(seg); });
                ui.list.appendChild(row);
            });
        });

        var msg = S.error || S.status;
        if (!msg && S.loaded && blocks.length === 0) {
            msg = S.done ? 'No recorded sessions found.' : 'No sessions in the period searched.';
        }
        ui.status.textContent = msg || (S.loaded && S.oldest ? 'Searched back to ' + fmtDay(S.oldest) : '');
        ui.status.classList.toggle('err', !!S.error);
        ui.more.hidden = S.done || !S.loaded;
        ui.more.disabled = S.loading;
        ui.more.textContent = S.error ? 'Try again' : 'Load older';
    }

    function pick(seg) {
        var st = document.getElementById('starttime');
        var dur = document.getElementById('play_duration');
        var go = document.getElementById('getdatabutton');
        if (!st || !dur || !go) { return; }
        st.value = toLocalInput(new Date(seg.start * 1000));
        var opt = durationOption(dur, seg.end - seg.start);
        if (opt) { dur.value = opt.value; }
        S.selected = seg.start;
        render();
        go.click();
    }

    function setOpen(open) {
        ui.body.hidden = !open;
        ui.toggle.setAttribute('aria-expanded', String(open));
        ui.toggle.classList.toggle('open', open);
        if (open && !S.loaded && !S.loading) { loadMore(); }
    }

    function init() {
        ui.toggle = document.getElementById('sessions-toggle');
        ui.body = document.getElementById('sessions-body');
        ui.list = document.getElementById('sessions-list');
        ui.status = document.getElementById('sessions-status');
        ui.more = document.getElementById('sessions-more');
        ui.count = document.getElementById('sessions-count');
        if (!ui.toggle || !ui.list) { return; }
        ui.toggle.addEventListener('click', function () { setOpen(ui.body.hidden); });
        ui.more.addEventListener('click', loadMore);
    }

    if (typeof document !== 'undefined') {
        if (document.readyState === 'loading') { document.addEventListener('DOMContentLoaded', init); } else { init(); }
    }

    return {
        loadMore: loadMore, mergeBlocks: mergeBlocks, segmentsOf: segmentsOf, durationOption: durationOption,
        fmtDur: fmtDur, _state: S, _cfg: CFG
    };
})();
