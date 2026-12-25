/*!
 * livecam.js - live video overlay for Rally Tracker
 *
 * Plays a WebRTC stream published to MediaMTX, using the WHEP protocol.
 * Replaces the Janus client (janus.js + streaming.js).
 *
 * Config (set in js/setglobal.js, before this file loads):
 *   livecam_base     MediaMTX WebRTC address, e.g. "https://cam.example.com" or "http://1.2.3.4:8889".
 *                    Use "" for the same address as the page (a load balancer sending /cam/ to MediaMTX).
 *                    An https page needs an https address (browsers block http:// from https pages).
 *   livecam_streams  e.g. [{name:"Cam 1", path:"cam"}]
 *   livecam_config   optional overrides, e.g. {stallMs: 8000}
 *
 * Public API: LiveCam.open() / close() / toggle() / select(i) / isOpen()
 * Needs js/drag.js (loaded before this file).
 *
 * Script load order doesn't matter: clicks on the "Watch Live Stream" button are
 * intercepted in the capture phase, so the old startjanus() handler in map.js
 * never runs (you can delete that handler whenever you like).
 */
(function () {
    'use strict';

    var CFG = {
        // configured = livecam_base exists and is not the placeholder. '' is valid: same address as the page.
        configured: (typeof livecam_base !== 'undefined' && livecam_base !== null && String(livecam_base).indexOf('YOUR_') < 0),
        baseUrl: (typeof livecam_base !== 'undefined' && livecam_base !== null ? String(livecam_base) : '').replace(/\/+$/, ''),
        streams: (typeof livecam_streams !== 'undefined' && livecam_streams && livecam_streams.length)
            ? livecam_streams : [{name: 'Cam 1', path: 'cam'}],
        iceServers: (typeof iceServers !== 'undefined' && iceServers)
            ? iceServers : [{urls: 'stun:stun.l.google.com:19302'}],
        gatherMs: 1500,      // max time to wait for ICE candidates before sending the offer
        postTimeoutMs: 8000, // give up on the WHEP request after this long
        retryMinMs: 2000,    // reconnect backoff: starts here...
        retryMaxMs: 10000,   // ...and grows to this
        stallMs: 6000,       // no new video frames for this long => reconnect
        discMs: 5000,        // "disconnected" for this long => reconnect
        mobileQuery: '(max-width: 768px)'
    };
    if (typeof livecam_config !== 'undefined' && livecam_config) {
        for (var k in livecam_config) { CFG[k] = livecam_config[k]; }
    }

    var S = {
        open: false, idx: 0, pc: null, res: null, seq: 0,
        retryTimer: null, discTimer: null, watch: null, retryN: 0,
        lastT: -1, lastMove: 0, kind: 'off', ui: {}
    };

    var ICON = {
        size: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg>',
        full: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>',
        close: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 6l12 12M18 6L6 18"/></svg>'
    };

    // ---------- small helpers ----------

    function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

    function isMobile() {
        return !!(window.matchMedia && window.matchMedia(CFG.mobileQuery).matches);
    }

    function load(key) {
        try { return JSON.parse(localStorage.getItem('lc.' + key)); } catch (e) { return null; }
    }
    function save(key, val) {
        try { localStorage.setItem('lc.' + key, JSON.stringify(val)); } catch (e) { /* private mode etc. */ }
    }

    // dragging / keeping panels on screen comes from js/drag.js
    var clampIntoView = Drag.clampIntoView;
    var makeDraggable = Drag.make;

    function waitForIce(pc, ms) {
        return new Promise(function (resolve) {
            if (pc.iceGatheringState === 'complete') { resolve(); return; }
            var timer = setTimeout(done, ms);
            function check() { if (pc.iceGatheringState === 'complete') { done(); } }
            function done() {
                clearTimeout(timer);
                pc.removeEventListener('icegatheringstatechange', check);
                resolve();
            }
            pc.addEventListener('icegatheringstatechange', check);
        });
    }

    // ---------- UI ----------

    function build() {
        if (S.ui.panel) { return; }
        var p = document.createElement('div');
        p.className = 'lc-panel';
        p.id = 'lc-panel';
        p.hidden = true;
        p.innerHTML =
            '<div class="lc-bar">' +
              '<span class="lc-dot lc-off"></span>' +
              '<span class="lc-title">Camera</span>' +
              '<span class="lc-cams"></span>' +
              '<span class="lc-spacer"></span>' +
              '<button type="button" class="lc-btn lc-size" title="Bigger / smaller" aria-label="Bigger or smaller">' + ICON.size + '</button>' +
              '<button type="button" class="lc-btn lc-full" title="Full screen" aria-label="Full screen">' + ICON.full + '</button>' +
              '<button type="button" class="lc-btn lc-x" title="Close" aria-label="Close">' + ICON.close + '</button>' +
            '</div>' +
            '<div class="lc-body">' +
              '<video playsinline muted autoplay></video>' +
              '<div class="lc-msg"></div>' +
              '<div class="lc-resize" title="Drag to resize"></div>' +
            '</div>';
        document.body.appendChild(p);

        var q = function (sel) { return p.querySelector(sel); };
        var ui = S.ui;
        ui.panel = p;
        ui.bar = q('.lc-bar');
        ui.dot = q('.lc-dot');
        ui.title = q('.lc-title');
        ui.cams = q('.lc-cams');
        ui.video = q('video');
        ui.msg = q('.lc-msg');
        ui.resize = q('.lc-resize');
        ui.video.muted = true; // required for autoplay

        // camera chips (only if there is more than one camera): the car's own (1.35.0), or livecam_streams
        S.idx = Math.max(0, parseInt(load('cam'), 10) || 0);
        if (typeof window.rtLiveCamUrl !== 'function') { S.idx = clamp(S.idx, 0, CFG.streams.length - 1); chips(CFG.streams); }

        q('.lc-x').addEventListener('click', close);
        q('.lc-full').addEventListener('click', fullscreen);
        q('.lc-size').addEventListener('click', toggleBig);
        ui.video.addEventListener('click', tryPlay);
        ui.video.addEventListener('playing', function () { if (S.kind === 'live') { ui.msg.textContent = ''; } });

        makeDraggable(p, ui.bar, function () {
            if (!isMobile()) { save('pos', {x: parseInt(p.style.left, 10) || 0, y: parseInt(p.style.top, 10) || 0}); }
        });
        initResize();
    }

    function initResize() {
        var p = S.ui.panel, rs = S.ui.resize;
        rs.style.touchAction = 'none';
        rs.addEventListener('pointerdown', function (e) {
            e.preventDefault();
            e.stopPropagation();
            try { rs.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
            // anchor by left/top so the panel grows away from its top-left corner
            var r = p.getBoundingClientRect();
            p.style.left = r.left + 'px';
            p.style.top = r.top + 'px';
            p.style.right = 'auto';
            p.style.bottom = 'auto';
            var startX = e.clientX, startW = r.width;

            function move(ev) {
                p.style.width = clamp(startW + (ev.clientX - startX), 200, Math.max(200, window.innerWidth - r.left - 4)) + 'px';
            }
            function up(ev) {
                rs.removeEventListener('pointermove', move);
                rs.removeEventListener('pointerup', up);
                rs.removeEventListener('pointercancel', up);
                try { rs.releasePointerCapture(ev.pointerId); } catch (err) { /* ignore */ }
                clampIntoView(p);
                if (!isMobile()) { save('w', p.offsetWidth); }
            }
            rs.addEventListener('pointermove', move);
            rs.addEventListener('pointerup', up);
            rs.addEventListener('pointercancel', up);
        });
    }

    function chips(list) {
        var ui = S.ui, names = list.map(function (c, i) { return c.name || ('Cam ' + (i + 1)); });
        if (ui.cams.dataset.names === names.join('|')) { updateChips(); return; }
        ui.cams.dataset.names = names.join('|');
        ui.cams.innerHTML = '';
        if (list.length > 1) {
            names.forEach(function (n, i) {
                var b = document.createElement('button');
                b.type = 'button';
                b.className = 'lc-cam';
                b.textContent = n;
                b.addEventListener('click', function () { select(i); });
                ui.cams.appendChild(b);
            });
        }
        updateChips();
    }

    function updateChips() {
        var chips = S.ui.cams ? S.ui.cams.children : [];
        for (var i = 0; i < chips.length; i++) {
            chips[i].classList.toggle('on', i === S.idx);
        }
    }

    function updateButton() {
        var b = document.getElementById('watch');
        if (!b) { return; }
        var label = S.open ? 'Hide live camera' : 'Watch live camera';
        b.classList.toggle('on', S.open);
        b.setAttribute('aria-pressed', String(S.open));
        b.setAttribute('aria-label', label);
        b.setAttribute('data-tip', label);
    }

    function setState(kind, msg) {
        S.kind = kind;
        var u = S.ui;
        if (!u.dot) { return; }
        u.dot.className = 'lc-dot lc-' + kind;
        u.title.textContent = kind === 'live' ? 'LIVE' : (kind === 'wait' ? 'Connecting' : (kind === 'err' ? 'Error' : 'Camera'));
        u.msg.textContent = msg || '';
    }

    function applyPlacement() {
        var p = S.ui.panel;
        p.classList.remove('lc-big');
        p.style.left = p.style.top = p.style.right = p.style.bottom = p.style.width = '';
        if (isMobile()) { return; }
        var w = load('w'), pos = load('pos');
        if (w) { p.style.width = clamp(w, 200, Math.max(200, window.innerWidth - 16)) + 'px'; }
        if (pos && typeof pos.x === 'number') {
            p.style.left = pos.x + 'px';
            p.style.top = pos.y + 'px';
            p.style.right = 'auto';
            clampIntoView(p);
        }
    }

    function toggleBig() {
        var p = S.ui.panel;
        p.style.left = p.style.top = p.style.right = p.style.bottom = p.style.width = '';
        p.classList.toggle('lc-big');
    }

    function fullscreen() {
        var v = S.ui.video;
        if (v.requestFullscreen) { v.requestFullscreen(); }
        else if (v.webkitEnterFullscreen) { v.webkitEnterFullscreen(); }   // iPhone Safari
        else if (v.webkitRequestFullscreen) { v.webkitRequestFullscreen(); }
    }

    function tryPlay() {
        var v = S.ui.video;
        if (!v || !v.srcObject) { return; }
        var p = v.play();
        if (p && p.catch) {
            p.catch(function () { if (S.pc) { setState('live', 'Tap to play'); } });
        }
    }

    // ---------- connection ----------

    function teardown() {
        S.seq++; // invalidates any in-flight async work from the previous attempt
        clearTimeout(S.retryTimer);
        clearTimeout(S.discTimer);
        clearInterval(S.watch);
        S.watch = null;
        if (S.pc) {
            var pc = S.pc;
            S.pc = null;
            pc.ontrack = null;
            pc.onconnectionstatechange = null;
            try { pc.close(); } catch (e) { /* ignore */ }
        }
        if (S.res) {
            var u = S.res;
            S.res = null;
            try { fetch(u, {method: 'DELETE', keepalive: true}).catch(function () { /* ignore */ }); } catch (e) { /* ignore */ }
        }
        if (S.ui.video) { S.ui.video.srcObject = null; }
    }

    function scheduleRetry(msg) {
        if (!S.open) { return; }
        teardown();
        setState('wait', msg);
        var delay = Math.min(CFG.retryMaxMs, CFG.retryMinMs * Math.pow(1.5, S.retryN));
        S.retryN++;
        S.retryTimer = setTimeout(connect, delay);
    }

    function giveUp(msg) {
        teardown();
        setState('err', msg);
    }

    function armWatchdog() {
        clearInterval(S.watch);
        S.lastT = -1;
        S.lastMove = Date.now();
        S.watch = setInterval(function () {
            var v = S.ui.video;
            // hidden tab or autoplay-blocked video isn't a stall
            if (!S.open || !v || document.hidden || v.paused) { S.lastMove = Date.now(); return; }
            if (v.currentTime !== S.lastT) { S.lastT = v.currentTime; S.lastMove = Date.now(); return; }
            if (Date.now() - S.lastMove > CFG.stallMs) { scheduleRetry('Video stalled - reconnecting...'); }
        }, 1000);
    }

    async function connect() {
        teardown();
        if (!S.open) { return; }
        if (!CFG.configured) { setState('err', 'Live video is not configured (set livecam_base in setglobal.js)'); return; }
        // an https page cannot call an http:// server ("mixed content") - say so rather than retrying forever
        if (window.location.protocol === 'https:' && /^http:\/\//i.test(CFG.baseUrl)) {
            console.error('livecam_base (' + CFG.baseUrl + ') is http:// but this page is https://');
            setState('err', 'Blocked: this page is https, so livecam_base must be https:// too (or "" for the same address)');
            return;
        }

        var seq = ++S.seq;
        var url;
        if (typeof window.rtLiveCamUrl === 'function') {
            // 1.34.0: the car being viewed has its own stream; the page asks for a viewing pass for it
            setState('wait', 'Connecting...');
            var info;
            try { info = await window.rtLiveCamUrl(); }
            catch (e) { if (seq !== S.seq) return; setState('err', e && e.message ? e.message : 'No live video for this car'); return; }
            if (seq !== S.seq) return;
            if (!info || !info.url) { setState('err', 'No live video for this car'); return; }
            // 1.35.0: the car's cameras (two, and the Pi's for car "1"): chips to choose, the chosen one watched
            var cams = info.cams && info.cams.length ? info.cams : [{name: 'Camera 1', url: info.url}];
            S.idx = clamp(S.idx, 0, cams.length - 1);
            chips(cams);
            url = CFG.baseUrl + cams[S.idx].url;
        } else {
            var stream = CFG.streams[S.idx];
            url = CFG.baseUrl + '/' + String(stream.path).replace(/^\/+|\/+$/g, '') + '/whep';
        }
        setState('wait', 'Connecting...');

        var pc;
        try {
            pc = new RTCPeerConnection({iceServers: CFG.iceServers, bundlePolicy: 'max-bundle'});
        } catch (e) {
            giveUp('Live video is not available in this browser (WebRTC is off or unsupported)');
            return;
        }
        S.pc = pc;
        pc.addTransceiver('video', {direction: 'recvonly'});

        pc.ontrack = function (e) {
            if (seq !== S.seq) { return; }
            S.ui.video.srcObject = (e.streams && e.streams[0]) || new MediaStream([e.track]);
            tryPlay();
        };
        pc.onconnectionstatechange = function () {
            if (seq !== S.seq) { return; }
            var st = pc.connectionState;
            if (st === 'connected') {
                clearTimeout(S.discTimer);
                S.retryN = 0;
                setState('live', S.ui.video && S.ui.video.paused && S.ui.video.srcObject ? 'Tap to play' : '');
                armWatchdog();
            } else if (st === 'disconnected') {
                setState('wait', 'Signal lost...');
                clearTimeout(S.discTimer);
                S.discTimer = setTimeout(function () {
                    if (seq === S.seq) { scheduleRetry('Reconnecting...'); }
                }, CFG.discMs);
            } else if (st === 'failed' || st === 'closed') {
                scheduleRetry('Connection lost - reconnecting...');
            }
        };

        try {
            await pc.setLocalDescription(await pc.createOffer());
            await waitForIce(pc, CFG.gatherMs);
            if (seq !== S.seq) { return; }

            var ctl = new AbortController();
            var timer = setTimeout(function () { ctl.abort(); }, CFG.postTimeoutMs);
            var res;
            try {
                res = await fetch(url, {
                    method: 'POST',
                    headers: {'Content-Type': 'application/sdp'},
                    body: pc.localDescription.sdp,
                    signal: ctl.signal
                });
            } finally {
                clearTimeout(timer);
            }
            if (seq !== S.seq) { return; }

            if (res.status === 404) { scheduleRetry('Camera offline - waiting for it...'); return; }
            if (res.status === 401 || res.status === 403) { giveUp('Not authorised to view this camera'); return; }
            if (!res.ok) { scheduleRetry('Video server error (' + res.status + ') - retrying...'); return; }

            var loc = res.headers.get('Location');
            // url may be relative (same-address setup), so resolve against the page first
            if (loc) { S.res = new URL(loc, new URL(url, window.location.href).href).href; }
            var answer = await res.text();
            if (seq !== S.seq) { return; }
            await pc.setRemoteDescription({type: 'answer', sdp: answer});
        } catch (err) {
            if (seq !== S.seq) { return; }
            scheduleRetry(navigator.onLine === false ? 'No network - waiting...' : 'Cannot reach video server - retrying...');
        }
    }

    // ---------- public actions ----------

    function open() {
        build();
        S.open = true;
        S.ui.panel.hidden = false;
        applyPlacement();
        updateButton();
        S.retryN = 0;
        connect();
    }

    function close() {
        S.open = false;
        teardown();
        if (S.ui.panel) { S.ui.panel.hidden = true; }
        setState('off', '');
        updateButton();
    }

    function toggle() { if (S.open) { close(); } else { open(); } }

    function select(i) {
        build();
        S.idx = Math.max(0, i);
        if (typeof window.rtLiveCamUrl !== 'function') { S.idx = clamp(S.idx, 0, CFG.streams.length - 1); }
        save('cam', S.idx);
        updateChips();
        if (S.open) { S.retryN = 0; connect(); }
    }

    // ---------- page wiring ----------

    function init() {
        // The existing "Watch Live Stream" button used to call startjanus().
        // Catch the click first (capture phase) so only LiveCam handles it.
        document.addEventListener('click', function (e) {
            var b = e.target && e.target.closest ? e.target.closest('#watch') : null;
            if (!b) { return; }
            e.preventDefault();
            e.stopPropagation();
            toggle();
        }, true);

        // Replay-from-file player: give it a drag handle and keep it on screen.
        var vp = document.getElementById('videoplayer');
        if (vp) {
            var grab = document.createElement('div');
            grab.className = 'lc-grab';
            grab.textContent = 'Video file';
            vp.insertBefore(grab, vp.firstChild);
            makeDraggable(vp, grab);
            var vc = document.getElementById('videocheck');
            if (vc) {
                vc.addEventListener('click', function () {
                    setTimeout(function () {
                        if (window.getComputedStyle(vp).display !== 'none' && !isMobile()) { clampIntoView(vp, true); }
                    }, 0);
                });
            }
        }

        // Coming back to the tab / network returning: reconnect straight away.
        function wake() {
            if (!S.open) { return; }
            var st = S.pc && S.pc.connectionState;
            if (st !== 'connected') { S.retryN = 0; connect(); } else { tryPlay(); }
        }
        document.addEventListener('visibilitychange', function () { if (!document.hidden) { wake(); } });
        window.addEventListener('online', wake);

        // Rotation / resize / crossing the phone breakpoint
        window.addEventListener('resize', function () {
            if (S.ui.panel && !S.ui.panel.hidden) { clampIntoView(S.ui.panel); }
        });
        if (window.matchMedia) {
            var mq = window.matchMedia(CFG.mobileQuery);
            var onMq = function () { if (S.ui.panel && !S.ui.panel.hidden) { applyPlacement(); } };
            if (mq.addEventListener) { mq.addEventListener('change', onMq); } else if (mq.addListener) { mq.addListener(onMq); }
        }
    }

    window.LiveCam = {
        open: open, close: close, toggle: toggle, select: select,
        isOpen: function () { return S.open; },
        _state: S, _cfg: CFG   // exposed for debugging
    };

    if (document.readyState === 'loading') { document.addEventListener('DOMContentLoaded', init); } else { init(); }
})();
