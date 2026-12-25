/*!
 * ui.js - page behaviour for Rally Tracker:
 *   - dashboard collapse / expand (toolbar button, or tap the dashboard header); starts closed
 *   - the replay panel: drag it by its header, remembers where you put it, close button,
 *     and a minimise button that shrinks it to a slim bar while the replay keeps running
 *   - sensible default for the replay start time
 * Needs js/drag.js (loaded before this file).
 */
(function () {
    'use strict';
    var PHONE = '(max-width: 768px)';
    var POS_KEY = 'ui.replay.pos';
    var MIN_KEY = 'ui.replay.min';

    function pad(n) { return (n < 10 ? '0' : '') + n; }
    function toLocalInput(d) {
        return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
            'T' + pad(d.getHours()) + ':' + pad(d.getMinutes());
    }
    function loadPos() { try { return JSON.parse(localStorage.getItem(POS_KEY)); } catch (e) { return null; } }
    function savePos(p) { try { localStorage.setItem(POS_KEY, JSON.stringify(p)); } catch (e) { /* private mode etc. */ } }
    function loadMin() { try { return localStorage.getItem(MIN_KEY) === '1'; } catch (e) { return false; } }
    function saveMin(v) { try { localStorage.setItem(MIN_KEY, v ? '1' : '0'); } catch (e) { /* ignore */ } }
    // true once a replay has been loaded (replay_data is a global set by map.js)
    function hasReplayData() { return typeof replay_data !== 'undefined' && !!replay_data && !!replay_data.Items && replay_data.Items.length > 0; }

    function init() {
        var mq = window.matchMedia ? window.matchMedia(PHONE) : {matches: false};
        var isPhone = function () { return mq.matches; };

        // ---------- dashboard ----------
        var dash = document.getElementById('dash');
        var handle = document.getElementById('dash-handle');
        var toolBtn = document.getElementById('tool-dash');

        function setCollapsed(c) {
            if (!dash) { return; }
            dash.classList.toggle('collapsed', c);
            handle.setAttribute('aria-expanded', String(!c));
            document.body.classList.toggle('sheet-open', !c);
            if (toolBtn) {
                toolBtn.classList.toggle('on', !c);
                toolBtn.setAttribute('aria-pressed', String(!c));
            }
        }
        function toggle() { setCollapsed(!dash.classList.contains('collapsed')); }

        // The dashboard starts closed everywhere (the summary strip still shows the key numbers).
        // To start open on a computer, add  var DASH_START_OPEN = true;  to setglobal.js. Phones always start closed.
        var startOpen = (typeof DASH_START_OPEN !== 'undefined') && !!DASH_START_OPEN;
        var defaultCollapsed = function () { return isPhone() || !startOpen; };

        if (dash && handle) {
            setCollapsed(defaultCollapsed());
            handle.addEventListener('click', toggle);
            handle.addEventListener('keydown', function (e) {
                if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); }
            });
            if (toolBtn) { toolBtn.addEventListener('click', toggle); }

            // tapping the map folds the sheet away on phones
            var map = document.getElementById('map');
            if (map) {
                map.addEventListener('pointerdown', function () {
                    if (isPhone() && !dash.classList.contains('collapsed')) { setCollapsed(true); }
                });
            }
            if (mq.addEventListener) {
                mq.addEventListener('change', function () { setCollapsed(defaultCollapsed()); });
            }
        }

        // ---------- replay panel ----------
        var rp = document.getElementById('replaycontrols');
        var grab = document.getElementById('replay-grab');
        var closeBtn = document.getElementById('replay-close');

        if (rp && grab && typeof Drag !== 'undefined') {
            // restore last position (desktop only; phones dock it above the dashboard)
            var pos = loadPos();
            if (pos && typeof pos.x === 'number' && !isPhone()) {
                rp.style.left = pos.x + 'px';
                rp.style.top = pos.y + 'px';
                rp.style.right = 'auto';
                rp.style.bottom = 'auto';
            }
            Drag.make(rp, grab, function () {
                if (!isPhone()) { savePos({x: parseInt(rp.style.left, 10) || 0, y: parseInt(rp.style.top, 10) || 0}); }
            }, function () { return !isPhone(); });

            var keepOnScreen = function () {
                if (!isPhone() && window.getComputedStyle(rp).display !== 'none') { Drag.clampIntoView(rp); }
            };
            window.addEventListener('resize', keepOnScreen);

            // ---- minimise: collapse to the header bar; the replay itself is untouched and keeps running ----
            var minBtn = document.getElementById('replay-min');
            var miniPlay = document.getElementById('replay-mini-play');
            var miniPause = document.getElementById('replay-mini-pause');
            var prog = document.getElementById('replay-prog');
            var slider = document.getElementById('replay-slider');
            var poll = null;

            var updateMini = function () {
                var data = hasReplayData();
                if (miniPlay) { miniPlay.hidden = !data; }
                if (miniPause) { miniPause.hidden = !data; }
                if (prog && slider) {
                    var lo = Number(slider.min) || 0, hi = Number(slider.max) || 0, v = Number(slider.value) || 0;
                    prog.style.width = (hi > lo ? Math.max(0, Math.min(100, (v - lo) / (hi - lo) * 100)) : 0) + '%';
                }
            };
            var setMin = function (m) {
                rp.classList.toggle('min', m);
                if (minBtn) {
                    var label = m ? 'Show replay controls' : 'Minimise replay controls';
                    minBtn.setAttribute('aria-expanded', String(!m));
                    minBtn.setAttribute('aria-label', label);
                    minBtn.title = label;
                }
                saveMin(m);
                if (poll) { clearInterval(poll); poll = null; }
                if (m) { updateMini(); poll = setInterval(updateMini, 250); }   // only runs while minimised
                setTimeout(keepOnScreen, 0);
            };
            if (minBtn) { minBtn.addEventListener('click', function () { setMin(!rp.classList.contains('min')); }); }
            // the mini buttons press the real ones, so there is only one play/pause behaviour
            if (miniPlay) { miniPlay.addEventListener('click', function () { if (hasReplayData()) { document.getElementById('playbutton').click(); } }); }
            if (miniPause) { miniPause.addEventListener('click', function () { if (hasReplayData()) { document.getElementById('replay_pause').click(); } }); }
            if (loadMin()) { setMin(true); }

            var rc = document.getElementById('replaycheck');
            if (rc) {
                rc.addEventListener('click', function () {
                    // switching Replay on with nothing loaded yet: you need the full panel to pick a time
                    if (rc.checked && !hasReplayData() && rp.classList.contains('min')) { setMin(false); }
                    setTimeout(keepOnScreen, 0);
                });
            }
        }
        if (closeBtn) {
            closeBtn.addEventListener('click', function () {
                var rc = document.getElementById('replaycheck');
                if (rc && rc.checked) { rc.click(); }     // same path as switching it off in the toolbar
            });
        }

        // replay start time defaults to one hour ago (local time)
        var st = document.getElementById('starttime');
        if (st && !st.value) { st.value = toLocalInput(new Date(Date.now() - 3600 * 1000)); }
    }

    if (document.readyState === 'loading') { document.addEventListener('DOMContentLoaded', init); } else { init(); }
})();
