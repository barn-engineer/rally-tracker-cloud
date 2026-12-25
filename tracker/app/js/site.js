/*
 * site.js (1.41.0) - the marketing pages at the root of rally-tracker.co.uk: Sign in and Sign up, and the
 * hand-over for the map, which moved to /map/.
 *  - Sign-in comes back to "/" (the address the sign-in page knows), so this page finishes it and goes on to where
 *    it started: the map, usually (RDAuth does that).
 *  - Old links to the map (shared links, replays: /?share=..., /?v=..., /?from=...) go on to /map/ with the same
 *    settings.
 *  - Signed in: the header offers the map, the account and signing out instead of Sign in / Sign up.
 *  - 1.44.0: Sign in lands on the Control Centre if the account has Rally control, otherwise on the live map (which
 *    shows all the account's cars). Signed in, the header's main button is the Control Centre for those accounts.
 * Buttons: [data-signin], [data-signup], [data-signout]; shown only signed in: [data-in]; only signed out: [data-out].
 */
(function () {
    'use strict';
    var q = new URLSearchParams(location.search);
    var back = q.get('code') || q.get('error');
    if (!back && location.search.length > 1 && location.pathname === '/') {
        location.replace('/map/' + location.search + location.hash);
        return;
    }
    // back from the sign-in page: nothing to see until it's decided where to go
    if (back) document.documentElement.style.visibility = 'hidden';
    var ACCOUNT = String(typeof rd_api_base !== 'undefined' ? rd_api_base : 'https://account.rally-tracker.co.uk/api')
        .replace(/\/+$/, '').replace(/\/api$/, '') + '/';

    var API = String(typeof rd_api_base !== 'undefined' ? rd_api_base : 'https://account.rally-tracker.co.uk/api').replace(/\/+$/, '');
    var ON = {active: 1, cancelled: 1, grace: 1, free: 1};

    /** Whether the account has Rally control (the Control Centre): from its services, as the map's menu reads them. */
    function hasControl() {
        return RDAuth.idToken().then(function (t) {
            if (!t) return false;
            return fetch(API + '/shop', {headers: {Authorization: 'Bearer ' + t}, cache: 'no-store'})
                .then(function (r) { return r.ok ? r.json() : null; })
                .then(function (j) {
                    var c = j && j.account && j.account.services ? j.account.services.control : null;
                    return !!(j && (j.free || (c && ON[c.state])));
                });
        }).catch(function () { return false; });
    }

    function all(sel, fn) { Array.prototype.forEach.call(document.querySelectorAll(sel), fn); }
    function show(signedIn) {
        all('[data-in]', function (e) { e.hidden = !signedIn; });
        all('[data-out]', function (e) { e.hidden = signedIn; });
    }
    all('[data-account]', function (a) { a.href = ACCOUNT; });

    var ready = (typeof RDAuth === 'undefined' || typeof rd_client_id === 'undefined')
        ? Promise.resolve(false)
        : RDAuth.init({domain: rd_auth_domain, clientId: rd_client_id, key: 'rd_tracker', redirect: location.origin + '/'})
            .catch(function (e) { console.warn('sign-in:', e); return false; });

    document.addEventListener('click', function (e) {
        var b = e.target.closest('[data-signin],[data-signup],[data-signout]');
        if (!b) return;
        e.preventDefault();
        ready.then(function () {
            // back here first ("#go"), to choose: the Control Centre or the map
            if (b.hasAttribute('data-signin')) RDAuth.signIn('/#go');
            // a new account starts on the account site: add the car, choose its services
            else if (b.hasAttribute('data-signup')) RDAuth.signUp(ACCOUNT + '#cars');
            else RDAuth.signOut();
        });
    });
    ready.then(function (ok) {
        if (ok && location.hash === '#go') {
            return hasControl().then(function (ctl) { location.replace(ctl ? '/control.html' : '/map/'); });
        }
        if (location.hash === '#go') history.replaceState(null, '', '/');      // sign-in didn't finish: just the page
        document.documentElement.style.visibility = '';
        show(ok);
        // signed in with Rally control: the Control Centre is the main button, the map next to it
        if (ok) hasControl().then(function (ctl) {
            if (!ctl) return;
            all('a.btn[href="/map/"][data-in]', function (a) { a.href = '/control.html'; a.textContent = 'Open the Control Centre'; });
            all('header [data-in] a.btn[href="/map/"]', function (a) {
                a.href = '/control.html'; a.textContent = 'Control Centre';
                var m = document.createElement('a');
                m.href = '/map/'; m.textContent = 'Live map';
                m.style.cssText = 'color: #d9cbb0; text-decoration: none; font-size: 15px; font-weight: 500';
                a.parentNode.insertBefore(m, a);
            });
        });
    });
    window.RDSiteReady = ready;     // the Contact us page fills in the email when signed in
})();
