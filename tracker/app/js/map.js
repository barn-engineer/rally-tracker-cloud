



$(document).ready(function() {




    var inputNode = document.getElementById('fileinput')
    inputNode.addEventListener('change', playSelectedFile, false)

    video = document.querySelector('video');


    const playButton = document.getElementById("videoplaybutton");
    const pauseButton = document.getElementById("videopausebutton");
    const syncButton = document.getElementById("videosynplaybutton");
    const backButton = document.getElementById("videobackbutton");
    const forwardButton = document.getElementById("videoFwdbutton");
    backButton.addEventListener('click', function() {
        ct=video.currentTime
        ct=ct-0.1
        if (ct<=0)
            ct=0
        video.currentTime=ct

    });
    forwardButton.addEventListener('click', function() {
        ct=video.currentTime
        ct=ct+0.1
        if (ct>=video.duration)
        ct=0
        video.currentTime=ct

    });
    playButton.addEventListener('click', function() {
        video.play();

    });
    pauseButton.addEventListener('click', function() {
        video.pause();
    });

    syncButton.addEventListener('click', function() {
        startgpstime=replay_data.Items[replay_index].gps_time.N
        videotimeoffset =video.currentTime
        videosync=true
        base_index=replay_index
        video.play();
        replayPlay();
    });

    $("#playcontrols").hide()
    $("#playcontrols1").hide()
    $("#videoplayer").hide()
    $("#replaycontrols").hide();

/*    dragElement(document.getElementById("dashboard"));
    dragElement(document.getElementById("videoplayer"));
    // dragElement(document.getElementById("iframe-stream1"));
   dragElement(document.getElementById("stream1"));
   dragElement(document.getElementById("stream2"));*/

    if (!Replay){

        startRealtimeMapping()

    }
    else
    {
       stopRealtimeMapping()

    }


});

$(function() {


    $('#videocheck').on('click', function(event) {
        vid = $(this).is(":checked")
        if (!vid) {
        $("#videoplayer").hide()
        }

        else
        {
            $("#videoplayer").show()

        }
    });

    $('#replaycheck').on('click', function(event) {
        Replay = $(this).is(":checked");

        clearInterval(intervalId);
        clearInterval(mapintervalId)
        clearInterval(intervalId);

        if (!Replay){

            startRealtimeMapping()
        }
        else
        {
            stopRealtimeMapping()
        }
    });

    $('#keepcentred').on('click', function(event) {
        setKeepCentred($(this).is(":checked"));
    });

    // Route lines (the blue live trail and the amber replay route): on or off, remembered in this browser.
    setShowRoute(routePref());
    $('#routecheck').on('change', function () {
        setShowRoute($(this).is(":checked"), true);
    });

    // Satellite and Terrain: at most one on; neither = the normal road map. Remembered in this browser.
    $('#satcheck').on('change', function () {
        if ($(this).is(':checked')) $('#terraincheck').prop('checked', false);
        applyMapType(true);
    });
    $('#terraincheck').on('change', function () {
        if ($(this).is(':checked')) $('#satcheck').prop('checked', false);
        applyMapType(true);
    });
    var savedType = null;
    try { savedType = localStorage.getItem('ui.maptype'); } catch (e) { /* private window */ }
    $('#satcheck').prop('checked', savedType === 'hybrid');
    $('#terraincheck').prop('checked', savedType === 'terrain');
    applyMapType(false);                 // in case the map was created before this ran

    $('#replay_pause').on('click', function(event) {
        event.preventDefault();
        if (replay_playing) replayStop(); else replayPlay();
    });

    // a new speed takes effect straight away, not after the current (possibly long) wait
    $('#plotspeed').on('input change', function () {
        if (replay_playing) { replayCancelTimer(); replayTick(); }
    });


});
$(function() {



    // drag the progress slider: show that moment; keep playing from there if it was playing
    $('#replay-slider').on('input change', function(event) {
        event.preventDefault();
        replayJump($('#replay-slider').val());
    });

    $('#sliderdec').on('click', function(event) {
        event.preventDefault();
        replayJump(parseInt(replay_index, 10) - 1);
    });

    $('#sliderinc').on('click', function(event) {
        event.preventDefault();
        replayJump(parseInt(replay_index, 10) + 1);
    });

    $('#getdatabutton').on('click', function(event) {
        event.preventDefault();

        var startval = $('#starttime').val();          // "2026-10-14T09:30", local time

        if (!startval) {
            alert("Select a start time")
            return
        }

        var startunix = Math.floor(new Date(startval).getTime() / 1000);
        var seconds_duration = document.getElementById("play_duration").value;

        getLocationData(startunix, startunix + parseInt(seconds_duration))



    });

    $('#playbutton').on('click', function(event) {
        event.preventDefault();
        replayPlay();
    });

    $('#vehicle-select').on('change', function () {
        selectVehicle($(this).val());
    });
    $('#allcars').on('click', function () { showAllCars(); });
    fillVehiclePicker();

    $('#replay-share').on('click', function(event) {
        event.preventDefault();
        replayShare();
    });

    // a shared replay link (?from=...&to=...): after every other start-up handler (ui.js too) has run
    setTimeout(applyShareLink, 0);
});

function startRealtimeMapping(){

    startFleet()
    replayStop()
    clearReplayRoute()
    resetVehicleTrack()
    setConn('wait')


    $("#replaycontrols").hide();
    $("#playcontrols").hide()
    $("#playcontrols1").hide()
    $("#spinner").show();
    $('#infopanel').show();

    connectWebSocket()

    mapintervalId = window.setInterval(function (map) {



        if(typeof gps_data !== "undefined") {
            if (gps_data != null) {

                $("#spinner").hide();

                updatemap()
            }
        }

    }, 250);

    /*intervalId = window.setInterval(function (map) {

        getLocation(false)

        if(typeof gps_data !== "undefined") {
            if (gps_data !=null){

                $("#spinner").hide();

                //  updatemap()
            }
            else{

                $("#spinner").show();
            }


        }

        else {

            $("#spinner").show();
        }

    }, 250);
*/

}

function stopRealtimeMapping(){

    stopFleet()
    resetVehicleTrack()
    setConn('replay')

    $('#infopanel').hide();
    $("#replaycontrols").show();
    $("#trackplot").show();
    $("#spinner").hide();
    if (location_socket) { location_socket.close() }
    stopPolling()
    clearInterval(mapintervalId)
    clearInterval(intervalId);
    clearDash();

}





function connectWebSocket() {
    // live_source = 'poll' asks the get_location API every second instead of using the socket.io server
    if (liveSource() === 'poll') {
        console.info('Live data: polling ' + ((typeof live_poll_url !== 'undefined' && live_poll_url) ? live_poll_url : DEFAULT_POLL_URL));
        startPolling();
        return;
    }
    console.info('Live data: socket.io server ' + ((typeof location_server !== 'undefined' && location_server) ? location_server : '(same address as this page)'));

    // location_server may be a full address (https://...), or '' to use the same address as this page
    // (e.g. a load balancer that sends /socket.io/ to the location server).
    var serverUrl = (typeof location_server !== 'undefined') ? location_server : '';
    var socketOptions = (typeof location_socket_options !== 'undefined' && location_socket_options) ? location_socket_options : {};

    // An https page is not allowed to talk to an http:// server ("mixed content"), so say so instead of failing silently
    if (window.location.protocol === 'https:' && /^http:\/\//i.test(serverUrl)) {
        console.error('location_server (' + serverUrl + ') is http:// but this page is https://. Use an https:// address, or \'\' for the same address as the page.');
        socket_connected = false;
        setConn('down');
        $('#infopanel').show().text('Blocked: location_server must be https:// (this page is https)');
        return;
    }

    location_socket = serverUrl ? io(serverUrl, socketOptions) : io(socketOptions);

    // socket.io reconnects by itself; we just reflect the state on screen
    location_socket.on('connect', () => {
        socket_connected = true;
        setConn(gps_data ? 'stale' : 'wait');
        location_socket.emit('start_stream');
    });

    location_socket.on('disconnect', () => {
        socket_connected = false;
        if (Replay) { return; }          // we closed it ourselves to replay
        setConn('down');
        if (!gps_data) { $('#infopanel').text('Connection lost - retrying...'); }
    });

    location_socket.on('connect_error', (err) => {
        socket_connected = false;
        if (Replay) { return; }
        setConn('down');
        console.warn('Location server connection failed:', err);
        if (!gps_data) {
            if (typeof live_poll_url !== 'undefined' && live_poll_url) {
                // live_poll_url only does anything in poll mode, so this is almost certainly the real problem
                console.error("live_poll_url is set but live_source is '" + (typeof live_source !== 'undefined' ? live_source : '(not set)') +
                    "'. Add  var live_source = 'poll';  to setglobal.js (and hard-refresh) to read live data from live_poll_url.");
                $('#infopanel').text("Not in poll mode: add live_source = 'poll'" + describeSocketError(err));
            } else {
                $('#infopanel').text('Cannot reach location server' + describeSocketError(err) + '...');
            }
        }
    });

    location_socket.on('data_stream', (data) => {
        gps_data = JSON.parse(data);
    });

    location_socket.on('stream_started', (message) => {
        console.log(message.message);
    });

    location_socket.on('stream_stopped', (message) => {
        console.log(message.message);
    });
}


// Long replays are fetched as a series of requests of this many seconds each and joined together, which keeps
// every request well inside the history function's limits (6 hours, about 6 MB). A request that still comes
// back "Truncated" is split in half and fetched again, down to 10 minutes.
var HISTORY_CHUNK_S = 3600;
// A silence longer than this (seconds) starts a new run: a separate line, in its own colour, on the map.
var REPLAY_RUN_GAP_S = (typeof REPLAY_RUN_GAP_S !== 'undefined') ? REPLAY_RUN_GAP_S : 120;
var replay_load_id = 0;

function historyRequestUrl(s, f) {
    // set (not append) the parameters, so an address that already contains c=1 does not end up with c=1&c=1
    var u = new URL(historyUrl(), window.location.href);
    u.searchParams.set('c', currentVehicle());
    u.searchParams.set('s', String(s));
    u.searchParams.set('f', String(f));
    return u.toString();
}

// Fetch one window. Resolves with (items, truncated); rejects with {jq, ts} or {shape: result}.
function fetchHistoryWindow(s, f) {
    var d = $.Deferred();
    callAPI(historyRequestUrl(s, f), 'get', 'application/json', 'json')
        .done(function (result) {
            if (!result || typeof result !== 'object' || !Array.isArray(result.Items)) {
                d.reject({shape: result});
                return;
            }
            if (result.Truncated && f - s > 600) {
                var mid = Math.floor((s + f) / 2);
                fetchHistoryWindow(s, mid).done(function (a, ta) {
                    fetchHistoryWindow(mid, f).done(function (b, tb) {
                        d.resolve(a.concat(b), ta || tb);
                    }).fail(d.reject);
                }).fail(d.reject);
                return;
            }
            d.resolve(result.Items, !!result.Truncated);
        })
        .fail(function (jqXHR, textStatus) {
            // some versions of the history function answer an empty window with 404: that is just "no readings"
            if (jqXHR && jqXHR.status === 404) { d.resolve([], false); return; }
            d.reject({jq: jqXHR, ts: textStatus});
        });
    return d.promise();
}

function getLocationData(startdate, finishdate, onLoaded) {
    startdate = parseInt(startdate, 10);
    finishdate = parseInt(finishdate, 10);
    replay_window = {s: startdate, f: finishdate};
    var myLoad = ++replay_load_id;                 // a newer request cancels this one

    replayStop();
    clearReplayRoute();
    $("#playcontrols").hide();
    $("#playcontrols1").hide();
    $("#spinner").show();

    var windows = [];
    for (var t = startdate; t < finishdate; t += HISTORY_CHUNK_S) windows.push([t, Math.min(t + HISTORY_CHUNK_S, finishdate)]);
    var all = [], truncated = false, k = 0;

    function progress() {
        if (windows.length > 1) {
            $('#replayrate').text('loading ' + (k + 1) + ' of ' + windows.length + ' hours' +
                (all.length ? ' (' + all.length.toLocaleString() + ' readings so far)' : '') + '...');
            $('#replayinfo').show();
        } else {
            $('#replayinfo').hide();
        }
    }

    function failed(err) {
        if (myLoad !== replay_load_id) return;
        $("#spinner").hide();
        $('#replayinfo').hide();
        gps_data = null;
        if (err && err.shape !== undefined) {
            console.error('Replay: unexpected reply from ' + historyUrl(), err.shape);
            alert("The replay data service sent a reply the app does not recognise. Check history_url in setglobal.js.");
        } else {
            console.error('Replay request failed:', err.jq && err.jq.status, err.ts, err.jq && err.jq.responseText);
            alert(replayErrorMessage(err.jq, err.ts));
        }
    }

    function next() {
        if (myLoad !== replay_load_id) return;
        if (k >= windows.length) { finished(); return; }
        progress();
        fetchHistoryWindow(windows[k][0], windows[k][1]).done(function (items, tr) {
            if (myLoad !== replay_load_id) return;
            all = all.concat(items);
            truncated = truncated || tr;
            k++;
            next();
        }).fail(failed);
    }

    function finished() {
        $("#spinner").hide();

        // readings with a position; simulated ones (test = "1") left out unless show_test_data is set
        var testHidden = 0;
        all = all.filter(function (it) {
            var g = it && it.gps_time && it.gps_time.N;
            var m = it && it.payload && it.payload.M;
            if (!g || !m || !m.lat || !m.long) return false;
            if (!showTestData() && m.test && String(m.test.S) === '1') { testHidden++; return false; }
            return isFinite(parseFloat(m.lat.S)) && isFinite(parseFloat(m.long.S));
        });
        var messages = all.length;

        // time each reading by its GPS fix (gps_ms) when the car sends it, and add the fixes between messages
        // (pts) as points of their own, so the line follows the real path through corners
        var expanded = [];
        all.forEach(function (it) {
            var m = it.payload.M, gm = m.gps_ms ? Number(m.gps_ms.S) : NaN;
            var tb = (isFinite(gm) && gm > 0) ? gm : Number(it.gps_time.N);
            it.gps_time = {N: String(tb)};
            if (m.pts && typeof m.pts.S === 'string') {
                parsePts(m.pts.S, tb).forEach(function (pt) {
                    expanded.push({_syn: true, gps_time: {N: String(pt.t)}, payload: {M: {
                        lat: {S: String(pt.lat)}, long: {S: String(pt.lng)}, speed: {S: isFinite(pt.mph) ? String(pt.mph) : ''}}}});
                });
            }
            expanded.push(it);
        });
        expanded.sort(function (a, b) { return (Number(a.gps_time.N) - Number(b.gps_time.N)) || ((a._syn ? 1 : 0) - (b._syn ? 1 : 0)); });
        var seen = {};
        all = expanded.filter(function (it) {           // one point per time; a real message beats a pts point
            var g = it.gps_time.N;
            if (seen[g]) return false;
            seen[g] = true;
            return true;
        });

        if (!all.length) {
            $('#replayinfo').hide();
            alert(testHidden ? "Only simulated (test) data in this period. Set show_test_data = true in setglobal.js to see it."
                             : "No Data Found Between These Dates");
            return;
        }

        replay_data = {Items: all, Count: all.length, Truncated: truncated};
        replay_index = 0;
        $("#replay-slider").attr({"min": "0", "max": all.length - 1});
        $('#replay-slider').val("0");
        drawReplayRoute();
        drawReplayEvents();
        replayFitRoute();
        $("#playcontrols").show();
        $("#playcontrols1").show();
        replayShow(0);

        var si = replaySampleInterval();
        var rateText = !si ? '' : (si >= 1 ? 'one every ' + si.toFixed(si < 10 ? 1 : 0) + ' s'
                                           : (1 / si).toFixed(1) + ' per second');
        var runs = replayRuns.length;
        var info = messages.toLocaleString() + ' messages' + (all.length > messages ? ' (' + all.length.toLocaleString() + ' GPS points)' : '') +
            (rateText ? ', ' + rateText : '') + (testHidden ? ', ' + testHidden + ' test messages hidden' : '') +
            (runs > 1 ? ', ' + runs + ' runs' : '') + '. Tap the line to play from there.';
        console.log('Replay: ' + info);
        $('#replayrate').text(info);
        $('#replayinfo').show();

        if (truncated) {
            alert("Part of this period has more data than the replay service can send at once, so some readings are missing. Choose a shorter Duration to see them all.");
        }
        if (typeof onLoaded === 'function') onLoaded();
    }

    next();
}

/* ------------------------------------------------------------------ */
/*  Vehicles                                                           */
/* ------------------------------------------------------------------ */
// Each car has its own vehicle ID (veh-<GUID>; "1" is the original ESP32/Pi tracker). The chosen car drives the
// dashboard, the trail, Replay and share links; in live view the other cars show as labelled markers.
// vehicles_url in setglobal.js = the get_vehicles function's address. Without it the app shows car "1" only.
var current_vehicle = (function () {
    try {
        var v = new URLSearchParams(window.location.search).get('v');
        if (v) return v;
        return localStorage.getItem('ui.vehicle') || null;
    } catch (e) { return null; }
})();
var vehicles = [];
var fleetMarkers = {};
var fleetTimer = null, fleetSeq = 0;
var FLEET_POLL_MS = (typeof fleet_poll_ms !== 'undefined') ? Math.max(1000, Number(fleet_poll_ms) || 3000) : 3000;
var FLEET_STALE_S = 600;          // other cars not heard from for 10 minutes are drawn faded
var FLEET_HIDE_S = 24 * 3600;     // and after a day they are left off the map
var FLEET_COLOURS = ['#ff5a5f', '#2ec4b6', '#b36bff', '#ffb020', '#9bd13b', '#ff8fd1'];

// Simulated data (test = "1") is left out of the live map and replays unless show_test_data = true in setglobal.js.
function showTestData() { return typeof show_test_data !== 'undefined' && !!show_test_data; }
function isTest(p) { return !!p && String(p.test) === '1'; }

function vehiclesUrl() { return (typeof vehicles_url !== 'undefined' && vehicles_url) ? vehicles_url : null; }

// Live video (1.34.0): each car has its own stream. js/livecam.js asks here for a viewing pass for the car being viewed
// (the tracker's data service gives one to its owner, or to holders of its public link).
window.rtLiveCamUrl = function () {
    var base = vehiclesUrl();
    if (!base) return Promise.resolve(null);
    return fetch(base.replace(/\/vehicles$/, '/video') + '?c=' + encodeURIComponent(currentVehicle()), {cache: 'no-store'})
        .then(function (r) {
            return r.json().catch(function () { return {}; }).then(function (j) {
                if (!r.ok) throw new Error(j.message || 'No live video for this car');
                return j;
            });
        });
};
function currentVehicle() { return current_vehicle || '1'; }
function vehicleInfo(id) {
    for (var i = 0; i < vehicles.length; i++) if (String(vehicles[i].vehicle_id) === String(id)) return vehicles[i];
    return null;
}
function vehicleName(id) {
    var v = vehicleInfo(id);
    return (v && v.name) ? String(v.name) : (String(id) === '1' ? 'Original tracker' : String(id));
}
function vehicleColour(id) {
    var v = vehicleInfo(id);
    if (v && v.colour && /^#[0-9a-f]{3,8}$/i.test(v.colour)) return v.colour;
    var i = Math.max(0, vehicles.indexOf(v));
    return FLEET_COLOURS[i % FLEET_COLOURS.length];
}

function fillVehiclePicker() {
    var sel = $('#vehicle-select');
    sel.empty();
    var list = vehicles.slice();
    if (!list.length) list.push({vehicle_id: currentVehicle()});      // nothing listed (yet): just the chosen car
    list.forEach(function (v) {
        sel.append($('<option>', {value: String(v.vehicle_id), text: vehicleName(v.vehicle_id)}));
    });
    sel.val(currentVehicle());
    $('#vehiclebar').prop('hidden', list.length < 2);
    $('#allcars').prop('hidden', !!Replay);
}

// "All cars" (shown only when there are two or more): zoom out to fit every car with a position on the map (the
// chosen one and the others' markers), and stop following one so the view stays. Picking a car, or Follow vehicle,
// goes back to one car.
function showAllCars() {
    if (typeof google === 'undefined' || typeof map === 'undefined' || !map || Replay) return;
    var now = Date.now(), pts = [];
    vehicles.forEach(function (v) {
        if (!v.latest || (v.latest.test && !showTestData())) return;
        var age = (now - Number(v.latest.gps_time)) / 1000;
        if (String(v.vehicle_id) !== currentVehicle() && !(age < FLEET_HIDE_S)) return;     // as the markers
        pts.push(new google.maps.LatLng(v.latest.lat, v.latest.long));
    });
    if (typeof marker !== 'undefined' && marker && marker.getPosition && marker.getPosition()) pts.push(marker.getPosition());
    if (!pts.length) { $('#infopanel').show().text('None of your cars has a position yet'); return; }
    setKeepCentred(false);
    if (pts.length === 1) { map.panTo(pts[0]); return; }
    var b = new google.maps.LatLngBounds();
    pts.forEach(function (p) { b.extend(p); });
    map.fitBounds(b, 70);
    // cars side by side (a service area): not closer than street level
    google.maps.event.addListenerOnce(map, 'idle', function () { if (map.getZoom() > 16) map.setZoom(16); });
}

// Switch to another car. Live: the dashboard and trail follow it. Replay: what was loaded is cleared.
function selectVehicle(id) {
    id = String(id);
    if (id === currentVehicle() && current_vehicle !== null) return;
    current_vehicle = id;
    try { localStorage.setItem('ui.vehicle', id); } catch (e) { /* private window */ }
    $('#vehicle-select').val(id);

    resetVehicleTrack();
    if (typeof gps_data !== 'undefined') gps_data = null;
    if (typeof clearDash === 'function') clearDash();

    if (Replay) {
        replay_load_id++;                  // drop a load in progress
        replayStop();
        clearReplayRoute();
        replay_data = null;
        replay_index = 0;
        $("#playcontrols").hide();
        $("#playcontrols1").hide();
        $('#replayinfo').hide();
        $("#spinner").hide();
    } else {
        if (liveSource() === 'poll') startPolling();
        var v = vehicleInfo(id);
        if (v && v.latest && typeof map !== 'undefined' && map) map.panTo({lat: v.latest.lat, lng: v.latest.long});
    }
    drawFleet();
    drawLiveEvents();
    // other parts of the page (the sessions list) can follow the change
    $(document).trigger('vehiclechange', [id]);
    if (typeof window.reloadSessions === 'function') window.reloadSessions();
}

// Ask get_vehicles for the list and each car's newest position.
function loadVehicles() {
    var url = vehiclesUrl();
    if (!url) return;
    var seq = ++fleetSeq;
    var withEvents = !Replay && (Date.now() - eventsLastPoll >= EVENTS_POLL_MS);
    if (withEvents) {
        try {
            var eu = new URL(url, window.location.href);
            // first time: the last 15 minutes; then a 3-minute window, overlapping so nothing is missed
            eu.searchParams.set('events_since', String(Date.now() - (eventsFirst ? 120 : 3) * 60000));
            url = eu.toString();
        } catch (e) { withEvents = false; }
    }
    fetch(url, {cache: 'no-store'}).then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
    }).then(function (data) {
        if (seq !== fleetSeq || !data || !Array.isArray(data.vehicles)) return;
        showNoMap(data.no_map);
        var first = !vehicles.length;
        vehicles = data.vehicles.filter(function (v) { return v && v.vehicle_id !== undefined; });
        fillVehiclePicker();
        var best = null;
        vehicles.forEach(function (v) {
            if (v.latest && (!best || Number(v.latest.gps_time) > Number(best.latest.gps_time))) best = v;
        });
        var mine = current_vehicle !== null ? vehicleInfo(current_vehicle) : null;
        var heard = function (v) { return v && v.latest ? Date.now() - Number(v.latest.gps_time) : Infinity; };
        // 1.33.0: the remembered car has been quiet for an hour while another has been heard in the last 10 minutes
        // (left on an old test car, say): show the one that's out now. Not when the address asked for a car (?v=).
        var asked = (function () { try { return !!new URLSearchParams(location.search).get('v'); } catch (e) { return false; } })();
        var quiet = mine && best && !asked && String(best.vehicle_id) !== String(current_vehicle)
            && heard(mine) > 3600000 && heard(best) < 600000;
        if (first && vehicles.length && (current_vehicle === null || !mine || quiet)) {
            // nothing chosen yet, the remembered car isn't one this person may see, or it's quiet while another isn't:
            // the car heard from most recently
            selectVehicle(String((best || vehicles[0]).vehicle_id));
        }
        drawFleet();
        if (document.getElementById('alerts') && document.getElementById('alerts').children.length) showAlerts([]);
        if (withEvents && Array.isArray(data.events)) {     // after the list, so alerts can name the car
            eventsLastPoll = Date.now();
            eventsFirst = false;
            takeLiveEvents(data.events);
        }
    }).catch(function (e) {
        console.warn('Vehicle list failed:', e);
    });
}

// Nothing to show (1.22.0): none of the account's cars has Tracking or Data logging. Says so over the map, with the way
// to add it; gone again as soon as a car has one.
function showNoMap(msg) {
    var box = document.getElementById('rt-nomap');
    if (!msg) { if (box) box.hidden = true; return; }
    if (!box) {
        box = document.createElement('div');
        box.id = 'rt-nomap';
        var h = document.createElement('h2'), p = document.createElement('p'), a = document.createElement('a');
        h.textContent = 'Nothing to show on the map yet';
        a.className = 'rt-nomap-go';
        a.textContent = 'Add Tracking';
        var base = String(typeof rd_api_base !== 'undefined' ? rd_api_base : '').replace(/\/+$/, '').replace(/\/api$/, '');
        a.href = (base || 'https://account.rally-tracker.co.uk') + '/#services';
        box.appendChild(h); box.appendChild(p); box.appendChild(a);
        document.body.appendChild(box);
    }
    box.querySelector('p').textContent = String(msg);
    box.hidden = false;
}

// The other cars' markers (live view only).
function drawFleet() {
    if (typeof google === 'undefined' || typeof map === 'undefined' || !map || !google.maps.Marker) return;
    var now = Date.now(), seen = {};
    vehicles.forEach(function (v) {
        var id = String(v.vehicle_id);
        if (id === currentVehicle() || Replay || !v.latest) return;
        if (v.latest.test && !showTestData()) return;
        var age = (now - Number(v.latest.gps_time)) / 1000;
        if (!(age < FLEET_HIDE_S)) return;
        seen[id] = true;
        var pos = new google.maps.LatLng(v.latest.lat, v.latest.long);
        var colour = vehicleColour(id), faded = age > FLEET_STALE_S;
        var se = sessionEnds[id], ended = se && evNum(se, 'ms') >= Number(v.latest.gps_time) - 5000;
        var retired = retiredAt[id] !== undefined;
        if (retired) { colour = '#6b7280'; faded = true; }
        var title = vehicleName(id) + (retired ? ' (retired)' : '') + ' (last heard ' + humanAge(age) + ' ago' + (ended ? '; run ended' : '') + '). Click to follow.';
        var fm = fleetMarkers[id];
        if (!fm) {
            fm = new google.maps.Marker({
                map: map, position: pos, zIndex: 5, title: title,
                icon: {path: google.maps.SymbolPath.CIRCLE, scale: 7, fillColor: colour, fillOpacity: faded ? .45 : 1,
                       strokeColor: '#ffffff', strokeWeight: 2, labelOrigin: new google.maps.Point(0, 3.2)},
                label: {text: vehicleName(id), color: '#ffffff', fontSize: '12px', fontWeight: '600'}
            });
            fm.addListener('click', function () { selectVehicle(id); });
            fleetMarkers[id] = fm;
        } else {
            fm.setPosition(pos);
            fm.setTitle(title);
            var ic = fm.getIcon();
            if (ic && (ic.fillOpacity !== (faded ? .45 : 1) || ic.fillColor !== colour)) { ic.fillOpacity = faded ? .45 : 1; ic.fillColor = colour; fm.setIcon(ic); }
            if (!fm.getMap()) fm.setMap(map);
        }
    });
    Object.keys(fleetMarkers).forEach(function (id) {
        if (!seen[id]) { fleetMarkers[id].setMap(null); delete fleetMarkers[id]; }
    });
}

function startFleet() {
    stopFleet();
    if (!vehiclesUrl()) return;
    loadVehicles();
    fleetTimer = setInterval(function () { if (!document.hidden && !Replay) loadVehicles(); }, FLEET_POLL_MS);
}
function stopFleet() {
    if (fleetTimer) { clearInterval(fleetTimer); fleetTimer = null; }
    $('#allcars').prop('hidden', !!Replay);
    drawFleet();          // in replay this removes the other cars
    drawLiveEvents();     // and the live event markers
}

/* ------------------------------------------------------------------ */
/*  Motion events (RallyDash 1.4.1 "evt")                              */
/* ------------------------------------------------------------------ */
// Live: get_vehicles?events_since=... every EVENTS_POLL_MS gives every car's recent events. The chosen car's
// events are marked on the map; a "possible_off" from any car raises an alert that stays until dismissed.
// Replay: the events in the loaded messages are marked on the route; their popup can play from that moment.
var EVENTS_POLL_MS = 10000;
// Which triggers of a possible_off raise the red alert. A "stop" is GPS only (30 mph to a standstill, then still),
// which is also what parking up looks like, so by default it is only marked on the map.
// Override in setglobal.js, for example: var alert_after = ['impact', 'spin', 'stop'];
function alertAfter() {
    return (typeof alert_after !== 'undefined' && Array.isArray(alert_after)) ? alert_after : ['impact', 'spin'];
}
// Crew messages (RallyDash 1.11.0). Free text ("text") is for rally control only: the Control Centre shows it,
// this public map does not. sos / need_help / blocking raise the red alert here as well.
var CREW_STYLE = {
    sos:        {name: 'SOS',          colour: '#d0281e', letter: 'SOS', level: 'sos', text: 'SOS: medical help needed'},
    need_help:  {name: 'Need help',    colour: '#d0281e', letter: 'H',   level: 'red', text: 'Need help: not medical'},
    blocking:   {name: 'Blocking',     colour: '#d0281e', letter: 'BL',  level: 'red', text: 'Stopped and blocking the stage'},
    stopped_ok: {name: 'Stopped OK',   colour: '#d4900c', letter: 'OK',  text: 'Stopped on the stage: OK, no help needed'},
    mechanical: {name: 'Mechanical',   colour: '#d4900c', letter: 'M',   text: 'Stopped: mechanical problem, crew OK'},
    retired:    {name: 'Retired',      colour: '#6b7280', letter: 'R',   text: 'Retired: crew OK'},
    at_start:   {name: 'At start',     colour: '#2563eb', letter: 'i',   text: 'At the stage start'},
    clear:      {name: 'Stage clear',  colour: '#15803d', letter: '\u2713', text: 'Stage clear: through the finish'}
};
var SETTLES_OFF = ['stopped_ok', 'mechanical', 'retired', 'clear'];   // settle a possible_off (the car also sends crew_ok)
function crewSince(vid, ms, codes) {
    return Object.keys(liveEvents).some(function (k) {
        var x = liveEvents[k];
        return x.type === 'crew_msg' && x.vehicle_id === vid && codes.indexOf(x.code) >= 0 && evNum(x, 'ms') >= ms;
    });
}
// 'sos' | 'red' | '' : how an event is raised on this page
function alertLevel(e) {
    if (e.type === 'possible_off') {
        if (alertAfter().indexOf(String(e.after || '')) < 0) return '';
        if (resolvedOffs[offKey(e.vehicle_id, e.ms)] || crewSince(e.vehicle_id, evNum(e, 'ms'), SETTLES_OFF)) return '';
        return 'red';
    }
    if (e.type !== 'crew_msg' || !CREW_STYLE[e.code]) return '';
    var lv = CREW_STYLE[e.code].level || '';
    if (lv === 'sos') return 'sos';                                           // never cleared automatically
    if (lv === 'red') return crewSince(e.vehicle_id, evNum(e, 'ms') + 1, ['clear']) ? '' : 'red';
    return '';
}
function raisesAlert(e) { return !!alertLevel(e); }
function styleOf(e) {
    if (e.type === 'crew_msg') return CREW_STYLE[e.code] || {name: 'Crew message', colour: '#2563eb', letter: '?'};
    return EVENT_STYLE[e.type] || {name: e.type, colour: '#666', letter: '?'};
}
var retiredAt = {};               // vehicle -> ms of its newest "retired" (until it starts a stage again)
var EVENT_STYLE = {
    brake:        {name: 'Braking',      colour: '#e53935', letter: 'B'},
    corner:       {name: 'Cornering',    colour: '#ffb020', letter: 'C'},
    jump:         {name: 'Jump',         colour: '#3b82f6', letter: 'J'},
    impact:       {name: 'Impact',       colour: '#a855f7', letter: '!'},
    spin:         {name: 'Spin',         colour: '#14b8a6', letter: 'S'},
    stop:         {name: 'Sudden stop',  colour: '#9ca3af', letter: 'X'},
    possible_off: {name: 'Possible off', colour: '#111111', letter: '!!'},
    resumed:      {name: 'Moving again', colour: '#22c55e', letter: '\u25B6'},
    crew_ok:      {name: 'Crew OK',      colour: '#22c55e', letter: 'OK'},
    session_end:  {name: 'Run ended',    colour: '#6b7280', letter: 'E'},
    stage_start:  {name: 'Stage start',  colour: '#2563eb', letter: 'GO'},
    stage_finish: {name: 'Stage finish', colour: '#111111', letter: 'F'}
};
var resolvedOffs = {};            // vehicle|ref_ms -> the resumed / crew_ok event that answered a possible_off
var sessionEnds = {};             // vehicle -> newest session_end
var okNotes = [];                 // green "all clear" notes shown for a minute
function isEvTest(e) { return e && (e.test === true || String(e.test) === '1'); }
function offKey(vid, ms) { return String(vid) + '|' + String(Number(ms)); }
var liveEvents = {};              // key -> event (all cars), from the live poll
var liveEventMarkers = {};        // key -> marker (the chosen car's)
var replayEventMarkers = [];
var eventsLastPoll = 0, eventsFirst = true;
var eventPopup = null;

function eventKey(e) { return e.vehicle_id + '|' + e.type + '|' + e.ms + (e.code ? '|' + e.code : ''); }
function fmtStage(s) {
    if (s === null || !isFinite(s)) return '?';
    var neg = s < 0; s = Math.abs(s);
    var m = Math.floor(s / 60), r = s - m * 60;
    return (neg ? '-' : '') + m + ':' + (r < 10 ? '0' : '') + r.toFixed(1);
}
function evNum(e, k) { var v = parseFloat(e[k]); return isFinite(v) ? v : null; }
function eventText(e) {
    var g = evNum(e, 'g'), dur = evNum(e, 'dur'), v = evNum(e, 'v');
    var f = function (x, d) { return x === null ? '?' : x.toFixed(d); };
    switch (e.type) {
        case 'brake': return 'Peak ' + f(g === null ? null : Math.abs(g), 2) + ' g for ' + f(dur, 1) + ' s, ' +
                             f(evNum(e, 'v_in'), 0) + ' \u2192 ' + f(evNum(e, 'v_out'), 0) + ' mph';
        case 'corner': return f(g === null ? null : Math.abs(g), 2) + ' g ' + (e.dir || '') + ' for ' + f(dur, 1) + ' s at ' + f(v, 0) + ' mph';
        case 'jump': return 'Airborne ' + f(evNum(e, 'air_s'), 2) + ' s, landing ' + f(g, 1) + ' g';
        case 'impact': return f(g, 1) + ' g at ' + f(v, 0) + ' mph';
        case 'spin': return f(evNum(e, 'dps'), 0) + ' \u00B0/s ' + (e.dir || '') + ' for ' + f(dur, 1) + ' s';
        case 'stop': return 'From ' + f(evNum(e, 'v_in'), 0) + ' mph to a standstill';
        case 'possible_off':
            var after = EVENT_STYLE[e.after] ? EVENT_STYLE[e.after].name.toLowerCase() : (e.after || 'an event');
            var extra = [];
            if (e.engine === 'running') extra.push('engine running');
            else if (e.engine === 'stopped') extra.push('engine stopped');
            if (evNum(e, 'peak_g') !== null) extra.push('peak ' + f(evNum(e, 'peak_g'), 1) + ' g');
            return 'No movement for ' + f(evNum(e, 'still_s'), 0) + ' s after ' + after +
                   (evNum(e, 'after_ms') !== null ? ' at ' + hhmmss(new Date(evNum(e, 'after_ms'))) : '') +
                   (extra.length ? '; ' + extra.join(', ') : '');
        case 'resumed': return 'Moving again after the possible off at ' + hhmmss(new Date(evNum(e, 'ref_ms') || 0));
        case 'crew_ok': return 'The crew pressed WE\'RE OK' + (evNum(e, 'ref_ms') !== null ? ' (possible off at ' + hhmmss(new Date(evNum(e, 'ref_ms'))) + ')' : '');
        case 'session_end':
            return {crew: 'The crew ended the run', app_closed: 'The app was closed', parked: 'Ended after 5 minutes parked'}[e.reason] || 'Run ended';
        case 'stage_start':
            return (e.stage || 'Stage') + ' started' + ({minute: ' (timed from the whole minute)', move: ' (as the car moved off)',
                                                         time: ' (at the armed time)', button: ' (Start pressed)'}[e.how] || '');
        case 'stage_finish':
            var ts = evNum(e, 'time_s'), bs = evNum(e, 'bogey_s');
            return (e.stage || 'Stage') + ' in ' + fmtStage(ts) +
                   (bs !== null && ts !== null ? ' (bogey ' + fmtStage(bs) + ', ' + (ts - bs > 0 ? '+' : '') + fmtStage(ts - bs) + ')' : '') +
                   ' (provisional, trip meter)';
        case 'crew_msg':
            var cs = CREW_STYLE[e.code];
            return (cs ? cs.text : 'Message to rally control') + (e.stage ? ', ' + e.stage : '');
        default: return '';
    }
}

// Where to put an event: its own position, or the car's position at that moment.
function eventPos(e) {
    var la = evNum(e, 'lat'), lo = evNum(e, 'long'), t = evNum(e, 'ms');
    if (la !== null && lo !== null && !(la === 0 && lo === 0)) return {lat: la, lng: lo};
    if (t === null) return null;
    if (Replay && replayCount()) {
        var i = replayIndexAt(t);
        if (Math.abs(replayTime(i) - t) < 5000) return replayLatLng(i);
    } else if (liveBuf.length) {
        var best = null;
        liveBuf.forEach(function (pt) { if (!best || Math.abs(pt.t - t) < Math.abs(best.t - t)) best = pt; });
        if (best && Math.abs(best.t - t) < 5000) return {lat: best.lat, lng: best.lng};
    }
    return null;
}
function replayIndexAt(t) {
    var n = replayCount(), lo = 0, hi = n - 1;
    if (!n) return 0;
    while (hi - lo > 1) { var mid = (lo + hi) >> 1; if (replayTime(mid) <= t) lo = mid; else hi = mid; }
    return Math.abs(replayTime(hi) - t) < Math.abs(replayTime(lo) - t) ? hi : lo;
}

function eventMarker(e, inReplay) {
    if (typeof google === 'undefined' || typeof map === 'undefined' || !map || !google.maps.Marker) return null;
    var pos = eventPos(e);
    if (!pos) return null;
    var st = styleOf(e);
    var big = raisesAlert(e) || e.type === 'impact' || (e.type === 'crew_msg' && CREW_STYLE[e.code] && !!CREW_STYLE[e.code].level);
    var mk = new google.maps.Marker({
        map: map, position: pos, zIndex: big ? 8 : 6,
        title: st.name + ' ' + hhmmss(new Date(evNum(e, 'ms') || 0)),
        icon: {path: google.maps.SymbolPath.CIRCLE, scale: big ? 10 : 7.5, fillColor: st.colour, fillOpacity: 1,
               strokeColor: e.type === 'possible_off' ? '#ff3b30' : '#ffffff', strokeWeight: e.type === 'possible_off' ? 3 : 1.5},
        label: {text: st.letter, color: '#ffffff', fontSize: st.letter.length > 2 ? '9px' : big ? '11px' : '10px', fontWeight: '700'}
    });
    mk.addListener('click', function () { showEventPopup(e, mk, inReplay); });
    return mk;
}

function showEventPopup(e, mk, inReplay) {
    if (eventPopup) eventPopup.close();
    var st = styleOf(e);
    var box = document.createElement('div');
    box.style.cssText = 'font:13px/1.4 system-ui,sans-serif;color:#222;min-width:180px';
    var h = document.createElement('div');
    h.style.cssText = 'font-weight:700;display:flex;align-items:center;gap:6px';
    var dot = document.createElement('span');
    dot.style.cssText = 'width:10px;height:10px;border-radius:50%;background:' + st.colour;
    h.appendChild(dot);
    h.appendChild(document.createTextNode(st.name + ' \u00B7 ' + hhmmss(new Date(evNum(e, 'ms') || 0))));
    box.appendChild(h);
    var d = document.createElement('div');
    d.textContent = (vehicles.length > 1 ? vehicleName(e.vehicle_id) + ': ' : '') + eventText(e);
    box.appendChild(d);
    if (inReplay && evNum(e, 'ms') !== null) {
        var b = document.createElement('button');
        b.type = 'button';
        b.textContent = 'Play from here';
        b.style.cssText = 'margin-top:6px;padding:6px 10px;border:1px solid #ccc;border-radius:6px;background:#fff;cursor:pointer;font:inherit';
        b.addEventListener('click', function () {
            if (eventPopup) eventPopup.close();
            replayStartFrom(Math.max(0, replayIndexAt(evNum(e, 'ms') - 3000)));    // a few seconds before it
        });
        box.appendChild(b);
    }
    eventPopup = new google.maps.InfoWindow({content: box});
    eventPopup.open({map: map, anchor: mk});
}

// ----- live -----
function takeLiveEvents(list) {
    var fresh = [];
    var before = {};
    Object.keys(liveEvents).forEach(function (k) { if (raisesAlert(liveEvents[k])) before[k] = true; });
    (list || []).forEach(function (e) {
        if (!e || !e.type || (isEvTest(e) && !showTestData())) return;
        if (e.type === 'crew_msg' && !CREW_STYLE[e.code]) return;      // free text: Control Centre only
        e.vehicle_id = String(e.vehicle_id);
        var k = eventKey(e);
        if (liveEvents[k]) return;
        liveEvents[k] = e;
        fresh.push(e);
        if ((e.type === 'resumed' || e.type === 'crew_ok') && e.ref_ms !== undefined) resolvedOffs[offKey(e.vehicle_id, e.ref_ms)] = e;
        if (e.type === 'session_end' && (!sessionEnds[e.vehicle_id] || evNum(e, 'ms') > evNum(sessionEnds[e.vehicle_id], 'ms'))) {
            sessionEnds[e.vehicle_id] = e;
        }
    });
    // forget events older than two hours
    var cutoff = Date.now() - 2 * 3600 * 1000;
    Object.keys(liveEvents).forEach(function (k) { if ((evNum(liveEvents[k], 'ms') || 0) < cutoff) delete liveEvents[k]; });
    // retired cars (until they start a stage or report at a start again)
    retiredAt = {};
    Object.keys(liveEvents).map(function (k) { return liveEvents[k]; })
        .sort(function (a, b) { return evNum(a, 'ms') - evNum(b, 'ms'); })
        .forEach(function (e) {
            if (e.type === 'crew_msg' && e.code === 'retired') retiredAt[e.vehicle_id] = evNum(e, 'ms');
            else if (e.type === 'stage_start' || (e.type === 'crew_msg' && e.code === 'at_start')) delete retiredAt[e.vehicle_id];
        });
    // an alert people could see, now settled: say why for a minute
    var gone0 = dismissedAlerts();
    Object.keys(before).forEach(function (k) {
        var e = liveEvents[k];
        if (!e || raisesAlert(e) || gone0.indexOf(k) >= 0) return;
        var why = null;
        Object.keys(liveEvents).forEach(function (j) {
            var x = liveEvents[j];
            if (x.vehicle_id !== e.vehicle_id || evNum(x, 'ms') < evNum(e, 'ms')) return;
            if (x.type === 'crew_ok' || x.type === 'resumed' || (x.type === 'crew_msg' && SETTLES_OFF.indexOf(x.code) >= 0)) {
                if (!why || evNum(x, 'ms') > evNum(why, 'ms')) why = x;
            }
        });
        okNotes.push({until: Date.now() + 60000, text: '\u2713 ' + vehicleName(e.vehicle_id) + ': ' +
            (why ? (why.type === 'crew_ok' ? 'the crew pressed WE\'RE OK' : why.type === 'resumed' ? 'moving again' : eventText(why)) +
                   ' at ' + hhmmss(new Date(evNum(why, 'ms'))) : 'settled')});
    });
    drawFleet();
    drawLiveEvents();
    showAlerts(fresh);
}
function drawLiveEvents() {
    var want = {};
    if (!Replay) {
        Object.keys(liveEvents).forEach(function (k) {
            if (liveEvents[k].vehicle_id === currentVehicle()) want[k] = true;
        });
    }
    Object.keys(liveEventMarkers).forEach(function (k) {
        if (!want[k]) { if (liveEventMarkers[k]) liveEventMarkers[k].setMap(null); delete liveEventMarkers[k]; }
    });
    Object.keys(want).forEach(function (k) {
        if (!liveEventMarkers[k]) {
            var mk = eventMarker(liveEvents[k], false);
            if (mk) liveEventMarkers[k] = mk;           // no position yet: tried again next time
        }
    });
}

// ----- possible_off alerts (all cars; kept until dismissed, also across reloads) -----
function dismissedAlerts() {
    try { return JSON.parse(localStorage.getItem('ui.dismissed') || '[]'); } catch (e) { return []; }
}
function dismissAlert(k) {
    var d = dismissedAlerts();
    if (d.indexOf(k) < 0) d.push(k);
    try { localStorage.setItem('ui.dismissed', JSON.stringify(d.slice(-300))); } catch (e) { /* private window */ }
    showAlerts([]);
}
function showAlerts(fresh) {
    var box = document.getElementById('alerts');
    if (!box) return;
    var gone = dismissedAlerts(), keys = [];
    Object.keys(liveEvents).forEach(function (k) {
        if (raisesAlert(liveEvents[k]) && gone.indexOf(k) < 0) keys.push(k);
    });
    keys.sort(function (a, b) {
        var la = alertLevel(liveEvents[a]) === 'sos' ? 0 : 1, lb = alertLevel(liveEvents[b]) === 'sos' ? 0 : 1;
        return (la - lb) || ((evNum(liveEvents[b], 'ms') || 0) - (evNum(liveEvents[a], 'ms') || 0));
    });
    box.innerHTML = '';
    keys.forEach(function (k) {
        var e = liveEvents[k];
        var lv = alertLevel(e);
        var card = document.createElement('div');
        card.style.cssText = 'background:#b71c1c;color:#fff;border-radius:10px;padding:10px 12px;box-shadow:0 4px 16px rgba(0,0,0,.45);' +
            'font:14px/1.35 system-ui,sans-serif;display:flex;gap:10px;align-items:flex-start' +
            (lv === 'sos' ? ';font-size:16px;outline:4px solid #ff3b30;outline-offset:2px' : '');
        var txt = document.createElement('div');
        txt.style.flex = '1';
        var t1 = document.createElement('div');
        t1.style.fontWeight = '700';
        t1.textContent = (e.type === 'possible_off' ? '\u26A0 Possible off: ' : lv === 'sos' ? '\u2716 SOS, medical help needed: ' :
                          '\u26A0 ' + styleOf(e).name + ': ') + vehicleName(e.vehicle_id) + ' at ' + hhmmss(new Date(evNum(e, 'ms') || 0));
        var t2 = document.createElement('div');
        var ageS = (Date.now() - (evNum(e, 'ms') || Date.now())) / 1000;
        t2.textContent = eventText(e) + ' (' + (ageS < 60 ? 'just now' : humanAge(ageS) + ' ago') + ')';
        // what the car has done since: still there, moved on, or silent
        var t3 = document.createElement('div');
        t3.style.cssText = 'opacity:.9;font-size:13px;margin-top:2px';
        var v = vehicleInfo(e.vehicle_id), lt = v && v.latest, at = eventPos(e);
        var se = sessionEnds[e.vehicle_id];
        if (e.type === 'crew_msg') {
            t3.textContent = lv === 'sos' ? 'Stays until acknowledged. Follow the event\'s own safety procedure.' : 'Clears when the crew reports the stage clear.';
        } else if (se && evNum(se, 'ms') > (evNum(e, 'ms') || 0)) {
            t3.textContent = eventText(se) + ' at ' + hhmmss(new Date(evNum(se, 'ms'))) + ' (no more data expected).';
        } else if (!lt || !(Number(lt.gps_time) > (evNum(e, 'ms') || 0) + 5000)) {
            t3.textContent = 'No data from the car since (the app may simply have been switched off).';
        } else {
            var since = humanAge((Date.now() - Number(lt.gps_time)) / 1000);
            var movedM = at ? distanceM(at.lat, at.lng, lt.lat, lt.long) : null;
            var gone = (Date.now() - Number(lt.gps_time)) / 1000 > 120;
            t3.textContent = (movedM !== null && movedM > 100 ? 'The car has moved ' + Math.round(movedM) + ' m since' :
                              'The car is still at the same place') +
                             (gone ? '; last heard ' + since + ' ago.' : '; it is sending data now.');
        }
        txt.appendChild(t1); txt.appendChild(t2); txt.appendChild(t3);
        var btns = document.createElement('div');
        btns.style.cssText = 'display:flex;flex-direction:column;gap:6px';
        var mkBtn = function (label, fn) {
            var b = document.createElement('button');
            b.type = 'button'; b.textContent = label;
            b.style.cssText = 'padding:5px 10px;border-radius:6px;border:1px solid rgba(255,255,255,.6);background:rgba(255,255,255,.12);color:#fff;font:600 13px system-ui,sans-serif;cursor:pointer';
            b.addEventListener('click', fn);
            return b;
        };
        btns.appendChild(mkBtn('Show', function () {
            if (Replay) { var rc = document.getElementById('replaycheck'); if (rc && rc.checked) rc.click(); }
            selectVehicle(e.vehicle_id);
            var pos = eventPos(e);
            if (pos && typeof map !== 'undefined' && map) { map.panTo(pos); if ((map.getZoom() || 0) < 16) map.setZoom(16); }
        }));
        btns.appendChild(mkBtn(lv === 'sos' ? 'Acknowledge' : 'Dismiss', function () {
            if (lv === 'sos' && !window.confirm('Acknowledge the SOS from ' + vehicleName(e.vehicle_id) + '? It will no longer show in this browser.')) return;
            dismissAlert(k);
        }));
        card.appendChild(txt); card.appendChild(btns);
        box.appendChild(card);
    });
    okNotes = okNotes.filter(function (n) { return n.until > Date.now(); });
    okNotes.forEach(function (n) {
        var c = document.createElement('div');
        c.style.cssText = 'background:#166534;color:#fff;border-radius:10px;padding:9px 12px;box-shadow:0 4px 16px rgba(0,0,0,.4);font:600 14px/1.35 system-ui,sans-serif';
        c.textContent = n.text;
        box.appendChild(c);
    });
    if (okNotes.length) setTimeout(function () { showAlerts([]); }, 61000);
    var isNew = (fresh || []).some(function (e) { return raisesAlert(e) && gone.indexOf(eventKey(e)) < 0; });
    if (isNew && navigator.vibrate) { try { navigator.vibrate([400, 150, 400, 150, 400]); } catch (err) { /* not allowed */ } }
}

// ----- replay -----
function drawReplayEvents() {
    clearReplayEvents();
    var n = replayCount();
    for (var i = 0; i < n; i++) {
        var it = replay_data.Items[i];
        if (it._syn || !it.payload.M.evt) continue;
        var list = fromDynamo(it.payload.M.evt);
        if (!Array.isArray(list)) list = [list];
        list.forEach(function (e) {
            if (!e || !e.type || (isEvTest(e) && !showTestData())) return;
            if (e.type === 'crew_msg' && !CREW_STYLE[e.code]) return;      // free text: Control Centre only
            e.vehicle_id = currentVehicle();
            var mk = eventMarker(e, true);
            if (mk) replayEventMarkers.push(mk);
        });
    }
}
function clearReplayEvents() {
    replayEventMarkers.forEach(function (mk) { mk.setMap(null); });
    replayEventMarkers = [];
    if (eventPopup) { eventPopup.close(); eventPopup = null; }
}

/* ------------------------------------------------------------------ */
/*  Share links                                                        */
/* ------------------------------------------------------------------ */
// A link such as
//   https://rally-tracker.co.uk/?from=2026-12-13T08:25:00Z&to=2026-12-13T08:31:00Z&at=2026-12-13T08:27:10Z&speed=2
// opens the tracker in replay, loads that window, and plays from "at" (or the start) at that speed.
//   v          the vehicle ID (veh-<GUID>, or 1 for the original tracker); without it, the viewer's own choice.
//   from, to   the window (UTC, or with an offset such as +01:00; or Unix seconds). "dur=seconds" can replace "to".
//   at         optional: where to start playing. speed: optional, 1-20. play=0: load and wait instead of playing.
var replay_window = null;        // the window that was last loaded {s, f} (Unix seconds)
var SHARE_MAX_S = 86400;         // longest window a link can ask for

function linkTime(v) {
    if (v === null || v === undefined || v === '') return null;
    if (/^\d{9,11}$/.test(v)) return parseInt(v, 10) * 1000;          // Unix seconds
    if (/^\d{12,14}$/.test(v)) return parseInt(v, 10);                 // Unix milliseconds
    var t = Date.parse(v);
    return isFinite(t) ? t : null;
}
function isoUtc(ms) {
    return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
}
function toLocalInput(ms) {        // for the datetime-local Start field
    var d = new Date(ms), p = function (x) { return (x < 10 ? '0' : '') + x; };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' + p(d.getMinutes());
}

// Build a link to what is loaded now, starting at the current point, at the current speed.
function replayShareLink() {
    if (!replay_window || !replayCount()) return null;
    var q = 'v=' + encodeURIComponent(currentVehicle()) + '&from=' + isoUtc(replay_window.s * 1000) + '&to=' + isoUtc(replay_window.f * 1000) +
            '&at=' + isoUtc(replayTime(parseInt(replay_index, 10) || 0));
    var sp = replaySpeed();
    if (sp !== 1) q += '&speed=' + sp;
    if (window.rt_share) q = 'share=' + encodeURIComponent(window.rt_share) + '&' + q;    // a public link's replay stays public
    return window.location.origin + window.location.pathname + '?' + q;
}

function replayShare() {
    var link = replayShareLink();
    if (!link) { alert("Load some replay data first, then share it."); return; }
    var title = vehicleName(currentVehicle()) + ' replay';
    if (navigator.share) {                                   // phones: the system share sheet (WhatsApp, messages ...)
        navigator.share({title: title, url: link}).catch(function () { /* closed without sharing */ });
        return;
    }
    if (navigator.clipboard && window.isSecureContext) {
        navigator.clipboard.writeText(link).then(function () {
            alert("Link copied. It opens this replay at " + hhmmss(new Date(replayTime(parseInt(replay_index, 10) || 0))) + ".");
        }, function () { window.prompt("Copy this link:", link); });
        return;
    }
    window.prompt("Copy this link:", link);
}

// On page load: if the address has from/to, open replay and load it.
function applyShareLink() {
    var qs = new URLSearchParams(window.location.search);
    var from = linkTime(qs.get('from') || qs.get('s'));
    if (from === null) return false;
    var to = linkTime(qs.get('to') || qs.get('f'));
    var dur = parseInt(qs.get('dur'), 10);
    if (to === null && isFinite(dur) && dur > 0) to = from + dur * 1000;
    if (to === null) to = from + 3600 * 1000;
    if (to <= from) { alert("This replay link's end time is before its start time."); return false; }
    if (to - from > SHARE_MAX_S * 1000) to = from + SHARE_MAX_S * 1000;
    var at = linkTime(qs.get('at'));
    var speed = parseInt(qs.get('speed'), 10);
    var autoplay = qs.get('play') !== '0';

    // switch to replay exactly as the toolbar button does (so the rest of the page follows)
    var rc = document.getElementById('replaycheck');
    if (rc && !rc.checked) rc.click();

    // fill in the panel, so the window is visible and can be changed
    $('#starttime').val(toLocalInput(from));
    var secs = Math.round((to - from) / 1000);
    if (!$('#play_duration option[value="' + secs + '"]').length) {
        // a window that is not one of the usual choices: add it, so the panel shows what was loaded
        var label = secs < 3600 ? Math.round(secs / 60) + ' min' : (Math.round(secs / 360) / 10) + ' hours';
        $('#play_duration').append($('<option>', {value: String(secs), text: label}));
    }
    $('#play_duration').val(String(secs));
    if (isFinite(speed) && speed >= 1) {
        speed = Math.min(20, speed);
        $('#plotspeed').val(speed);
        $('#rangeValue').text(speed + 'x');
    }

    // the map is created asynchronously: wait for it, so the route can be drawn
    var tries = 0;
    (function whenMapReady() {
        if (typeof map !== 'undefined' && map && map.getZoom) {
            getLocationData(Math.floor(from / 1000), Math.ceil(to / 1000), function () {
                var n = replayCount(), i = 0;
                if (at !== null) {
                    while (i < n - 1 && replayTime(i) < at) i++;
                    replayShow(i);
                    var p = replayLatLng(i);
                    centreOn(p);
                    if ((map.getZoom() || 0) < 15) map.setZoom(15);
                }
                if (autoplay) replayPlay();
            });
            return;
        }
        if (++tries < 150) setTimeout(whenMapReady, 200);
    })();
    return true;
}

/* ------------------------------------------------------------------ */
/*  Replay player                                                      */
/* ------------------------------------------------------------------ */

// Gaps in the recording longer than this (seconds of recorded time) are shortened to it, so a dropout or
// a stop does not freeze the replay for minutes. Override by defining REPLAY_MAX_GAP_S in setglobal.js.
var REPLAY_MAX_GAP_S = (typeof REPLAY_MAX_GAP_S !== 'undefined') ? REPLAY_MAX_GAP_S : 3;
// The car moves at most once per this many milliseconds; at high speeds the readings in between are
// skipped (time still runs at the chosen speed), which keeps the map smooth.
var REPLAY_FRAME_MS = 100;
// Glide the car smoothly along the route between readings (true), or jump from reading to reading (false).
// Override by defining REPLAY_SMOOTH in setglobal.js.
var REPLAY_SMOOTH = (typeof REPLAY_SMOOTH !== 'undefined') ? !!REPLAY_SMOOTH : true;
var replay_timer = null;
var replay_anim = null;
var replay_playing = false;

function replayCount() {
    return (typeof replay_data !== 'undefined' && replay_data && replay_data.Items) ? replay_data.Items.length : 0;
}
function replayTime(i) {
    return Number(replay_data.Items[i].gps_time.N);
}
function replaySpeed() {
    var v = parseFloat($('#plotspeed').val());
    return (isFinite(v) && v > 0) ? v : 1;
}
function replayCancelTimer() {
    if (replay_timer) { clearTimeout(replay_timer); replay_timer = null; }
    if (replay_anim) { cancelAnimationFrame(replay_anim); replay_anim = null; }
    if (typeof replay_interval !== 'undefined') clearInterval(replay_interval);
}
function replaySetButtons() {
    $('#playbutton').toggleClass('active', replay_playing).attr('aria-pressed', replay_playing ? 'true' : 'false');
    $('#replay_pause').toggleClass('active', !replay_playing && replayCount() > 0);
}

// Show reading i: car, heading, gauges, time, slider.
function replayShow(i) {
    var n = replayCount();
    if (!n) return;
    i = parseInt(i, 10);
    if (!isFinite(i)) i = 0;
    i = Math.max(0, Math.min(n - 1, i));
    replay_index = i;

    var it = replay_data.Items[i];
    var m = it.payload && it.payload.M;
    if (!m || !m.lat || !m.long) return;
    if (it._syn) {                                  // a GPS fix between messages: move the car only
        moveVehicle(parseFloat(m.lat.S), parseFloat(m.long.S), {heading: replayHeadingAt(i), holdHeading: true});
        $('#replay-slider').val(i);
        return;
    }
    var ecu = (m.ecu && typeof m.ecu.S === 'string' && m.ecu.S !== '') ? m.ecu.S : 'NO_DATA';
    no_ecu_data = (ecu === 'NO_DATA');

    // keep a synced video file in step (see "Sync Play")
    if (typeof videosync !== 'undefined' && videosync && typeof video !== 'undefined' && video) {
        var videotime = videotimeoffset + ((replayTime(i) - startgpstime) / 1000);
        if (Math.abs(video.currentTime - videotime) > 0.25) video.currentTime = videotime;
    }

    plotreplay(m.lat.S, m.long.S, m.speed ? m.speed.S : 0, m.time_stamp ? m.time_stamp.S : '', ecu, it.gps_time.N, fromDynamo({M: m}));
    $('#replay-slider').val(i);
}

// Schedule the next move. Waits the recorded time between readings (divided by the speed, long gaps
// shortened), skipping readings so the car never moves more often than REPLAY_FRAME_MS.
function replayTick() {
    replayCancelTimer();
    if (!replay_playing) return;
    var n = replayCount(), i = parseInt(replay_index, 10);
    if (!(i < n - 1)) { replayStop(); return; }

    var speed = replaySpeed(), maxGap = REPLAY_MAX_GAP_S * 1000;
    var wait = 0, j = i, ends = [0];          // ends[k]: ms from now at which reading i+k is reached
    while (j < n - 1) {
        var gap = replayTime(j + 1) - replayTime(j);
        if (!isFinite(gap) || gap < 0) gap = 0;
        wait += Math.min(gap, maxGap) / speed;
        ends.push(wait);
        j++;
        if (wait >= REPLAY_FRAME_MS) break;
    }

    if (REPLAY_SMOOTH && wait > 0 && typeof requestAnimationFrame === 'function') {
        replayGlide(i, ends, wait);
    }
    replay_timer = setTimeout(function () {
        replay_timer = null;
        if (replay_anim) { cancelAnimationFrame(replay_anim); replay_anim = null; }
        if (!replay_playing) return;
        replayShow(j);
        replayTick();
    }, wait);
}

// Which way the car is going at reading k: the bearing to the first later reading at least
// REPLAY_HEADING_M metres away, in the same run and within 6 s. GPS wander while slow or stopped is only a
// few metres, so it no longer swings the arrow round. Null when the car is not really moving (keep the last).
var REPLAY_HEADING_M = 8;
var replayHeadCache = null;
function replayHeadingAt(k) {
    var n = replayCount();
    if (!n || k < 0 || k >= n) return null;
    if (!replayHeadCache || replayHeadCache.length !== n) { replayHeadCache = new Float32Array(n); replayHeadCache.fill(NaN); }
    var c = replayHeadCache[k];
    if (!isNaN(c)) return c < 0 ? null : c;
    var p = replayLatLng(k), t0 = replayTime(k), h = -1;
    for (var j = k + 1; j < n; j++) {
        if (replayRunOf && replayRunOf[j] !== replayRunOf[k]) break;
        if (replayTime(j) - t0 > 6000) break;
        var q = replayLatLng(j);
        if (distanceM(p.lat, p.lng, q.lat, q.lng) >= REPLAY_HEADING_M) { h = bearingDeg(p.lat, p.lng, q.lat, q.lng); break; }
    }
    replayHeadCache[k] = h;
    return h < 0 ? null : h;
}

function replayLatLng(k) {
    var m = replay_data.Items[k].payload.M;
    return {lat: parseFloat(m.lat.S), lng: parseFloat(m.long.S)};
}

// Move the car along readings i, i+1, ... between now and 'total' ms, following the recorded line.
// Only the car (and the map, if Keep centred is on) moves; gauges update at each reading as before.
function replayGlide(i, ends, total) {
    var t0 = null, lastHead = null;
    function frame(ts) {
        if (!replay_playing) { replay_anim = null; return; }
        if (t0 === null) t0 = ts;
        var e = Math.min(ts - t0, total);
        var k = 0;
        while (k < ends.length - 2 && e >= ends[k + 1]) k++;
        var segLen = ends[k + 1] - ends[k];
        var f = segLen > 0 ? Math.min(1, Math.max(0, (e - ends[k]) / segLen)) : 1;
        var p = replayLatLng(i + k), q = replayLatLng(i + k + 1);
        if (isFinite(p.lat) && isFinite(q.lat) && marker && map) {
            var pos = new google.maps.LatLng(p.lat + (q.lat - p.lat) * f, p.lng + (q.lng - p.lng) * f);
            marker.setPosition(pos);
            var hd = replayHeadingAt(i + k);
            if (hd !== null) {
                var h = Math.round(hd);
                if (h !== lastHead) { lastHead = h; lastHeading = h; marker.setIcon(vehicleIcon(h)); }
            }
            if (keep_centred) centreOn(pos);
        }
        replay_anim = (e < total) ? requestAnimationFrame(frame) : null;
    }
    replay_anim = requestAnimationFrame(frame);
}

// Typical time between readings in the loaded recording, in seconds (the median, so dropouts do not count).
function replaySampleInterval() {
    var n = replayCount(), d = [];
    for (var k = 1; k < n; k++) {
        var g = replayTime(k) - replayTime(k - 1);
        if (isFinite(g) && g > 0) d.push(g);
    }
    if (!d.length) return null;
    d.sort(function (a, b) { return a - b; });
    return d[Math.floor(d.length / 2)] / 1000;
}

function replayPlay() {
    var n = replayCount();
    if (!n) return;
    if (parseInt(replay_index, 10) >= n - 1) replayShow(0);      // at the end: start again
    replay_playing = true;
    replay_pause = false;
    replaySetButtons();
    if (typeof videosync !== 'undefined' && videosync && typeof video !== 'undefined' && video) video.play();
    replayTick();
}

function replayStop() {
    replayCancelTimer();
    replay_playing = false;
    replay_pause = true;
    replaySetButtons();
    if (typeof videosync !== 'undefined' && videosync && typeof video !== 'undefined' && video) video.pause();
}

// Jump to reading i (slider, step buttons). Keeps playing from there if it was playing.
function replayJump(i) {
    replayCancelTimer();
    replayShow(i);
    if (replay_playing) replayTick();
}

// Older name, kept for anything else that calls it: plotsegment(true) shows the current reading,
// plotsegment(false) plays.
function plotsegment(slider) {
    if (slider) replayShow(replay_index); else replayPlay();
}

function plotreplay(lat, long, speed, plotdate, ecu_data, timestamp, extra) {

    plotdate = hhmmss(new Date(timestamp * 1));

    // face the way the car really goes next (held while it is stationary)
    var heading = replayHeadingAt(parseInt(replay_index, 10));
    moveVehicle(parseFloat(lat), parseFloat(long), {heading: heading, holdHeading: true});

    update_dashboard(ecu_data, speed, plotdate, Number(timestamp), extra);
}


// How long (seconds of recorded/GPS time) the last engine values stay on screen when ECU data is missing
// before the engine gauges blank. Override by defining ECU_HOLD_S in setglobal.js.
var ECU_HOLD_S = (typeof ECU_HOLD_S !== 'undefined') ? ECU_HOLD_S : 3;
// Injector squirts per engine cycle: match "Squirts per cycle" in TunerStudio (Injector Characteristics).
// Used to work out injector duty cycle, which the Speeduino does not send. Override in setglobal.js.
var INJ_SQUIRTS = (typeof INJ_SQUIRTS !== 'undefined') ? INJ_SQUIRTS : 1;
// MAP value (kPa) that fills the MAP bar. Override in setglobal.js (about 110 suits a non-turbo engine).
var MAP_BAR_MAX = (typeof MAP_BAR_MAX !== 'undefined') ? MAP_BAR_MAX : 240;
var lastEcuStamp = null;     // data time of the last packet that had ECU values
var ecuShown = false;        // are engine values currently on screen?

// stamp = time of this packet in ms (GPS time), used to measure gaps in the ECU data.
// Values an OBD-II car sends (RallyDash 1.4) instead of the Speeduino's hex: field name -> how to show it.
var OBD_EXTRA = [
    ['load_pct', 'Load', '%', 0], ['batt_v', 'Batt', ' V', 1], ['advance_deg', 'Adv', '\u00B0', 1],
    ['maf_gs', 'MAF', ' g/s', 1], ['oil_c', 'Oil', '\u00B0C', 0], ['kmh', 'Car', ' km/h', 0]
];
function obdNum(p, k) {
    if (!p || p[k] === undefined || p[k] === null || p[k] === '') return null;
    var v = parseFloat(p[k]);
    return isFinite(v) ? v : null;
}
function hasObd(p) {
    return ['rpm', 'clt_c', 'iat_c', 'tps_pct', 'map_kpa', 'afr', 'load_pct', 'batt_v'].some(function (k) { return obdNum(p, k) !== null; });
}
// Fill the gauges from OBD-II fields. Values the car does not offer are left out (gauge blank).
function showObd(p) {
    var rpm = obdNum(p, 'rpm'), clt = obdNum(p, 'clt_c'), iat = obdNum(p, 'iat_c'), afr = obdNum(p, 'afr');
    var tps = obdNum(p, 'tps_pct'), mapKpa = obdNum(p, 'map_kpa');
    if (rpm !== null) Gauges.set('rpm', Math.round(rpm));
    if (clt !== null) Gauges.set('clt', clt);
    if (iat !== null) Gauges.set('iat', iat);
    if (afr !== null) Gauges.set('afr', afr);
    if (mapKpa !== null) Bars.set('engmap', Math.min(100, mapKpa / MAP_BAR_MAX * 100), Math.round(mapKpa) + " kPa");
    if (tps !== null) Bars.set('tps', Math.max(0, Math.min(100, tps)), Math.round(tps) + "%");
    Bars.set('pulse', 0, '--');          // not available over OBD-II
    Bars.set('duty', 0, '--');
    var parts = [];
    OBD_EXTRA.forEach(function (f) {
        var v = obdNum(p, f[0]);
        if (v !== null) parts.push('<span><b style="color:#e8eaed">' + f[1] + '</b> ' + v.toFixed(f[3]) + f[2] + '</span>');
    });
    $('#obdrow').html(parts.join('')).css('display', parts.length ? 'flex' : 'none');
}

// g-meter: the dot shows the peak g since the previous message (RallyDash 1.4.1 and later).
function showGMeter(p) {
    var lon = obdNum(p, 'g_lon'), lat = obdNum(p, 'g_lat');
    if (lon === null && lat === null) { $('#gmeter').css('display', 'none'); return; }
    lon = lon || 0; lat = lat || 0;
    var x = Math.max(-1.45, Math.min(1.45, -lat));      // + to the left -> dot to the left
    var y = Math.max(-1.45, Math.min(1.45, lon));       // braking (negative) -> dot up
    var dot = document.getElementById('gdot');
    if (dot) { dot.setAttribute('cx', x.toFixed(3)); dot.setAttribute('cy', y.toFixed(3)); }
    $('#g-lon').text(Math.abs(lon).toFixed(2) + ' g ' + (lon < -0.05 ? 'braking' : lon > 0.05 ? 'accel' : ''));
    $('#g-lat').text(Math.abs(lat).toFixed(2) + ' g ' + (lat > 0.05 ? 'left' : lat < -0.05 ? 'right' : ''));
    $('#gmeter').css('display', 'flex');
}

function update_dashboard(ecu_data, speed, plotdate, stamp, extra) {
    if (extra) showGMeter(extra);

    // speed comes from the GPS, so it is never affected by gaps in the ECU data
    var spd = parseInt(speed);
    Gauges.set('speed', isNaN(spd) ? 0 : spd);

    $('#infopanel').show();
    $('#infopanel').text((Replay ? 'Replay ' : 'Last update ') + plotdate);

    var now = isFinite(Number(stamp)) ? Number(stamp) : Date.now();

    if (typeof ecu_data === 'string' && ecu_data !== 'NO_DATA' && ecu_data !== "") {

        const ecu_elements = ecu_data.split(",");
        const hx = function (i) { return parseInt(ecu_elements[i], 16); };

        // A short or damaged string would give NaN everywhere: treat it like a gap in the ECU data.
        if (ecu_elements.length < 25 || [4, 5, 6, 7, 10, 14, 15, 19, 20, 21, 24].some(function (i) { return isNaN(hx(i)); })) {
            no_ecu_data = true;
            if (ecuShown && (lastEcuStamp === null || Math.abs(now - lastEcuStamp) > ECU_HOLD_S * 1000)) clearEcu();
            return;
        }
        no_ecu_data = false;
        lastEcuStamp = now;
        ecuShown = true;

        const rpm = hx(15) * 256 + hx(14);
        const pulseUs = hx(21) * 256 + hx(20);            // injector pulse width 1, microseconds
        const mapKpa = hx(5) * 256 + hx(4);               // MAP is 16-bit (low byte 4, high byte 5)
        const tps = hx(24) / 2;                           // byte 24 is TPS in 0.5 % steps (0-200): verified, do not change

        // Injector duty cycle is not in the packet. One engine cycle is 720 degrees = 120000 / rpm ms,
        // so duty % = PW(ms) x squirts per cycle x rpm / 1200.
        const duty = rpm > 0 ? Math.min(100, (pulseUs / 1000) * INJ_SQUIRTS * rpm / 1200) : 0;

        $('#obdrow').css('display', 'none');
        Gauges.set('rpm', rpm);
        Gauges.set('clt', hx(7) - 40);
        Gauges.set('iat', hx(6) - 40);
        Gauges.set('afr', hx(10) / 10);
        Gauges.set('afrt', hx(19) / 10);

        Bars.set('engmap', Math.min(100, mapKpa / MAP_BAR_MAX * 100), mapKpa + " kPa");
        Bars.set('tps', tps, Math.round(tps) + "%");
        Bars.set('duty', duty, Math.round(duty) + "%");
        Bars.set('pulse', Math.min(100, (pulseUs / 40000) * 100), (pulseUs / 1000).toFixed(1) + " ms");

    } else if (extra && hasObd(extra)) {
        // an OBD-II car: readable fields instead of the Speeduino's hex
        no_ecu_data = false;
        lastEcuStamp = now;
        ecuShown = true;
        showObd(extra);
    } else {
        no_ecu_data = true;
        // Short gap: keep showing the last engine values (no flicker).
        // Long gap, or we have jumped to a different moment in a replay: blank the engine gauges only.
        if (ecuShown && (lastEcuStamp === null || Math.abs(now - lastEcuStamp) > ECU_HOLD_S * 1000)) {
            clearEcu();
        }
    }
}


// blank the engine gauges and bars (speed is left alone - it comes from the GPS)
function clearEcu() {
    ['rpm', 'clt', 'iat', 'afr', 'afrt'].forEach(function (id) { Gauges.set(id, null); });
    Bars.clear();
    $('#obdrow').css('display', 'none');
    ecuShown = false;
    no_ecu_data = true;
}

// blank everything, including speed (no data at all)
function clearDash() {
    Gauges.clear();
    Bars.clear();
    $('#obdrow').css('display', 'none');
    $('#gmeter').css('display', 'none');
    lastEcuStamp = null;
    ecuShown = false;
    no_ecu_data = true;
}


function updatemap() {

    if (typeof gps_data === "undefined" || gps_data == null || !marker) {
        return;
    }

    var lat = Number(gps_data.payload.lat), lng = Number(gps_data.payload.long);
    var ts = Number(gps_data.gps_time);              // milliseconds
    if (isFinite(lat) && isFinite(lng) && ts !== liveLastStamp) {
        if (LIVE_SMOOTH) liveFeed(gps_data);      // drawn smoothly, slightly behind real time
        else moveVehicle(lat, lng);               // jump to each reading
        liveLastStamp = ts;
    }

    var ageS = (Date.now() - ts) / 1000;
    var infopanel = $('#infopanel');
    infopanel.show();

    if (ageS > NO_DATA_AFTER_S) {
        clearDash();
        infopanel.text("No data");
        setConn('down');
        return;
    }

    var stamp = hhmmss(new Date(ts));
    update_dashboard(gps_data.payload.ecu, parseInt(gps_data.payload.speed),
        stamp + (ageS > LIVE_AGE_S ? " \u00B7 " + humanAge(ageS) + " ago" : ""), ts, gps_data.payload);

    if (!socket_connected) {
        infopanel.text("Connection lost \u00B7 last update " + stamp);
        setConn('down');
    } else {
        setConn(ageS > LIVE_AGE_S ? 'stale' : 'live');
    }
}


function callAPI(ajaxurl,type,contentType,dataType) {

    // A plain GET with no custom headers is a "simple" request, so the browser does not send a CORS
    // preflight first. (It used to send Access-Control-Allow-Origin, which is a response header, and a
    // JSON content type with no body; both forced a preflight on every call.)
    return   $.ajax({
        url: ajaxurl,
        type: type,
        dataType: dataType || 'json'
    })

}
// The map opens on an overview (no one's location) and zooms in on the car once it has a position.
var mapOverview = false;
function centreOn(p) {
    if (mapOverview) { mapOverview = false; map.setZoom(17); }
    map.setCenter(p);
}
async function initMap(lat, long, zoom) {
    mapOverview = !!zoom && zoom < 12;
    // Request needed libraries.
    await google.maps.importLibrary("maps");
    await google.maps.importLibrary("marker");

    var small = window.matchMedia && window.matchMedia('(max-width: 768px)').matches;

    map = new google.maps.Map(document.getElementById("map"), {
        zoom: zoom || 17,
        center: {lat: Number(lat), lng: Number(long)},
        mapId: "rally_track",
        gestureHandling: 'greedy',          // one finger pans (the page never scrolls)
        clickableIcons: false,
        keyboardShortcuts: false,
        zoomControl: !small,                // phones pinch to zoom
        zoomControlOptions: {position: google.maps.ControlPosition.RIGHT_CENTER},
        scaleControl: !small,
        mapTypeId: chosenMapType(),         // as last chosen with the Satellite / Terrain switches
        mapTypeControl: false,              // the toolbar's Satellite and Terrain switches do this
        streetViewControl: false,
        fullscreenControl: false,
        rotateControl: false
    });

    // blue breadcrumb of where the vehicle has been (live), amber recorded route (replay)
    vehicleTrail = new google.maps.Polyline({map: show_route ? map : null, path: [], strokeColor: '#3b9cff', strokeOpacity: .85, strokeWeight: 4, zIndex: 1});
    replayRoute = new google.maps.Polyline({map: show_route ? map : null, path: [], strokeColor: '#ffb020', strokeOpacity: .75, strokeWeight: 4, zIndex: 0});

    marker = new google.maps.Marker({
        position: new google.maps.LatLng(lat, long),
        map: map,
        icon: vehicleIcon(0),
        zIndex: 10
    });

    // panning by hand switches "keep centred" off; the pill's Re-centre button turns it back on
    map.addListener('dragstart', function () {
        setKeepCentred(false);
    });
}


function playSelectedFile(event) {
    var file = this.files[0]
    var type = file.type
    var videoNode = document.querySelector('video')
    var canPlay = videoNode.canPlayType(type)
    if (canPlay === '') canPlay = 'no'
    var message = 'Can play type "' + type + '": ' + canPlay
    var isError = canPlay === 'no'

    if (isError) {
        return
    }

    var fileURL = URL.createObjectURL(file)
    videoNode.src = fileURL
}


/* ------------------------------------------------------------------ */
/*  Map / vehicle helpers                                              */
/* ------------------------------------------------------------------ */

var vehicleTrail = null, replayRoute = null;
var live_anim = null;
// Live view draws the car LIVE_DELAY_MS behind the newest fix, moving through every fix (the message's own and
// the ones in "pts") at the time it was taken. If messages stop, it carries on along the last heading at the last
// speed for up to 2 s, then waits. Override with live_delay_ms in setglobal.js.
var LIVE_DELAY_MS = (typeof live_delay_ms !== 'undefined') ? Math.max(0, Number(live_delay_ms) || 0) : 1500;
var LIVE_EXTRAP_MS = 2000;
var liveBuf = [], liveT = null, liveNewestWall = null, liveLastFrame = null, live_render = null;

function liveFeed(item) {
    var p = item.payload || {}, tb = itemTime(item, p);
    var pts = parsePts(p.pts, tb);
    pts.push({t: tb, lat: Number(p.lat), lng: Number(p.long), mph: parseFloat(p.speed)});
    var last = liveBuf.length ? liveBuf[liveBuf.length - 1].t : -Infinity;
    pts.forEach(function (pt) {
        // only fixes newer than the newest held (a late backlog is history, not live)
        if (pt.t > last && isFinite(pt.lat) && isFinite(pt.lng)) { liveBuf.push(pt); last = pt.t; }
    });
    if (!liveBuf.length) return;
    liveNewestWall = performance.now();
    var newest = liveBuf[liveBuf.length - 1].t;
    while (liveBuf.length > 2 && liveBuf[0].t < newest - 120000) liveBuf.shift();
    if (!live_render && typeof requestAnimationFrame === 'function') {
        liveLastFrame = null;
        live_render = requestAnimationFrame(liveFrame);
    }
}

// Where the car was at GPS time T (interpolated between fixes; extrapolated up to 2 s past the newest).
function livePosAt(T) {
    var b = liveBuf, n = b.length;
    if (!n) return null;
    if (T <= b[0].t) return {lat: b[0].lat, lng: b[0].lng, h: null};
    var last = b[n - 1];
    if (T >= last.t) {
        var prev = null;
        for (var k = n - 2; k >= 0 && last.t - b[k].t <= 5000; k--) {
            if (distanceM(b[k].lat, b[k].lng, last.lat, last.lng) >= 3) { prev = b[k]; break; }
        }
        var mps = isFinite(last.mph) ? last.mph * 0.44704 : 0;
        if (!prev || mps < 1) return {lat: last.lat, lng: last.lng, h: null};
        var h = bearingDeg(prev.lat, prev.lng, last.lat, last.lng);
        var q = destPoint(last.lat, last.lng, h, mps * Math.min(T - last.t, LIVE_EXTRAP_MS) / 1000);
        return {lat: q.lat, lng: q.lng, h: h};
    }
    var lo = 0, hi = n - 1;
    while (hi - lo > 1) { var mid = (lo + hi) >> 1; if (b[mid].t <= T) lo = mid; else hi = mid; }
    var a = b[lo], c = b[hi];
    var f = (T - a.t) / (c.t - a.t);
    if (c.t - a.t > 10000) f = 0;                 // across a dropout: wait at the last fix, do not crawl
    var hd = distanceM(a.lat, a.lng, c.lat, c.lng) >= 2 ? bearingDeg(a.lat, a.lng, c.lat, c.lng) : null;
    return {lat: a.lat + (c.lat - a.lat) * f, lng: a.lng + (c.lng - a.lng) * f, h: hd};
}

function liveFrame() {
    live_render = null;
    if (Replay || !liveBuf.length) return;
    var now = performance.now();
    var newest = liveBuf[liveBuf.length - 1].t;
    var target = newest - LIVE_DELAY_MS + (now - liveNewestWall);
    if (liveT === null || Math.abs(target - liveT) > 10000) {
        liveT = target;                            // first fix, or back from a hidden tab / long gap
    } else {
        var dt = liveLastFrame === null ? 0 : now - liveLastFrame;
        // run at real time, easing gently towards the target delay as messages arrive early or late
        liveT += dt * (1 + Math.max(-0.3, Math.min(0.3, (target - liveT) / 3000)));
    }
    liveLastFrame = now;
    var p = livePosAt(liveT);
    if (p) moveVehicle(p.lat, p.lng, {heading: p.h, holdHeading: true});
    live_render = requestAnimationFrame(liveFrame);
}
// Live view: glide the car to each new reading instead of jumping (it is drawn up to one reading behind).
// Override by defining LIVE_SMOOTH in setglobal.js.
var LIVE_SMOOTH = (typeof LIVE_SMOOTH !== 'undefined') ? !!LIVE_SMOOTH : true;
var liveLastStamp = null;          // GPS time of the last live reading the car was moved to
var lastPos = null, lastHeading = null;
var socket_connected = false;

function pad2(n) { return (n < 10 ? "0" : "") + n; }

function hhmmss(d) {
    return pad2(d.getHours()) + ":" + pad2(d.getMinutes()) + ":" + pad2(d.getSeconds());
}

function humanAge(s) {
    if (s < 60) return Math.round(s) + "s";
    if (s < 3600) return Math.round(s / 60) + "m";
    if (s < 86400) return Math.round(s / 3600) + "h";
    return Math.round(s / 86400) + "d";
}

// RallyDash 1.4.1 "pts": the GPS fixes since the previous message, "ms,lat,long,mph;..." with ms relative to gps_ms.
function parsePts(str, base) {
    var out = [];
    if (typeof str !== 'string' || !str || !isFinite(base)) return out;
    str.split(';').forEach(function (e) {
        var f = e.split(',');
        if (f.length < 3) return;
        var dt = parseFloat(f[0]), la = parseFloat(f[1]), lo = parseFloat(f[2]);
        var mph = f.length > 3 ? parseFloat(f[3]) : NaN;
        if (isFinite(dt) && isFinite(la) && isFinite(lo) && !(la === 0 && lo === 0)) out.push({t: base + dt, lat: la, lng: lo, mph: mph});
    });
    out.sort(function (a, b) { return a.t - b.t; });
    return out;
}
// When a reading was taken: the GPS fix time (gps_ms) if the car sends it, else the stored sort key.
function itemTime(item, p) {
    var g = Number(p && p.gps_ms);
    return (isFinite(g) && g > 0) ? g : Number(item.gps_time);
}
// The point d metres from (lat, lng) on bearing h degrees.
function destPoint(lat, lng, h, d) {
    var R = 6371000, br = h * Math.PI / 180, la1 = lat * Math.PI / 180, lo1 = lng * Math.PI / 180, a = d / R;
    var la2 = Math.asin(Math.sin(la1) * Math.cos(a) + Math.cos(la1) * Math.sin(a) * Math.cos(br));
    var lo2 = lo1 + Math.atan2(Math.sin(br) * Math.sin(a) * Math.cos(la1), Math.cos(a) - Math.sin(la1) * Math.sin(la2));
    return {lat: la2 * 180 / Math.PI, lng: lo2 * 180 / Math.PI};
}

function distanceM(lat1, lng1, lat2, lng2) {
    var toRad = Math.PI / 180, R = 6371000;
    var dLat = (lat2 - lat1) * toRad, dLng = (lng2 - lng1) * toRad;
    var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

function bearingDeg(lat1, lng1, lat2, lng2) {
    var toRad = Math.PI / 180;
    var y = Math.sin((lng2 - lng1) * toRad) * Math.cos(lat2 * toRad);
    var x = Math.cos(lat1 * toRad) * Math.sin(lat2 * toRad) -
        Math.sin(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.cos((lng2 - lng1) * toRad);
    return (Math.atan2(y, x) / toRad + 360) % 360;
}

function vehicleIcon(heading) {
    return {
        path: google.maps.SymbolPath.FORWARD_CLOSED_ARROW,
        scale: 6,
        rotation: heading || 0,
        fillColor: '#3b9cff',
        fillOpacity: 1,
        strokeColor: '#ffffff',
        strokeWeight: 2
    };
}

// Move the marker, point it the way it is travelling, extend the breadcrumb, keep the map centred.
function moveVehicle(lat, lng, opts) {
    if (!marker || !map || !isFinite(lat) || !isFinite(lng)) return;

    var pos = new google.maps.LatLng(lat, lng);
    var heading = (opts && opts.heading != null) ? opts.heading : null;

    if (lastPos === null) {
        lastPos = {lat: lat, lng: lng};
        if (!Replay && vehicleTrail) vehicleTrail.getPath().push(pos);
    } else {
        var d = distanceM(lastPos.lat, lastPos.lng, lat, lng);
        if (d >= 2) {                                    // ignore GPS jitter when stationary
            if (heading === null && d >= 3 && !(opts && opts.holdHeading)) heading = bearingDeg(lastPos.lat, lastPos.lng, lat, lng);
            if (!Replay && vehicleTrail) {
                var path = vehicleTrail.getPath();
                path.push(pos);
                if (path.getLength() > TRAIL_MAX) path.removeAt(0);
            }
            lastPos = {lat: lat, lng: lng};
        }
    }

    if (heading !== null && heading !== lastHeading) {
        lastHeading = heading;
        marker.setIcon(vehicleIcon(heading));
    }

    // glide from where the car is drawn now to the new point, or jump straight there
    if (live_anim) { cancelAnimationFrame(live_anim); live_anim = null; }
    var glideMs = (opts && opts.glideMs) || 0;
    var from = marker.getPosition && marker.getPosition();
    if (glideMs > 0 && from && typeof requestAnimationFrame === 'function') {
        var fLat = from.lat(), fLng = from.lng(), t0 = null;
        var step = function (ts) {
            if (t0 === null) t0 = ts;
            var f = Math.min(1, (ts - t0) / glideMs);
            var p = new google.maps.LatLng(fLat + (lat - fLat) * f, fLng + (lng - fLng) * f);
            marker.setPosition(p);
            if (keep_centred) centreOn(p);
            live_anim = (f < 1) ? requestAnimationFrame(step) : null;
        };
        live_anim = requestAnimationFrame(step);
    } else {
        marker.setPosition(pos);
        if (keep_centred) centreOn(pos);
    }
}

function resetVehicleTrack() {
    lastPos = null;
    liveLastStamp = null;
    liveBuf = []; liveT = null; liveNewestWall = null;
    if (live_render) { cancelAnimationFrame(live_render); live_render = null; }
    if (live_anim) { cancelAnimationFrame(live_anim); live_anim = null; }
    if (vehicleTrail) vehicleTrail.setPath([]);
}

// The loaded replay drawn as one line per run (a run ends at a silence longer than REPLAY_RUN_GAP_S).
// Each run has a visible line and a wide invisible one on top, so it is easy to tap on a phone.
var REPLAY_COLOURS = ['#ffb020', '#ff5a5f', '#b36bff', '#2ec4b6', '#ff8fd1', '#9bd13b'];
var replayRuns = [];          // [{first, last, colour, line, hit}]
var replayRunOf = null;       // run number of each reading
var replayPicker = null;      // the "passed here several times" popup

function drawReplayRoute() {
    clearReplayRoute();
    replayHeadCache = null;
    var n = replayCount();
    if (!n || !map) return;

    replayRunOf = new Int32Array(n);
    var run = null, gapMs = REPLAY_RUN_GAP_S * 1000;
    for (var i = 0; i < n; i++) {
        if (!run || replayTime(i) - replayTime(i - 1) > gapMs) {
            run = {first: i, last: i};
            replayRuns.push(run);
        }
        run.last = i;
        replayRunOf[i] = replayRuns.length - 1;
    }

    replayRuns.forEach(function (r, idx) {
        var path = [];
        for (var k = r.first; k <= r.last; k++) path.push(replayLatLng(k));
        r.colour = REPLAY_COLOURS[idx % REPLAY_COLOURS.length];
        r.line = new google.maps.Polyline({map: show_route ? map : null, path: path, strokeColor: r.colour,
            strokeOpacity: .8, strokeWeight: 4, zIndex: 1});
        r.hit = new google.maps.Polyline({map: show_route ? map : null, path: path, strokeColor: r.colour,
            strokeOpacity: 0.01, strokeWeight: 22, zIndex: 2});
        [r.line, r.hit].forEach(function (pl) {
            pl.addListener('click', function (e) { if (e && e.latLng) replayClickAt(e.latLng); });
        });
    });
}

function clearReplayRoute() {
    if (typeof clearReplayEvents === 'function') clearReplayEvents();
    if (replayRoute) replayRoute.setPath([]);
    replayRuns.forEach(function (r) {
        if (r.line) r.line.setMap(null);
        if (r.hit) r.hit.setMap(null);
    });
    replayRuns = [];
    replayRunOf = null;
    if (replayPicker) { replayPicker.close(); replayPicker = null; }
}

// Zoom the map to show the whole loaded replay.
function replayFitRoute() {
    var n = replayCount();
    if (!n || !map || n < 2) return;
    var b = new google.maps.LatLngBounds();
    var step = Math.max(1, Math.floor(n / 2000));
    for (var i = 0; i < n; i += step) b.extend(replayLatLng(i));
    b.extend(replayLatLng(n - 1));
    map.fitBounds(b);
}

// Tapped the route: find every time the car passed this spot. One pass: play from there.
// More than one (a place visited again): ask which.
function replayClickAt(latLng) {
    var n = replayCount();
    if (!n) return;
    var lat = latLng.lat(), lng = latLng.lng();

    // tolerance: about 20 screen pixels at the current zoom, at least 15 m
    var zoom = (map && map.getZoom && map.getZoom()) || 15;
    var mPerPx = 156543.03392 * Math.cos(lat * Math.PI / 180) / Math.pow(2, zoom);
    var tol = Math.max(15, 20 * mPerPx);

    // flat x/y in metres around the tap (accurate over these short distances)
    var kx = 111320 * Math.cos(lat * Math.PI / 180), ky = 110540;
    function xy(k) { var p = replayLatLng(k); return [(p.lng - lng) * kx, (p.lat - lat) * ky]; }

    // distance from the tap to each recorded segment of the same run
    var passes = [], cur = null;
    for (var i = 0; i < n; i++) {
        var a = xy(i), d, at = i;
        if (i + 1 < n && replayRunOf[i + 1] === replayRunOf[i]) {
            var b = xy(i + 1), dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy;
            var t = L > 0 ? Math.max(0, Math.min(1, -(a[0] * dx + a[1] * dy) / L)) : 0;
            d = Math.hypot(a[0] + t * dx, a[1] + t * dy);
            if (t > 0.5) at = i + 1;
        } else {
            d = Math.hypot(a[0], a[1]);
        }
        if (d <= tol) {
            if (cur && i <= cur.end + 1) {
                cur.end = i;
                if (d < cur.d) { cur.d = d; cur.at = at; }
            } else {
                cur = {start: i, end: i, d: d, at: at};
                passes.push(cur);
            }
        }
    }
    // GPS wobble at the edge of the circle can split one pass in two: join passes under 30 s apart in the same run
    var merged = [];
    passes.forEach(function (p) {
        var last = merged[merged.length - 1];
        if (last && replayRunOf[p.start] === replayRunOf[last.end] && replayTime(p.start) - replayTime(last.end) < 30000) {
            last.end = p.end;
            if (p.d < last.d) { last.d = p.d; last.at = p.at; }
        } else {
            merged.push(p);
        }
    });

    if (!merged.length) return;
    if (merged.length === 1) { replayStartFrom(merged[0].at); return; }
    replayChoosePass(latLng, merged);
}

function replayStartFrom(i) {
    if (replayPicker) { replayPicker.close(); replayPicker = null; }
    replayCancelTimer();
    replayShow(i);
    replayPlay();
}

// Popup listing each time the car passed the tapped spot.
function replayChoosePass(latLng, passes) {
    if (replayPicker) replayPicker.close();
    var first = replayTime(0), lastT = replayTime(replayCount() - 1);
    var multiDay = new Date(first).toDateString() !== new Date(lastT).toDateString();
    var box = document.createElement('div');
    box.style.cssText = 'font:13px/1.3 system-ui,sans-serif;color:#222;max-height:220px;overflow:auto';
    var h = document.createElement('div');
    h.textContent = 'Passed here ' + passes.length + ' times. Play from:';
    h.style.cssText = 'font-weight:600;margin-bottom:6px';
    box.appendChild(h);
    passes.slice(0, 20).forEach(function (p) {
        var d = new Date(replayTime(p.at));
        var run = replayRuns[replayRunOf[p.at]];
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.style.cssText = 'display:flex;align-items:center;gap:8px;width:100%;margin:3px 0;padding:7px 10px;' +
            'border:1px solid #ccc;border-radius:6px;background:#fff;cursor:pointer;font:inherit;text-align:left';
        var dot = document.createElement('span');
        dot.style.cssText = 'width:12px;height:12px;border-radius:50%;flex:none;background:' + (run ? run.colour : '#999');
        var txt = document.createElement('span');
        txt.textContent = (multiDay ? d.toLocaleDateString(undefined, {weekday: 'short', day: 'numeric'}) + ' ' : '') +
            hhmmss(d) + (replayRuns.length > 1 ? '  (run ' + (replayRunOf[p.at] + 1) + ')' : '');
        btn.appendChild(dot);
        btn.appendChild(txt);
        btn.addEventListener('click', function () { replayStartFrom(p.at); });
        box.appendChild(btn);
    });
    replayPicker = new google.maps.InfoWindow({content: box, position: latLng});
    replayPicker.open({map: map});
}

// Route lines on or off. SHOW_ROUTE in setglobal.js sets the default; the toolbar choice is remembered.
// The lines keep collecting points while hidden, so switching them back on shows the full trail.
var show_route = true;
function routePref() {
    try {
        var v = localStorage.getItem('ui.route');
        if (v === '1' || v === '0') return v === '1';
    } catch (e) {}
    return (typeof SHOW_ROUTE !== 'undefined') ? !!SHOW_ROUTE : true;
}
function setShowRoute(v, remember) {
    show_route = !!v;
    $('#routecheck').prop('checked', show_route);
    var m = show_route ? map : null;
    if (vehicleTrail) vehicleTrail.setMap(m);
    if (replayRoute) replayRoute.setMap(m);
    replayRuns.forEach(function (r) { if (r.line) r.line.setMap(m); if (r.hit) r.hit.setMap(m); });
    if (!show_route && replayPicker) { replayPicker.close(); replayPicker = null; }
    if (remember) { try { localStorage.setItem('ui.route', show_route ? '1' : '0'); } catch (e) {} }
}

function chosenMapType() {
    return $('#satcheck').is(':checked') ? 'hybrid' : $('#terraincheck').is(':checked') ? 'terrain' : 'roadmap';
}
function applyMapType(remember) {
    var t = chosenMapType();
    if (typeof map !== 'undefined' && map && map.setMapTypeId) map.setMapTypeId(t);
    if (remember) { try { localStorage.setItem('ui.maptype', t); } catch (e) { /* private window */ } }
}

function setKeepCentred(v) {
    keep_centred = !!v;
    $('#keepcentred').prop('checked', keep_centred);
    if (keep_centred && marker && map) map.panTo(marker.getPosition());
}

// connection indicator in the top pill: wait | live | stale | down | replay
function setConn(state) {
    var dot = document.getElementById('statusdot');
    if (dot) dot.className = 'dot dot-' + state;
}

// Short reason for a failed socket.io connection, e.g. " (HTTP 502)" or " (xhr poll error)".
// For a failed long-poll request socket.io puts the HTTP status code in err.description.
function describeSocketError(err) {
    if (!err) return '';
    var d = err.description;
    if (typeof d === 'number' && d > 0) return ' (HTTP ' + d + ')';
    if (typeof err.message === 'string' && err.message) return ' (' + err.message + ')';
    return '';
}

/* ------------------------------------------------------------------ */
/*  Live data by polling the get_location API (live_source = 'poll')   */
/* ------------------------------------------------------------------ */

var DEFAULT_POLL_URL = "https://6a4tnzhrte.execute-api.eu-west-1.amazonaws.com/test/get_location?c=1";
var pollSeq = 0, pollBusy = false, pollFailures = 0, pollTick = null, mapPollTimer = null;

function liveSource() {
    // 'poll' (or 'polling', any capitals, stray spaces) = ask the API; anything else = socket.io
    return (typeof live_source !== 'undefined' && /^poll(ing)?$/i.test(String(live_source).trim())) ? 'poll' : 'socket';
}

// DynamoDB's typed form ({"S": "x"}, {"N": "1"}, {"M": {...}}) -> plain values
function fromDynamo(v) {
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map(fromDynamo);
    var keys = Object.keys(v);
    if (keys.length === 1) {
        var k = keys[0], x = v[k];
        if (k === 'S' || k === 'N' || k === 'BOOL') return x;
        if (k === 'NULL') return null;
        if (k === 'L' && Array.isArray(x)) return x.map(fromDynamo);
        if (k === 'M' && x && typeof x === 'object') {
            var m = {};
            Object.keys(x).forEach(function (kk) { m[kk] = fromDynamo(x[kk]); });
            return m;
        }
    }
    var out = {};
    keys.forEach(function (kk) { out[kk] = fromDynamo(v[kk]); });
    return out;
}

// Accepts the shapes this API is likely to return and gives back {gps_time, payload:{lat,long,speed,ecu}} or null:
//   a plain reading, an API Gateway wrapper {statusCode, body}, DynamoDB typed JSON, {Items:[...]}, or a list
function normaliseLocation(raw, depth) {
    depth = depth || 0;
    if (depth > 4 || raw === null || raw === undefined) return null;
    if (typeof raw === 'string') {
        try { return normaliseLocation(JSON.parse(raw), depth + 1); } catch (e) { return null; }
    }
    if (Array.isArray(raw)) {
        var best = null;
        raw.forEach(function (r) {
            var n = normaliseLocation(r, depth + 1);
            if (n && (!best || Number(n.gps_time) > Number(best.gps_time))) best = n;
        });
        return best;
    }
    if (typeof raw !== 'object') return null;
    if (raw.body !== undefined && raw.body !== null) {
        var inner = normaliseLocation(raw.body, depth + 1);
        if (inner) return inner;
    }
    if (raw.Items !== undefined) return normaliseLocation(raw.Items, depth + 1);
    var item = fromDynamo(raw);
    if (item && item.payload && item.payload.lat !== undefined && item.payload.long !== undefined && isFinite(Number(item.gps_time))) return item;
    return null;
}

function stopPolling() {
    pollSeq++;                // anything still in flight is ignored when it finishes
    pollBusy = false;
    pollTick = null;
    if (mapPollTimer) { clearInterval(mapPollTimer); }
    mapPollTimer = null;
}

function startPolling() {
    stopPolling();
    var url = (typeof live_poll_url !== 'undefined' && live_poll_url) ? live_poll_url : DEFAULT_POLL_URL;
    try {                                 // ask for the chosen car (replaces the c=1 in the address)
        var pu = new URL(url, window.location.href);
        pu.searchParams.set('c', currentVehicle());
        url = pu.toString();
    } catch (e) { /* leave the address as it is */ }
    var every = Math.max(50, Number(typeof live_poll_ms !== 'undefined' ? live_poll_ms : 1000) || 1000);
    var seq = ++pollSeq;
    pollFailures = 0;

    function failed(e) {
        if (seq !== pollSeq) return;
        var why = (e && e.name === 'AbortError') ? 'timed out' : (e && e.name === 'TypeError') ? 'network error' : (e && e.message ? e.message : 'failed');
        if (why !== 'HTTP 404') {        // 404: the service answered, the car just has nothing yet
            pollFailures++;
            console.warn('Location poll failed:', e);
            if (pollFailures >= 3) { socket_connected = false; setConn('down'); }     // a single blip is ignored
        }
        if (!gps_data) {
            if (why === 'HTTP 404') {
                // the car is yours but has never sent a position: not an error
                $('#infopanel').show().text('No position from ' + vehicleName(currentVehicle()) + ' yet. It shows here once '
                    + 'the car\u2019s controller is on, registered and has a GPS fix.');
                $("#spinner").hide();
            } else {
                $('#infopanel').show().text('Cannot read location data (' + why + ')...');
            }
        }
    }

    function tick() {
        if (seq !== pollSeq || pollBusy || Replay || document.hidden) return;     // never pile up requests
        pollBusy = true;
        var ctl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
        var timer = ctl ? setTimeout(function () { ctl.abort(); }, 10000) : null;
        fetch(url, ctl ? {signal: ctl.signal} : undefined).then(function (res) {
            if (!res.ok) throw new Error('HTTP ' + res.status);
            return res.json();
        }).then(function (raw) {
            var item = normaliseLocation(raw);
            if (!item) {
                var txt = typeof raw === 'string' ? raw : JSON.stringify(raw);
                throw new Error('unexpected reply: ' + String(txt).slice(0, 60));
            }
            if (seq !== pollSeq) return;
            if (isTest(item.payload) && !showTestData()) {      // simulated data: not shown live
                pollFailures = 0;
                socket_connected = true;
                if (!gps_data) { $('#infopanel').show().text('Only test data from this car right now'); $("#spinner").hide(); }
                return;
            }
            gps_data = item;
            pollFailures = 0;
            socket_connected = true;
        }).catch(failed).then(function () {
            if (timer) clearTimeout(timer);
            if (seq === pollSeq) pollBusy = false;
        });
    }

    pollTick = tick;
    tick();
    mapPollTimer = setInterval(tick, every);
}

// coming back to a hidden tab: fetch straight away instead of waiting for the next tick
document.addEventListener('visibilitychange', function () {
    if (!document.hidden && pollTick) pollTick();
});

// Address of the get_history API (replay data). Override with history_url in setglobal.js,
// for example a Lambda Function URL instead of API Gateway.
var DEFAULT_HISTORY_URL = "https://6a4tnzhrte.execute-api.eu-west-1.amazonaws.com/test/get_history";
function historyUrl() {
    return (typeof history_url !== 'undefined' && history_url) ? String(history_url) : DEFAULT_HISTORY_URL;
}

// What to tell the user when the replay request fails. A 404 really does mean "no data in that window";
// anything else is a different problem and used to be reported as "No Data" too.
function replayErrorMessage(xhr, textStatus) {
    var status = xhr && xhr.status;
    if (textStatus === 'parsererror') return "Could not read the replay data (the reply was not valid JSON). Check history_url in setglobal.js.";
    if (status === 404) return "No Data Found Between These Dates";
    var detail = '';
    try {
        var j = JSON.parse(xhr.responseText);
        if (j && j.detail) detail = ': ' + j.detail;
        else if (j && j.error) detail = ': ' + j.error;
    } catch (e) { /* not JSON */ }
    if (!status) {
        return "Could not reach the replay data service (" + (textStatus === 'timeout' ? 'it timed out' : 'network or CORS problem') + "). Check history_url in setglobal.js.";
    }
    // a bare 5xx with no explanation from the function means the function itself failed:
    // it crashed, ran out of time, or its reply was too big (the usual causes of "Internal Server Error")
    if (status >= 500 && !detail) {
        return "Could not load replay data (HTTP " + status + "). The replay function itself failed or timed out: check its timeout (30 seconds) and its CloudWatch log.";
    }
    return "Could not load replay data (HTTP " + status + detail + ")";
}
