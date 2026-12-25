/*
 * auth.js - signing in to the Rally Tracker, and adding the sign-in to every data request.
 * Loaded straight after setglobal.js and rdauth.js, before the page's own scripts.
 *
 *  - Signed in (the usual): the data comes from <rd_api_base>/track/...; every request to it carries the ID token.
 *    Not signed in: straight to the RallyDash sign-in page (auth.rally-tracker.co.uk), then back here.
 *    One sign-in for this site and the account site.
 *  - A public link (?share=<token>): the data comes from <rd_api_base>/public/<token>/..., without signing in, and
 *    shows only the cars of the account that made the link.
 *
 * The page scripts keep using fetch(), jQuery and the *_url settings as before: this file sets the addresses and,
 * for requests to the data service, waits for the sign-in and adds the token.
 */
(function () {
    'use strict';
    var API = String(typeof rd_api_base !== 'undefined' ? rd_api_base : '').replace(/\/+$/, '');
    var share = new URLSearchParams(location.search).get('share');
    var base = share ? API + '/public/' + encodeURIComponent(share) : API + '/track';

    window.rt_share = share || null;
    window.rt_public = !!share;
    history_url = base + '/history';
    live_poll_url = base + '/location?c=1';
    vehicles_url = base + '/vehicles';
    sessions_url = base + '/sessions';

    var token = null;
    var ready;
    if (share) {
        ready = Promise.resolve(true);
    } else {
        ready = RDAuth.init({
            domain: rd_auth_domain, clientId: rd_client_id, key: 'rd_tracker',
            redirect: location.origin + '/'
        }).then(function (ok) {
            if (!ok) {                       // sign-in required: off to the sign-in page, and back to this page after
                RDAuth.signIn(location.pathname + location.search + location.hash);
                return new Promise(function () {});      // nothing more happens on this page
            }
            // the company admin account has no cars of its own: it belongs on the account site's Admin page
            var cl = RDAuth.claims() || {}, gs = cl['cognito:groups'] || [];
            if ((Array.isArray(gs) ? gs : String(gs).split(/[\s,\[\]]+/)).indexOf('admins') >= 0) {
                location.replace(API.replace(/\/api$/, '') + '/#admin');
                return new Promise(function () {});
            }
            return RDAuth.idToken().then(function (t) { token = t; return gate(t); });
        });
        // keep a fresh token for jQuery requests, which can't wait for one
        setInterval(function () { RDAuth.idToken().then(function (t) { if (t) token = t; }); }, 60000);
    }
    window.rt_ready = ready;

    // ---------------------------------------------------------------- no cars yet, or not approved: say so instead
    // of a map that can only show errors. Nothing else on the page starts until this passes.
    function gate(t) {
        return realFetch(API + '/track/vehicles', {headers: {Authorization: 'Bearer ' + t}, cache: 'no-store'}).then(function (res) {
            if (res.status === 401) return true;               // the fetch wrapper signs in again
            return res.json().catch(function () { return {}; }).then(function (j) {
                if (res.status === 403) {
                    blocked('Your account is suspended', 'Contact RallyDash if you think this is a mistake.', null);
                    return new Promise(function () {});
                }
                if (res.ok && Array.isArray(j.vehicles) && !j.vehicles.length) {
                    // no car with Tracking: the map has nothing to show
                    blocked('No services yet selected', 'Add a car to your RallyDash account and purchase associated services.',
                            {hash: '#cars?add', label: 'Add First Car', noAgain: true});
                    return new Promise(function () {});
                }
                return true;                                   // cars to show (or a hiccup: let the page carry on)
            });
        }, function () { return true; });
    }
    function blocked(title, text, go) {           // go: {hash, label} for the account-site button, or null
        var withCars = !!go;
        var account = API.replace(/\/api$/, '') + '/';
        var show = function () {
            var d = document.createElement('div');
            d.id = 'rd-blocked';
            d.setAttribute('role', 'dialog');
            d.style.cssText = 'position:fixed;inset:0;z-index:100000;display:flex;align-items:center;justify-content:center;'
                + 'background:#0b0906;color:#f1e6cf;font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;padding:24px';
            var b = 'display:inline-block;margin:6px;padding:10px 18px;border-radius:10px;font-weight:600;text-decoration:none;cursor:pointer;font-size:15px;';
            d.innerHTML = '<div style="max-width:440px;text-align:center;background:#15110a;border:1px solid #33270f;border-radius:14px;padding:32px 28px">'
                + '<div style="font-size:26px;font-weight:700;margin-bottom:6px"><span>Rally</span><span style="color:#ffb21a">Dash</span></div>'
                + '<h1 style="font-size:20px;margin:18px 0 8px"></h1><p style="color:#a8977a;margin:0 0 20px"></p>'
                + (withCars ? '<a id="rd-b-cars" style="' + b + 'background:#ffb21a;color:#1a1203;border:1px solid #ffb21a"></a>' : '')
                + (go && go.noAgain ? '' : '<button type="button" id="rd-b-again" style="' + b + 'background:#15110a;color:#ffb21a;border:1px solid #ffb21a">Check again</button>')
                + '<button type="button" id="rd-b-out" style="' + b + 'background:transparent;color:#a8977a;border:0;text-decoration:underline">Sign out</button></div>';
            d.querySelector('h1').textContent = title;
            d.querySelector('p').textContent = text;
            document.body.appendChild(d);
            if (withCars) { d.querySelector('#rd-b-cars').href = account + go.hash; d.querySelector('#rd-b-cars').textContent = go.label; }
            if (d.querySelector('#rd-b-again')) d.querySelector('#rd-b-again').onclick = function () { location.reload(); };
            d.querySelector('#rd-b-out').onclick = function () { RDAuth.signOut(); };
        };
        if (document.body) show(); else document.addEventListener('DOMContentLoaded', show);
    }

    function ours(url) { return !share && typeof url === 'string' && url.indexOf(API + '/track') === 0; }

    // ---------------------------------------------------------------- fetch: wait for the sign-in, add the token
    var realFetch = window.fetch.bind(window);
    window.fetch = function (input, init) {
        var url = typeof input === 'string' ? input : (input && input.url) || '';
        if (!ours(url)) return realFetch(input, init);
        return ready.then(function () { return RDAuth.idToken(); }).then(function (t) {
            if (!t) { RDAuth.signIn(location.pathname + location.search + location.hash); return new Promise(function () {}); }
            token = t;
            init = Object.assign({}, init || {});
            var h = new Headers(init.headers || {});
            h.set('Authorization', 'Bearer ' + t);
            init.headers = h;
            return realFetch(input, init).then(function (res) {
                if (res.status === 401) {    // the sign-in ended (signed out elsewhere, or suspended): sign in again
                    RDAuth.forget();
                    RDAuth.signIn(location.pathname + location.search + location.hash);
                }
                return res;
            });
        });
    };

    // ---------------------------------------------------------------- jQuery (the replay's history requests)
    if (window.jQuery && jQuery.ajaxPrefilter) {
        jQuery.ajaxPrefilter(function (opts, orig, xhr) {
            if (ours(opts.url) && token) xhr.setRequestHeader('Authorization', 'Bearer ' + token);
        });
    }

    // ---------------------------------------------------------------- who's signed in, and signing out
    function userBits() {
        var c = share ? null : RDAuth.claims();
        var email = c && c.email ? c.email : '';
        var account = API.replace(/\/api$/, '') + '/';
        var tb = document.getElementById('toolbar');            // the map page
        if (tb && !window.RDNav) {                               // (rdnav.js's Menu has all this, when it's loaded)
            var sep = document.createElement('span');
            sep.className = 'sep';
            sep.setAttribute('aria-hidden', 'true');
            var b = document.createElement('button');
            b.type = 'button';
            b.className = 'tool';
            b.id = 'tool-user';
            b.setAttribute('aria-label', share ? 'Public view' : 'Signed in as ' + email);
            b.setAttribute('data-tip', share ? 'Public view: sign in to see your own cars' : email + ' \u2013 sign out or My cars');
            b.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>';
            b.addEventListener('click', function () { menu(b, email, account); });
            tb.appendChild(sep);
            tb.appendChild(b);
        }
        var head = document.querySelector('.cc-head');           // the Control Centre
        if (head) {
            var s = document.createElement('span');
            s.className = 'cc-user';
            s.style.cssText = 'display:flex;gap:10px;align-items:center;font:600 13px/1.2 system-ui,sans-serif;white-space:nowrap';
            var who = document.createElement('span');
            who.textContent = share ? 'Public view' : email;
            who.style.opacity = '.75';
            s.appendChild(who);
            if (!share) {
                var out = document.createElement('a');
                out.href = '#';
                out.textContent = 'Sign out';
                out.style.color = 'inherit';
                out.addEventListener('click', function (e) { e.preventDefault(); RDAuth.signOut(); });
                s.appendChild(out);
            }
            head.appendChild(s);
        }
    }

    function menu(anchor, email, account) {
        var old = document.getElementById('user-menu');
        if (old) { old.remove(); return; }
        var m = document.createElement('div');
        m.id = 'user-menu';
        var r = anchor.getBoundingClientRect();
        m.style.cssText = 'position:fixed;z-index:2000;left:' + Math.round(r.right + 8) + 'px;top:' + Math.round(r.top) + 'px;' +
            'background:#15181c;color:#e8eaed;border:1px solid #333a42;border-radius:10px;padding:10px 12px;' +
            'font:14px/1.4 system-ui,sans-serif;box-shadow:0 4px 16px rgba(0,0,0,.45);display:flex;flex-direction:column;gap:8px;min-width:200px';
        if (window.matchMedia && window.matchMedia('(max-width: 768px)').matches) {
            m.style.left = '8px'; m.style.top = Math.round(r.bottom + 8) + 'px';
        }
        function link(text, href, fn) {
            var a = document.createElement('a');
            a.textContent = text;
            a.href = href || '#';
            a.style.color = '#ffb21a';
            if (fn) a.addEventListener('click', function (e) { e.preventDefault(); fn(); });
            return a;
        }
        var who = document.createElement('div');
        who.textContent = share ? 'Public view: only this account\u2019s cars' : 'Signed in as ' + email;
        who.style.opacity = '.8';
        m.appendChild(who);
        if (share) {
            m.appendChild(link('Sign in to see your own cars', location.pathname));
        } else {
            m.appendChild(link('My cars, sharing and public link', account + '#cars'));
            m.appendChild(link('Control Centre', 'control.html'));
            m.appendChild(link('Sign out', '#', function () { RDAuth.signOut(); }));
        }
        document.body.appendChild(m);
        setTimeout(function () {
            document.addEventListener('click', function close(e) {
                if (!m.contains(e.target) && e.target !== anchor) { m.remove(); document.removeEventListener('click', close); }
            });
        }, 0);
    }

    ready.then(function () {
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', userBits);
        else userBits();
    });
})();
