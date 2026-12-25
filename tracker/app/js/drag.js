/*!
 * drag.js - shared "drag a floating panel by its handle" helper.
 * Pointer events, so the same code works with a mouse and with a finger.
 * Used by ui.js (replay panel) and livecam.js (live video + video-file player).
 *
 *   Drag.make(panel, handle, onEnd, enabled)
 *       onEnd    optional, called when the drag finishes (e.g. to save the position)
 *       enabled  optional function; return false to switch dragging off (e.g. on phones)
 *   Drag.clampIntoView(panel, force)
 *       pulls a panel back on screen. Only acts if the panel has been positioned by
 *       dragging (inline left set) unless force is true.
 */
var Drag = (function () {
    'use strict';

    function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

    function clampIntoView(el, force) {
        if (!force && !el.style.left) { return; }
        var r = el.getBoundingClientRect();
        el.style.left = clamp(r.left, 0, Math.max(0, window.innerWidth - r.width)) + 'px';
        el.style.top = clamp(r.top, 0, Math.max(0, window.innerHeight - r.height)) + 'px';
        el.style.right = 'auto';
        el.style.bottom = 'auto';
    }

    function make(el, handle, onEnd, enabled) {
        handle.style.touchAction = 'none';
        handle.addEventListener('pointerdown', function (e) {
            if (e.button !== undefined && e.button !== 0) { return; }
            if (enabled && !enabled()) { return; }
            if (e.target.closest && e.target.closest('button, a, input, select')) { return; }

            var r = el.getBoundingClientRect();
            var ox = e.clientX - r.left, oy = e.clientY - r.top;
            try { handle.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }

            function move(ev) {
                el.style.left = clamp(ev.clientX - ox, 0, Math.max(0, window.innerWidth - el.offsetWidth)) + 'px';
                el.style.top = clamp(ev.clientY - oy, 0, Math.max(0, window.innerHeight - el.offsetHeight)) + 'px';
                el.style.right = 'auto';
                el.style.bottom = 'auto';
            }
            function up(ev) {
                handle.removeEventListener('pointermove', move);
                handle.removeEventListener('pointerup', up);
                handle.removeEventListener('pointercancel', up);
                try { handle.releasePointerCapture(ev.pointerId); } catch (err) { /* ignore */ }
                if (onEnd) { onEnd(); }
            }
            handle.addEventListener('pointermove', move);
            handle.addEventListener('pointerup', up);
            handle.addEventListener('pointercancel', up);
            e.preventDefault();
        });
    }

    return {make: make, clampIntoView: clampIntoView, clamp: clamp};
})();
