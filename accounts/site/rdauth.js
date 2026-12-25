/*
 * rdauth.js - signing in with the RallyDash sign-in page (auth.rally-tracker.co.uk, Amazon Cognito managed login).
 * Shared by the account site and the Rally Tracker (each has a copy). OAuth 2 authorisation code with PKCE: the
 * password is only ever typed on the sign-in page; this page gets tokens, kept in this tab's sessionStorage.
 * One sign-in serves both sites: the sign-in page remembers you, so the other site signs in without asking.
 *
 *   RDAuth.init({domain, clientId, redirect, scope?, key?})   -> Promise: true when signed in (handles ?code=...)
 *   RDAuth.signIn(returnTo?)   RDAuth.signUp(returnTo?)   RDAuth.signOut()
 *   RDAuth.idToken()           -> Promise: a fresh ID token (renewed when needed), or null
 *   RDAuth.accessToken()       -> Promise: a fresh access token, or null
 *   RDAuth.claims()            -> what the ID token says about you ({email, sub, 'cognito:groups', ...})
 */
(function () {
    'use strict';
    var C = null;

    function base() { return /^https?:\/\//.test(C.domain) ? C.domain.replace(/\/+$/, '') : 'https://' + C.domain; }
    function store() { try { return window.sessionStorage; } catch (e) { return null; } }
    function get(k) { var s = store(); try { return s ? JSON.parse(s.getItem(k) || 'null') : null; } catch (e) { return null; } }
    function put(k, v) { var s = store(); try { if (s) { if (v === null) s.removeItem(k); else s.setItem(k, JSON.stringify(v)); } } catch (e) {} }

    function b64url(bytes) {
        var s = '';
        for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
        return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    }
    function random(n) { var a = new Uint8Array(n); crypto.getRandomValues(a); return b64url(a); }
    async function challenge(verifier) {
        var d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
        return b64url(new Uint8Array(d));
    }
    function claimsOf(token) {
        try {
            var p = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
            p += '==='.slice((p.length + 3) % 4);
            return JSON.parse(decodeURIComponent(escape(atob(p))));
        } catch (e) { return {}; }
    }

    async function tokenCall(params) {
        var body = new URLSearchParams(params);
        body.set('client_id', C.clientId);
        var r = await fetch(base() + '/oauth2/token', {
            method: 'POST', headers: {'Content-Type': 'application/x-www-form-urlencoded'}, body: body.toString()
        });
        var j = await r.json().catch(function () { return {}; });
        if (!r.ok) throw new Error(j.error_description || j.error || ('sign-in failed (' + r.status + ')'));
        return j;
    }

    function keep(j) {
        var old = get(C.key) || {};
        put(C.key, {
            id: j.id_token, access: j.access_token, refresh: j.refresh_token || old.refresh,
            until: Date.now() + (Number(j.expires_in) || 3600) * 1000 - 60000
        });
    }

    async function go(path, returnTo) {
        var verifier = random(48), state = random(18);
        put(C.key + '.flow', {verifier: verifier, state: state, back: returnTo || (location.pathname + location.search + location.hash)});
        var q = new URLSearchParams({
            client_id: C.clientId, response_type: 'code', scope: C.scope, redirect_uri: C.redirect,
            state: state, code_challenge: await challenge(verifier), code_challenge_method: 'S256'
        });
        location.assign(base() + path + '?' + q.toString());
    }

    async function fresh() {
        var s = get(C.key);
        if (!s) return null;
        if (Date.now() < s.until) return s;
        if (!s.refresh) { put(C.key, null); return null; }
        try {
            keep(await tokenCall({grant_type: 'refresh_token', refresh_token: s.refresh}));
            return get(C.key);
        } catch (e) {
            put(C.key, null);
            return null;
        }
    }

    window.RDAuth = {
        init: async function (cfg) {
            C = Object.assign({scope: 'openid email aws.cognito.signin.user.admin', key: 'rd_auth'}, cfg);
            var q = new URLSearchParams(location.search);
            if (q.get('code') && q.get('state')) {          // back from the sign-in page
                var flow = get(C.key + '.flow') || {};
                put(C.key + '.flow', null);
                var back = flow.back || '/';
                if (flow.state === q.get('state') && flow.verifier) {
                    try {
                        keep(await tokenCall({grant_type: 'authorization_code', code: q.get('code'),
                                              redirect_uri: C.redirect, code_verifier: flow.verifier}));
                    } catch (e) { console.warn('Sign-in failed:', e); }
                }
                // take the code out of the address; if sign-in started on another page (control.html), go back to it
                if (back.indexOf('code=') >= 0) back = '/';
                var backPath = back.split(/[?#]/)[0];
                if (backPath && backPath !== location.pathname) {
                    location.replace(back);
                    return new Promise(function () {});      // that page signs in from the tokens just kept
                }
                history.replaceState(null, '', back);
            } else if (q.get('error')) {
                console.warn('Sign-in page:', q.get('error'), q.get('error_description'));
                history.replaceState(null, '', location.pathname);
            }
            return !!(await fresh());
        },
        signIn: function (returnTo) { return go('/oauth2/authorize', returnTo); },
        signUp: function (returnTo) { return go('/signup', returnTo); },
        signOut: function () {
            var s = get(C.key);
            put(C.key, null);
            // end the refresh token too, then the sign-in page's own session (which signs out the other site's next sign-in)
            var done = function () {
                location.assign(base() + '/logout?' + new URLSearchParams({client_id: C.clientId, logout_uri: C.redirect}).toString());
            };
            if (s && s.refresh) {
                fetch(base() + '/oauth2/revoke', {
                    method: 'POST', headers: {'Content-Type': 'application/x-www-form-urlencoded'},
                    body: new URLSearchParams({token: s.refresh, client_id: C.clientId}).toString(), keepalive: true
                }).catch(function () {}).then(done, done);
            } else done();
        },
        idToken: async function () { var s = await fresh(); return s ? s.id : null; },
        accessToken: async function () { var s = await fresh(); return s ? s.access : null; },
        claims: function () { var s = get(C.key); return s ? claimsOf(s.id) : {}; },
        forget: function () { put(C.key, null); }
    };
})();
