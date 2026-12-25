/*
 * rdnav.js - the RallyDash menu on the Rally Tracker's pages (the map and the Control Centre).
 *
 * A clearly labelled Menu button opens a side panel with everything a signed-in customer has: the live map, the
 * Control Centre (or how to get it), each of their cars with its services, the services and apps to download,
 * the basket, their account, and signing out. The account site's pages open in the same tab.
 * The first time it's shown, a hint points at the Menu button. A public link (?share=) shows the tracking only: no Menu.
 *
 * Loaded after auth.js (it needs RDAuth, rt_ready and rt_public).
 */
(function () {
    'use strict';
    var API = String(typeof rd_api_base !== 'undefined' ? rd_api_base : '').replace(/\/+$/, '');
    var ACCOUNT = API.replace(/\/api$/, '') + '/';
    var HINT_KEY = 'rdnav.hinted';
    var ON = {active: 1, cancelled: 1, grace: 1, free: 1};
    var here = /control\.html$/.test(location.pathname) ? 'control' : /manage\.html$/.test(location.pathname) ? 'manage' : 'map';
    var shop = null, email = '';
    window.RDNav = {open: function () { open(); }};

    var CSS = ''
        + '#rdnav-btn{display:flex;align-items:center;gap:7px;height:40px;padding:0 12px 0 10px;border:0;border-radius:10px;'
        + 'background:#ffb21a;color:#1a1203;font:700 14px/1 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;cursor:pointer;'
        + 'box-shadow:0 4px 18px rgba(0,0,0,.4);white-space:nowrap}'
        + '#rdnav-btn svg{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:2.2;stroke-linecap:round}'
        + '#rdnav-btn:focus-visible{outline:2px solid #fff;outline-offset:2px}'
        // on the map: the first, amber, button of the toolbar, with MENU under its icon
        + '#toolbar #rdnav-btn{flex-direction:column;justify-content:center;gap:2px;width:40px;height:48px;padding:0;font-size:9px;'
        + 'letter-spacing:.06em;box-shadow:none}'
        + '#toolbar #rdnav-btn svg{width:20px;height:20px}'
        + '@media (max-width:768px){#toolbar #rdnav-btn{flex:1.25 1 0;max-width:50px;width:auto;height:42px;font-size:9px;letter-spacing:.02em}#rdnav-sep{display:none}}'
        + '#rdnav-veil{position:fixed;inset:0;z-index:3000;background:rgba(0,0,0,.45)}'
        + '#rdnav{position:fixed;z-index:3001;top:0;bottom:0;left:0;width:min(340px,88vw);overflow:auto;background:#0f0c07;color:#f1e6cf;'
        + 'border-right:1px solid #33270f;box-shadow:4px 0 24px rgba(0,0,0,.5);font:15px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;'
        + 'padding:calc(env(safe-area-inset-top,0px) + 16px) 18px calc(env(safe-area-inset-bottom,0px) + 24px)}'
        + '#rdnav .rn-top{display:flex;align-items:center;justify-content:space-between;margin-bottom:2px}'
        + '#rdnav .rn-brand{font-size:22px;font-weight:700}#rdnav .rn-brand span{color:#ffb21a}'
        + '#rdnav .rn-x{background:none;border:0;color:#a8977a;font-size:26px;line-height:1;cursor:pointer;padding:4px 6px}'
        + '#rdnav .rn-who{color:#a8977a;font-size:13px;overflow-wrap:anywhere}'
        + '#rdnav h2{font-size:12px;letter-spacing:.09em;text-transform:uppercase;color:#a8977a;margin:20px 0 6px;font-weight:700}'
        + '#rdnav a.rn-i{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 12px;margin:3px 0;border-radius:10px;'
        + 'background:#17120a;border:1px solid #2a2010;color:#f1e6cf;text-decoration:none;font-weight:600}'
        + '#rdnav a.rn-i:hover,#rdnav a.rn-i:focus-visible{border-color:#ffb21a;outline:none}'
        + '#rdnav a.rn-i.here{border-color:#ffb21a;background:#231a0b}'
        + '#rdnav .rn-s{display:block;font-weight:400;color:#a8977a;font-size:13px;margin-top:1px}'
        + '#rdnav .rn-tag{flex:none;font-size:12px;font-weight:700;padding:2px 8px;border-radius:999px;background:#2a2010;color:#a8977a}'
        + '#rdnav .rn-tag.ok{background:#173d22;color:#7ee29a}#rdnav .rn-tag.warn{background:#4a3708;color:#ffd36b}'
        + '#rdnav .rn-tag.add{background:#ffb21a;color:#1a1203}'
        + '#rdnav .rn-chips{display:flex;flex-wrap:wrap;gap:4px;margin-top:5px}'
        + '#rdnav .rn-chip{font-size:11px;font-weight:600;padding:1px 7px;border-radius:999px;background:#2a2010;color:#a8977a}'
        + '#rdnav .rn-chip.on{background:#3a2c0c;color:#ffcf6a}#rdnav .rn-chip.grace{background:#4a3708;color:#ffd36b}'
        + '#rdnav .rn-note{color:#a8977a;font-size:13px;margin:6px 2px}'
        + '#rdnav-hint{position:fixed;z-index:1100;max-width:260px;background:#ffb21a;color:#1a1203;border-radius:10px;padding:10px 12px;'
        + 'font:600 13px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;box-shadow:0 6px 20px rgba(0,0,0,.45)}'
        + '#rdnav-hint button{margin-top:6px;background:#1a1203;color:#ffb21a;border:0;border-radius:7px;padding:5px 10px;font:inherit;cursor:pointer}';

    function el(tag, attrs, kids) {
        var e = document.createElement(tag);
        Object.keys(attrs || {}).forEach(function (k) {
            if (attrs[k] === null || attrs[k] === undefined || attrs[k] === false) return;
            if (k === 'text') e.textContent = attrs[k];
            else if (k === 'class') e.className = attrs[k];
            else if (k === 'onclick') e.addEventListener('click', attrs[k]);
            else e.setAttribute(k, attrs[k]);
        });
        (kids || []).forEach(function (c) { if (c) e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
        return e;
    }

    /** One row: a title, a line under it, and a tag on the right. */
    function item(title, sub, href, tag, opts) {
        opts = opts || {};
        var a = el('a', {class: 'rn-i' + (opts.here ? ' here' : ''), href: href, 'aria-current': opts.here ? 'page' : null,
                         onclick: opts.onclick || null}, [
            el('span', {}, [el('span', {text: title}), sub ? el('span', {class: 'rn-s', text: sub}) : null, opts.extra || null]),
            tag ? el('span', {class: 'rn-tag ' + (tag[1] || ''), text: tag[0]}) : null
        ]);
        return a;
    }

    function state(x) { return x && x.state; }

    function build() {
        var p = el('nav', {id: 'rdnav', 'aria-label': 'RallyDash menu', tabindex: '-1'});
        p.appendChild(el('div', {class: 'rn-top'}, [
            el('div', {class: 'rn-brand'}, ['Rally', el('span', {text: 'Dash'})]),
            el('button', {type: 'button', class: 'rn-x', 'aria-label': 'Close the menu', text: '\u00d7', onclick: close})
        ]));

        if (window.rt_public) {
            p.appendChild(el('div', {class: 'rn-who', text: 'Public view: only the cars of the account that shared this link'}));
            p.appendChild(el('h2', {text: 'Your own cars'}));
            p.appendChild(item('Sign in', 'See your own cars, services and account', location.pathname));
            p.appendChild(item('Create an account', 'On the RallyDash account site', ACCOUNT));
            return p;
        }
        p.appendChild(el('div', {class: 'rn-who', text: email ? 'Signed in as ' + email : ''}));

        // ---- tracking
        var ctl = shop && shop.account && shop.account.services ? shop.account.services.control : null;
        var ctlOn = shop ? !!(shop.free || ON[state(ctl)]) : null;
        p.appendChild(el('h2', {text: 'Tracking'}));
        // the map shows cars with Tracking: without it, the way to add it
        var mapOn = shop ? !!(shop.free || (shop.cars || []).some(function (car) {
            return ON[state((car.services || {}).tracking)];
        })) : null;
        if (mapOn === false) {
            p.appendChild(item('Live map', 'Where your cars are and replays. Comes with Tracking', ACCOUNT + '#services',
                               ['Add', 'add']));
        } else {
            p.appendChild(item('Live map', 'Where your cars are, replays and video', '/map/', null,
                               {here: here === 'map', onclick: here === 'map' ? function (e) { e.preventDefault(); close(); } : null}));
        }
        if (ctlOn === false) {
            p.appendChild(item('Control Centre', 'Every car on one screen, live. Comes with Rally control', ACCOUNT + '#services',
                               ['Add', 'add']));
        } else {
            p.appendChild(item('Control Centre', 'Every car on one screen, live, for rally control', 'control.html',
                               state(ctl) === 'grace' ? ['Payment due', 'warn'] : null, {here: here === 'control'}));
        }

        // managing a car's controller from anywhere (1.29.0)
        var reg = shop && shop.cars ? shop.cars.filter(function (car) { return car.registered; }) : [];
        if (reg.length) p.appendChild(item('Manage controller', 'Its status, settings, set-up, apps and stage list, from anywhere',
                                           'manage.html?car=' + encodeURIComponent(reg[0].vehicle_id), null, {here: here === 'manage'}));

        // 1.32.0: cars, services, billing and the account are on the account site: one way there
        p.appendChild(el('h2', {text: 'Account'}));
        p.appendChild(item('Your RallyDash account', 'Your cars, services, billing and sign-in', ACCOUNT + '#cars'));
        p.appendChild(item('Sign out', null, '#', null, {onclick: function (e) { e.preventDefault(); RDAuth.signOut(); }}));
        return p;
    }

    var veil = null, panel = null, btn = null, lastFocus = null;

    function open() {
        hint(false);
        if (panel) return;
        lastFocus = document.activeElement;
        veil = el('div', {id: 'rdnav-veil', onclick: close});
        panel = build();
        document.body.appendChild(veil);
        document.body.appendChild(panel);
        btn.setAttribute('aria-expanded', 'true');
        panel.focus();
        if (!shop && !window.rt_public) load().then(function () { if (panel) { var f = panel.contains(document.activeElement); var n = build(); panel.replaceWith(n); panel = n; if (f) panel.focus(); } });
    }

    function close() {
        if (!panel) return;
        panel.remove(); veil.remove();
        panel = veil = null;
        btn.setAttribute('aria-expanded', 'false');
        if (lastFocus && lastFocus.focus) lastFocus.focus();
    }

    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && panel) close(); });

    /** The customer's cars and services (the account site's own data). Best effort: the menu works without it. */
    function load() {
        if (window.rt_public) return Promise.resolve();
        return RDAuth.idToken().then(function (t) {
            if (!t) return;
            return fetch(API + '/shop', {headers: {Authorization: 'Bearer ' + t}, cache: 'no-store'})
                .then(function (r) { return r.ok ? r.json() : null; })
                .then(function (j) { if (j) shop = j; });
        }).catch(function () { /* the menu without the details */ });
    }

    // ---------------------------------------------------------------- the button, and the first-time hint
    function hint(show) {
        var old = document.getElementById('rdnav-hint');
        if (old) old.remove();
        if (!show) { try { localStorage.setItem(HINT_KEY, '1'); } catch (e) { /* private mode */ } return; }
        var r = btn.getBoundingClientRect();
        var h = el('div', {id: 'rdnav-hint', role: 'note'}, [
            el('div', {text: 'The live map, Control Centre and your controllers are in the Menu.'}),
            el('button', {type: 'button', text: 'Got it', onclick: function () { hint(false); }})
        ]);
        // beside the button on the map's toolbar (desktop), under it otherwise
        var side = btn.parentNode && btn.parentNode.id === 'toolbar' && !(window.matchMedia && matchMedia('(max-width: 768px)').matches);
        h.style.left = Math.max(8, Math.round(side ? r.right + 14 : r.left)) + 'px';
        h.style.top = Math.round(side ? r.top : r.bottom + 10) + 'px';
        document.body.appendChild(h);
    }

    function start() {
        var s = document.createElement('style');
        s.textContent = CSS;
        document.head.appendChild(s);
        email = window.rt_public ? '' : ((RDAuth.claims() || {}).email || '');
        btn = el('button', {type: 'button', id: 'rdnav-btn', 'aria-haspopup': 'true', 'aria-expanded': 'false',
                            'aria-controls': 'rdnav', title: 'The live map, Control Centre and your controllers', onclick: open}, []);
        btn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16"/></svg>';
        btn.appendChild(document.createTextNode('Menu'));
        var head = document.querySelector('.cc-head'), tb = document.getElementById('toolbar');
        if (head) head.insertBefore(btn, head.firstChild);           // the Control Centre: first in its header
        else if (tb) {                                               // the map: first in the toolbar
            tb.insertBefore(el('span', {class: 'sep', id: 'rdnav-sep', 'aria-hidden': 'true'}), tb.firstChild);
            tb.insertBefore(btn, tb.firstChild);
        } else document.body.appendChild(btn);
        var hinted = false;
        try { hinted = localStorage.getItem(HINT_KEY) === '1'; } catch (e) { /* show it */ }
        if (!hinted && !window.rt_public) setTimeout(function () { hint(true); }, 800);
        load();
    }

    if (window.rt_public) return;          // a public link: the tracking only, no menu
    (window.rt_ready || Promise.resolve()).then(function () {
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
        else start();
    });
})();
