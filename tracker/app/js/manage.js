/*
 * manage.js - managing a car's controller from anywhere (RallyDash Cloud 1.29.0, RallyDash Controller 2.8.0).
 *
 * Every request goes to the account API (POST /api/manage/request), which sends it to the car over AWS IoT and
 * waits for its answer: the controller runs it as if it came from its own screen. So:
 *   - Status and Admin: the controller's own data (/api/home, pairing, PIN, apps, the run), shown here.
 *   - Settings, Set-up and Apps: the controller's own pages, from the car, in a sandboxed frame. The frame has no
 *     access to this page or the sign-in: its requests are passed up here (postMessage), checked, and relayed.
 *   - Stage list: the trip meter's stages, edited here and saved to the car.
 * POST /api/manage/status says whether the controller is connected (AWS IoT's presence events).
 */
(function () {
    'use strict';
    var API = String(typeof rd_api_base !== 'undefined' ? rd_api_base : '').replace(/\/+$/, '');
    var ACCOUNT = API.replace(/\/api$/, '') + '/';
    var $ = function (id) { return document.getElementById(id); };
    var CAR = new URLSearchParams(location.search).get('car') || '';
    var TAB = 'status', HOME = null, ONLINE = null, timer = null, ASKING = false;
    var PAGES = {settings: '/settings', setup: '/setup', apps: '/apps', pacenotes: '/pacenotes'};

    window.rt_public = false;
    var ready = RDAuth.init({domain: rd_auth_domain, clientId: rd_client_id, key: 'rd_tracker', redirect: location.origin + '/'})
        .then(function (ok) {
            if (!ok) { RDAuth.signIn(location.pathname + location.search); return new Promise(function () {}); }
            return true;
        });
    window.rt_ready = ready;

    function esc(t) { return String(t == null ? '' : t).replace(/[&<>"]/g, function (c) { return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]; }); }

    async function api(path, body) {
        var t = await RDAuth.idToken();
        var r = await fetch(API + path, {method: body ? 'POST' : 'GET', cache: 'no-store',
            headers: Object.assign({Authorization: 'Bearer ' + t}, body ? {'Content-Type': 'application/json'} : {}),
            body: body ? JSON.stringify(body) : undefined});
        var j = {};
        try { j = await r.json(); } catch (e) { /* no body */ }
        if (!r.ok) { var e = new Error(j.message || ('Error ' + r.status)); e.status = r.status; throw e; }
        return j;
    }

    /** One of the controller's own requests: {status, ctype, b64, data}. */
    function relay(req) { return api('/manage/request', Object.assign({vehicle_id: CAR}, req)); }
    async function relayJson(req) {
        var r = await relay(req);
        var j = {};
        try { j = JSON.parse(r.data || '{}'); } catch (e) { /* not JSON */ }
        if (r.status >= 400) throw new Error(j.message || r.data || ('Error ' + r.status));
        return j;
    }

    // ------------------------------------------------------------------ which car, and is it there
    async function cars() {
        var j = await api('/cars');
        var list = (j.cars || []).filter(function (c) { return c.registered; });
        $('car').replaceChildren.apply($('car'), list.map(function (c) {
            var o = document.createElement('option'); o.value = c.vehicle_id; o.textContent = c.name; return o;
        }));
        $('car').hidden = list.length < 2;
        if (!list.length) { $('none').hidden = false; $('presence').hidden = true; $('refresh').hidden = true; return false; }
        if (!list.some(function (c) { return c.vehicle_id === CAR; })) CAR = list[0].vehicle_id;
        $('car').value = CAR;
        var name = list.filter(function (c) { return c.vehicle_id === CAR; })[0].name;
        document.title = 'Manage ' + name + ' · RallyDash';
        $('tabs').hidden = false;
        return true;
    }

    async function presence() {
        try {
            var p = await api('/manage/status', {vehicle_id: CAR});
            ONLINE = p.online;
            $('presence').className = 'pill ' + (p.online ? 'on' : 'off');
            $('presence').querySelector('span').textContent = p.online ? 'Connected' + (p.since ? ' since ' + when(p.since) : '')
                : 'Not connected' + (p.last_seen ? ' · last seen ' + when(p.last_seen) : '');
            $('offlineWhy').textContent = p.online ? '' : p.last_seen ? 'Last connected ' + when(p.last_seen) + '.' : 'It hasn\u2019t connected yet.';
        } catch (e) { /* keep what's shown */ }
    }
    function when(iso) {
        var d = new Date(iso);
        if (isNaN(d)) return iso;
        var same = new Date().toDateString() === d.toDateString();
        return (same ? '' : d.toLocaleDateString(undefined, {day: 'numeric', month: 'short'}) + ' ') + d.toLocaleTimeString(undefined, {hour: '2-digit', minute: '2-digit'});
    }
    function offline(on) {
        $('offline').hidden = !on;
        if (on) saved(); else { $('saved').hidden = true; SAVED = null; }      // back: it may be changed now
        document.querySelectorAll('[data-pane]').forEach(function (p) { if (on) p.hidden = true; });
    }

    // ------------------------------------------------------------------ while the car is off: its settings from AWS (1.46.0)
    // The controller saves them there soon after each change. They're to look at: a change is made with the car connected.
    var SHOWN = [
        ['Engine data', [['link', 'Connection', {bluetooth: 'Speeduino over Bluetooth', usb: 'Speeduino over USB', obd: 'OBD-II adapter', sim: 'Speeduino simulator', obd_sim: 'OBD-II simulator', can: 'CAN bus', can_sim: 'CAN bus simulator', off: 'Off'}],
            ['coolant_warn', 'Coolant warning (\u00b0C)'], ['coolant_alarm', 'Coolant alarm (\u00b0C)'], ['iat_warn', 'Inlet air warning (\u00b0C)'], ['battery_low', 'Battery low (V)'], ['afr_lean', 'Lean above (AFR)']]],
        ['GPS and motion', [['gps_source', 'GPS', {tablet: 'The controller\u2019s own', bluetooth: 'Bluetooth', usb: 'USB', sim: 'Simulated'}], ['motion', 'Motion sensors']]],
        ['Dashboard', [['theme', 'Theme'], ['speed_source', 'Speed from', {gps: 'GPS', vss: 'Speeduino VSS', none: 'Not shown'}], ['speed_unit', 'Speed unit'], ['show_gear', 'Shows the gear'],
            ['shift_start', 'Shift lights from (rpm)'], ['shift_rpm', 'Shift now (rpm)'], ['dash_tiles', 'Gauges']]],
        ['Trip meter', [['units', 'Units'], ['calibration', 'Calibration'], ['timezone', 'Time zone']]],
        ['Tracking and logs', [['tracker', 'Connection to RallyDash'], ['send_location', 'Sends the car\u2019s location'], ['aws_hz', 'Messages a second'],
            ['log', 'Logs', {running: 'While the engine runs or the car moves', always: 'Always', off: 'Off'}], ['upload', 'Uploads logs']]],
        ['Cameras', [['camera_does', 'Camera 1', {stream: 'Streams live', record: 'Records', both: 'Streams and records', off: 'Off'}],
            ['camera_does_2', 'Camera 2', {stream: 'Streams live', record: 'Records', both: 'Streams and records', off: 'Off'}]]],
        ['Tablets', [['wifi_ssid', 'The car\u2019s Wi-Fi'], ['auto_join', 'New tablets need no PIN'], ['tablet_kiosk', 'Tablets become the car\u2019s screen'], ['web_access', 'Web browsers can pair']]]];
    var SAVED = null;
    async function saved() {
        var car = CAR, tab = TAB;
        if (tab !== 'settings' && tab !== 'setup' && tab !== 'stages') { $('saved').hidden = true; return; }
        try { if (!SAVED || SAVED.vehicle_id !== car) SAVED = await api('/manage/saved', {vehicle_id: car}); }
        catch (e) { return; }
        if (car !== CAR || tab !== TAB || $('offline').hidden) return;       // moved on, or the car is back
        $('saved').hidden = false;
        var s = SAVED.settings;
        if (!SAVED.saved_ms || !s) { $('savedWhen').textContent = 'Nothing has been saved from this car yet. It\u2019s saved once the controller is set up and has been connected.'; $('savedBody').innerHTML = ''; return; }
        $('savedWhen').textContent = 'As they were on ' + new Date(SAVED.saved_ms).toLocaleString('en-GB', {dateStyle: 'medium', timeStyle: 'short'})
            + ', when the controller last saved them. To look at only: they can be changed when it\u2019s connected.';
        var fact = function (n, v) { return '<div><b>' + esc(n) + '</b><span>' + esc(v) + '</span></div>'; };
        if (tab === 'stages') {
            $('savedBody').innerHTML = SAVED.stages.length ? '<div class="facts">' + SAVED.stages.map(function (x, i) {
                var miles = s.units === 'miles', b = x.bogey_s;
                return fact((i + 1) + '. ' + x.name, [x.len_m ? (x.len_m / (miles ? 1609.344 : 1000)).toFixed(2) + (miles ? ' miles' : ' km') : null,
                    b ? 'bogey ' + Math.floor(b / 60) + ':' + String(Math.round(b % 60)).padStart(2, '0') : null].filter(Boolean).join(' \u00b7 ') || '\u2014');
            }).join('') + '</div>' : '<p class="muted">No stages in the list.</p>';
            return;
        }
        $('savedBody').innerHTML = SHOWN.map(function (g) {
            var rows = g[1].filter(function (f) { return s[f[0]] !== undefined && s[f[0]] !== null && s[f[0]] !== ''; }).map(function (f) {
                var v = s[f[0]];
                return fact(f[1], v === true ? 'Yes' : v === false ? 'No' : Array.isArray(v) ? (v.length ? v.length + ', custom' : 'Stock') : (f[2] && f[2][v]) || v);
            });
            return rows.length ? '<h2 style="margin-top:16px">' + g[0] + '</h2><div class="facts">' + rows.join('') + '</div>' : '';
        }).join('');
    }

    // ------------------------------------------------------------------ the tabs
    function show(tab) {
        TAB = tab;
        document.querySelectorAll('#tabs button').forEach(function (b) { b.classList.toggle('on', b.dataset.tab === tab); });
        var pane = PAGES[tab] ? 'frame' : tab;
        document.querySelectorAll('[data-pane]').forEach(function (p) { p.hidden = p.dataset.pane !== pane; });
        $('offline').hidden = true;
        clearInterval(timer);
        $('saved').hidden = true;
        if (tab === 'status') { status(); timer = setInterval(function () { if (!ASKING && !document.hidden) status(); }, 5000); }
        else if (PAGES[tab]) page(PAGES[tab]);
        else if (tab === 'stages') stages();
        else if (tab === 'admin') admin();
    }
    function failed(e) {
        if (e && e.status === 504) { presence(); offline(true); return true; }
        return false;
    }

    // ---- Status: the controller's own screen's data
    async function status() {
        var h;
        ASKING = true;                  // one question at a time: a slow car isn't asked again until it has answered
        try { h = await relayJson({path: '/api/home'}); }
        catch (e) { if (!failed(e)) $('facts').innerHTML = '<div class="msg bad">' + esc(e.message) + '</div>'; return; }
        finally { ASKING = false; }
        HOME = h;
        offline(false);
        document.querySelector('[data-pane="status"]').hidden = TAB !== 'status';
        var apps = h.address ? h.address.replace(/\/$/, '') + '/apps' : null;
        var f = [['Car', h.vehicle || '\u2014'], ['Version', h.version], ['Set up', h.pin_set ? 'Yes' : 'Not yet'],
                 ['On the car\u2019s Wi-Fi', h.address || 'Not on a Wi-Fi network'], ['Apps for the tablets', apps || '\u2014'],
                 ['Tablets and phones', h.paired == null ? '\u2014' : h.paired_here == null ? h.paired + ' paired' : h.paired_here + ' connected now, ' + h.paired + ' paired in all'], ['Key', h.key || '\u2014']];
        if (h.update) f.push(['Update waiting', 'RallyDash Controller ' + h.update + ': install it on the controller']);
        $('facts').innerHTML = f.map(function (x) { return '<div><b>' + esc(x[0]) + '</b><span>' + esc(x[1]) + '</span></div>'; }).join('');
        var ind = h.ind || {}, L = [['ECU', ind.ecu], ['GPS', ind.gps], ['Online', ind.aws], ['Wi-Fi', ind.wifi], ['Camera', ind.cam]];
        $('lights').innerHTML = L.filter(function (x) { return x[1] !== null && x[1] !== undefined; })
            .map(function (x) { return '<span class="light ' + (x[1] ? 'on' : 'off') + '"><i></i>' + x[0] + '</span>'; }).join('') || '<span class="muted">\u2014</span>';
        var sv = h.services;
        $('svcCard').hidden = !(sv && sv.managed);
        if (sv && sv.managed) {
            var cls = {on: 'on', grace: 'warn', stopping: 'warn', off: 'off'};
            $('svcs').innerHTML = Object.keys(sv.services || {}).map(function (k) {
                var x = sv.services[k];
                return '<span class="light ' + (cls[x.state] || 'off') + '"><i></i>' + esc(x.name || k) + '</span>';
            }).join('');
        }
        $('setupCard').hidden = !!h.pin_set;
        // sending the car's location (Controller 2.8.1: off when installed)
        $('locCard').hidden = h.send_location === undefined;
        if (h.send_location !== undefined) {
            $('locText').textContent = h.send_location
                ? (h.tracking_paid ? 'Being sent to the Rally Tracker.' : 'Switched on, but this car hasn\u2019t got the Tracking service, so nothing is sent.')
                : 'Not being sent. Turn it on to show this car on the Rally Tracker' + (h.tracking_paid ? '.' : ' (it also needs the Tracking service).');
            $('locGo').textContent = h.send_location ? 'Stop sending the location' : 'Send the location';
            $('locGo').className = 'btn' + (h.send_location ? '' : ' primary');
        }
        $('setupCode').textContent = h.setup_code ? String(h.setup_code).replace(/(\d{3})(\d{3})/, '$1 $2') : '\u2026';
    }

    $('locGo').addEventListener('click', async function () {
        if (!HOME) return;
        var on = !HOME.send_location;
        if (!on && !confirm('Stop sending the car\u2019s location? The Rally Tracker stops showing it until it\u2019s turned on again.')) return;
        $('locGo').disabled = true; $('locMsg').className = 'msg'; $('locMsg').textContent = 'Asking the car\u2026';
        try { await relayJson({method: 'POST', path: '/api/settings', body: {send_location: on}}); $('locMsg').textContent = on ? 'Sending.' : 'Stopped.'; status(); }
        catch (e) { if (!failed(e)) { $('locMsg').className = 'msg bad'; $('locMsg').textContent = e.message; } }
        $('locGo').disabled = false;
    });

    // ---- Settings, Set-up, Apps: the controller's own page, sandboxed
    var fonts = {}, scripts = {};       // kept while this page is open, so a tab opened again asks the car for less
    var SHIM = function (pagePath) {
        return '<script>(function(){var n=0,w={},P=' + JSON.stringify(pagePath) + ';' +
            'function abs(u){return new URL(u,"https://controller"+P);}' +
            'window.RD_GO=function(p){parent.postMessage({rd:"nav",path:abs(p).pathname},"*");};' +
            'window.addEventListener("message",function(e){var d=e.data;if(!d||d.rd!=="res"||!w[d.rid])return;var x=w[d.rid];delete w[d.rid];' +
            'if(d.error){x.j(new TypeError(d.error));return;}' +
            'var b=d.b64?Uint8Array.from(atob(d.data||""),function(c){return c.charCodeAt(0);}):(d.data||"");' +
            'x.r(new Response(d.status===204?null:b,{status:d.status,headers:{"Content-Type":d.ctype||"text/plain"}}));});' +
            'window.fetch=function(i,o){o=o||{};var u=abs(typeof i==="string"?i:i.url);' +
            'if(u.host!=="controller")return Promise.reject(new TypeError("Only the controller can be reached from here"));' +
            'var id=++n;return new Promise(function(r,j){w[id]={r:r,j:j};parent.postMessage({rd:"req",rid:id,method:(o.method||"GET"),' +
            'path:u.pathname,query:u.search.slice(1),body:o.body==null?null:String(o.body)},"*");});};' +
            'document.addEventListener("click",function(e){var a=e.target.closest&&e.target.closest("a[href]");if(!a)return;' +
            'var h=a.getAttribute("href");if(!h||h.charAt(0)==="#"||/^(https?:|mailto:|tel:|javascript:)/.test(h))return;' +
            'e.preventDefault();RD_GO(h);},true);})();<\/script>';
    };
    async function page(path) {
        $('frameNote').textContent = 'The controller\u2019s own pages, from the car, live. Changes take effect straight away.';
        $('frame').srcdoc = '<body style="background:#000;color:#A47318;font:18px sans-serif;padding:24px">Loading from the car\u2026</body>';
        var r, tab = TAB, car = CAR;
        try { r = await relay({path: path}); }
        catch (e) { if (!failed(e)) $('frame').srcdoc = '<body style="background:#000;color:#FF4A3D;font:18px sans-serif;padding:24px">' + esc(e.message) + '</body>'; return; }
        if (tab !== TAB || car !== CAR) return;         // another tab was opened meanwhile
        offline(false);
        document.querySelector('[data-pane="frame"]').hidden = false;
        var html = r.data || '';
        // the page's own scripts and fonts come from the controller too: put them in the page
        var srcs = [];
        html.replace(/<script\s+src="([^"]+)"[^>]*><\/script>/g, function (m, src) { srcs.push(src); return m; });
        await Promise.all(srcs.map(async function (src) {
            var key = car + ' ' + src;
            for (var n = 0; n < 2 && !scripts[key]; n++) {          // the page doesn't work without it: asked for twice
                try {
                    var s = await relay({path: new URL(src, 'https://controller' + path).pathname});
                    if (s.status === 200) scripts[key] = String(s.data).replace(/<\/script/gi, '<\\/script');
                } catch (e) { /* again, or without it */ }
            }
        }));
        srcs.forEach(function (src) {
            if (scripts[car + ' ' + src]) html = html.split('<script src="' + src + '"></script>').join('<script>' + scripts[car + ' ' + src] + '<\/script>');
        });
        var fl = [];
        html.replace(/url\((['"]?)(\/?fonts\/[^)'"]+\.woff2)\1\)/g, function (m, q, u) { fl.push(u); return m; });
        await Promise.all(fl.map(async function (u) {
            if (!fonts[u]) {
                try { var f = await relay({path: new URL(u, 'https://controller' + path).pathname}); if (f.status === 200 && f.b64) fonts[u] = 'data:font/woff2;base64,' + f.data; }
                catch (e) { /* the fallback font */ }
            }
        }));
        fl.forEach(function (u) { if (fonts[u]) html = html.split(u).join(fonts[u]); });
        if (tab !== TAB || car !== CAR) return;
        html = /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, function (m) { return m + SHIM(path); }) : SHIM(path) + html;
        $('frame').srcdoc = html;
    }
    window.addEventListener('message', function (e) {
        if (e.source !== $('frame').contentWindow) return;        // only the controller's page
        var d = e.data || {};
        if (d.rd === 'nav') {
            var tab = Object.keys(PAGES).filter(function (k) { return PAGES[k] === d.path; })[0];
            if (d.path === '/' || d.path === '/home') show('status');
            else if (tab) show(tab);
            else if (/^\/(dashboard|trip)(\.html)?$/.test(d.path) || /^\/logs\/./.test(d.path)) {
                // live screens (a stream from the car) and log files: on the controller and the tablets, not from here
                $('frameNote').textContent = (/^\/logs/.test(d.path) ? 'Log files are downloaded on the controller itself (or a laptop on the car\u2019s Wi-Fi).'
                    : 'The live dashboard and trip meter are on the tablets in the car, not from here.') + ' Changes made here take effect straight away.';
            }
            else page(d.path);
            return;
        }
        if (d.rd !== 'req') return;
        var answer = function (m) { $('frame').contentWindow && $('frame').contentWindow.postMessage(Object.assign({rd: 'res', rid: d.rid}, m), '*'); };
        relay({method: d.method, path: d.path, query: d.query, body: d.body == null ? undefined : d.body})
            .then(function (r) { answer({status: r.status, ctype: r.ctype, b64: r.b64, data: r.data}); },
                  function (err) { if (err.status === 504) presence(); answer({error: err.message}); });
    });

    // ---- Stage list
    var UNITS = 'km';
    function stRow(st) {
        var tr = document.createElement('tr');
        var len = st.len_m ? (UNITS === 'miles' ? st.len_m / 1609.344 : st.len_m / 1000).toFixed(2) : '';
        var bog = st.bogey_s ? Math.floor(st.bogey_s / 60) + ':' + String(Math.round(st.bogey_s % 60)).padStart(2, '0') : '';
        tr.innerHTML = '<td class="n"></td><td><input class="f nm" maxlength="32"></td><td><input class="f ln" inputmode="decimal" placeholder="' + (UNITS === 'miles' ? 'miles' : 'km') + '"></td>' +
            '<td><input class="f bg" placeholder="mm:ss"></td><td class="act"><button type="button" data-a="up" title="Up">\u2191</button> ' +
            '<button type="button" data-a="down" title="Down">\u2193</button> <button type="button" data-a="del" title="Remove">\u2715</button></td>';
        tr.querySelector('.nm').value = st.name || '';
        tr.querySelector('.ln').value = len;
        tr.querySelector('.bg').value = bog;
        return tr;
    }
    function renumber() { Array.prototype.forEach.call($('stRows').children, function (tr, i) { tr.querySelector('.n').textContent = i + 1; }); }
    async function stages() {
        $('stMsg').className = 'msg'; $('stMsg').textContent = 'Loading from the car\u2026';
        var s;
        try { s = await relayJson({port: 'trip', path: '/api/state'}); }
        catch (e) { if (!failed(e)) { $('stMsg').className = 'msg bad'; $('stMsg').textContent = e.message; } return; }
        offline(false);
        document.querySelector('[data-pane="stages"]').hidden = TAB !== 'stages';
        UNITS = s.units === 'miles' ? 'miles' : 'km';
        $('unitsName').textContent = UNITS;
        $('stRows').replaceChildren.apply($('stRows'), (s.stages || []).map(stRow));
        renumber();
        $('stMsg').textContent = (s.stages || []).length ? '' : 'No stages yet: add them below.';
    }
    $('stRows').addEventListener('click', function (e) {
        var b = e.target.closest('button[data-a]');
        if (!b) return;
        var tr = b.closest('tr');
        if (b.dataset.a === 'del') tr.remove();
        else if (b.dataset.a === 'up' && tr.previousElementSibling) tr.parentNode.insertBefore(tr, tr.previousElementSibling);
        else if (b.dataset.a === 'down' && tr.nextElementSibling) tr.parentNode.insertBefore(tr.nextElementSibling, tr);
        renumber();
    });
    $('stAdd').addEventListener('click', function () {
        if ($('stRows').children.length >= 60) return;
        var tr = stRow({name: 'SS' + ($('stRows').children.length + 1)});
        $('stRows').appendChild(tr); renumber(); tr.querySelector('.ln').focus();
    });
    $('stReload').addEventListener('click', stages);
    $('stSave').addEventListener('click', async function () {
        var out = [], bad = null;
        Array.prototype.forEach.call($('stRows').children, function (tr, i) {
            var name = tr.querySelector('.nm').value.trim() || ('SS' + (i + 1));
            var ln = tr.querySelector('.ln').value.trim().replace(',', '.'), bg = tr.querySelector('.bg').value.trim();
            var len_m = null, bogey_s = null;
            if (ln) { var v = parseFloat(ln); if (!(v > 0)) bad = bad || name + ': the length'; else len_m = Math.round(v * (UNITS === 'miles' ? 1609.344 : 1000)); }
            if (bg) { var m = /^(\d{1,3})(?::(\d{1,2}))?$/.exec(bg); if (!m) bad = bad || name + ': the bogey time (mm:ss)'; else bogey_s = +m[1] * 60 + (+(m[2] || 0)); }
            out.push({name: name, len_m: len_m, bogey_s: bogey_s});
        });
        if (bad) { $('stMsg').className = 'msg bad'; $('stMsg').textContent = 'Check ' + bad; return; }
        $('stSave').disabled = true; $('stMsg').className = 'msg'; $('stMsg').textContent = 'Saving to the car\u2026';
        try {
            var j = await relayJson({port: 'trip', method: 'POST', path: '/api/cmd', body: {cmd: 'stages_set', stages: out}});
            $('stMsg').textContent = (j.message || 'Saved') + '.';
        } catch (e) { if (!failed(e)) { $('stMsg').className = 'msg bad'; $('stMsg').textContent = e.message; } }
        $('stSave').disabled = false;
    });

    // ---- Admin
    async function admin() {
        var j;
        try { j = await relayJson({path: '/api/pairing/list'}); }
        catch (e) { if (!failed(e)) $('paired').innerHTML = '<div class="msg bad">' + esc(e.message) + '</div>'; return; }
        offline(false);
        document.querySelector('[data-pane="admin"]').hidden = TAB !== 'admin';
        var list = (j.paired || j.devices || []);
        $('paired').innerHTML = list.length ? '' : '<div class="muted">None paired.</div>';
        list.forEach(function (d) {
            var row = document.createElement('div');
            row.innerHTML = '<span>' + esc(d.name || d.id) + ' <span class="muted">' + esc([d.type, d.here == null ? null : d.here ? 'connected now' : d.seen ? 'last used ' + new Date(d.seen).toLocaleDateString('en-GB', {day: 'numeric', month: 'short'}) : null].filter(Boolean).join(' \u00b7 ')) + '</span></span>';
            var b = document.createElement('button'); b.className = 'btn'; b.type = 'button'; b.textContent = 'Remove';
            b.onclick = async function () {
                if (!confirm('Remove ' + (d.name || d.id) + '? It will need pairing again (with the admin PIN) to use this controller.')) return;
                try { var r = await relayJson({method: 'POST', path: '/api/pairing/remove', body: {id: d.id}}); $('pairMsg').className = 'msg'; $('pairMsg').textContent = r.message || 'Removed'; admin(); }
                catch (e) { $('pairMsg').className = 'msg bad'; $('pairMsg').textContent = e.message; }
            };
            row.appendChild(b);
            $('paired').appendChild(row);
        });
    }
    $('pinSave').addEventListener('click', async function () {
        var a = $('pin1').value.trim(), b = $('pin2').value.trim();
        $('pinMsg').className = 'msg bad';
        if (!/^\d{6,12}$/.test(a)) { $('pinMsg').textContent = '6 to 12 digits'; return; }
        if (a !== b) { $('pinMsg').textContent = 'The two don\u2019t match'; return; }
        try {
            var r = await relayJson({method: 'POST', path: '/api/settings', body: {admin_pin: a}});
            $('pinMsg').className = 'msg'; $('pinMsg').textContent = r.message || 'Set';
            $('pin1').value = $('pin2').value = '';
        } catch (e) { if (!failed(e)) $('pinMsg').textContent = e.message; }
    });
    function action(btn, path, body, ask) {
        $(btn).addEventListener('click', async function () {
            if (ask && !confirm(ask)) return;
            $('actMsg').className = 'msg'; $('actMsg').textContent = 'Asking the car\u2026';
            try { var r = await relayJson({method: 'POST', path: path, body: body || {}}); $('actMsg').textContent = r.message || 'Done'; }
            catch (e) { if (!failed(e)) { $('actMsg').className = 'msg bad'; $('actMsg').textContent = e.message; } }
        });
    }
    // fetching the car's apps: ask, then follow the controller's check until it answers (up to a minute)
    $('appsCheck').addEventListener('click', async function () {
        var t0 = Date.now(), b = $('appsCheck');
        b.disabled = true; $('actMsg').className = 'msg'; $('actMsg').textContent = 'Asking the car to check with RallyDash\u2026';
        try { await relayJson({method: 'POST', path: '/api/apps/check', body: {}}); }
        catch (e) { b.disabled = false; if (!failed(e)) { $('actMsg').className = 'msg bad'; $('actMsg').textContent = e.message; } return; }
        while (Date.now() - t0 < 60000) {
            await new Promise(function (r) { setTimeout(r, 2500); });
            var j;
            try { j = await relayJson({path: '/api/apps'}); } catch (e) { continue; }
            var st = j.status || {}, apps = j.apps || [];
            var fetching = apps.some(function (a) { return a.fetching; });
            var list = apps.map(function (a) { return a.name.replace('RallyDash ', '') + ' ' + (a.version || '\u2014'); }).join(' \u00b7 ');
            if (st.state === 'error' || st.state === 'off') { $('actMsg').className = 'msg bad'; $('actMsg').textContent = 'Couldn\u2019t check with RallyDash: ' + (st.message || ''); break; }
            if (st.checked_ms && st.checked_ms >= t0 - 2000 && !fetching && st.state !== 'checking') {
                $('actMsg').textContent = (st.message || 'Checked') + '. On the controller: ' + list
                    + (j.update ? '. Its own update (' + j.update + ') is waiting: install it on the controller\u2019s screen.' : '.');
                break;
            }
            $('actMsg').textContent = fetching ? 'Fetching from RallyDash\u2026 ' + list : 'Checking with RallyDash\u2026';
        }
        if (/Checking|Fetching/.test($('actMsg').textContent)) $('actMsg').textContent = 'Still checking: look at the Apps tab in a minute.';
        b.disabled = false;
    });
    action('endRun', '/api/end_run', null, 'End the current run (the data log)? A new one starts when the car next moves.');

    // ------------------------------------------------------------------ start
    document.querySelectorAll('#tabs button').forEach(function (b) { b.onclick = function () { show(b.dataset.tab); }; });
    $('car').onchange = function () { CAR = $('car').value; history.replaceState(null, '', '?car=' + encodeURIComponent(CAR)); presence(); show(TAB); };
    $('refresh').onclick = function () { presence(); show(TAB); };
    $('retry').onclick = function () { presence(); show(TAB); };
    $('toCars').href = ACCOUNT + '#cars';
    setInterval(function () { if (CAR) presence(); if (!$('offline').hidden) show(TAB); }, 15000);
    ready.then(async function () {
        try { if (!(await cars())) return; } catch (e) { $('none').hidden = false; return; }
        presence();
        show('status');
    });
})();
