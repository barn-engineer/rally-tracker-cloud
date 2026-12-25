/*
 * setglobal.js - shared settings and state for Rally Tracker.
 * Everything here is referenced by map.js, ui.js or livecam.js; anything unused was removed.
 */

// ---------------------------------------------------------------
//  Settings you are likely to want to change
// ---------------------------------------------------------------

// Where the data comes from: the RallyDash data service, behind sign-in (js/auth.js sets the addresses below from
// these). Everyone sees only the cars they may: their own (admins too). A public link
// (?share=...) shows the cars of the account that made it, without signing in.
live_source = 'poll'
var rd_api_base = "https://account.rally-tracker.co.uk/api";
var rd_auth_domain = "auth.rally-tracker.co.uk";
var rd_client_id = "REPLACED-BY-SETUP";        // setup-accounts.ps1 prints it (or writes it here with -TrackerFolder)
var history_url = "";                          // set by js/auth.js
var live_poll_url = "";
var vehicles_url = "";
const location_server = '';

// Live video (MediaMTX / WHEP) - used by js/livecam.js
// Address of MediaMTX's WebRTC port. Use https://cam.yourdomain.com once Caddy/HTTPS is set up
// (needed if this page is ever served over https).
var livecam_base = "";
// One entry per camera. "path" is the name the Pi publishes to (rtsp://.../cam).
var livecam_streams = [
    {name: "Cam 1", path: "cam"}
    // , {name: "Cam 2", path: "cam2"}
];
// STUN server the browser uses to find its route to MediaMTX.
var iceServers = [{urls: "stun:stun.l.google.com:19302"}];

// Display behaviour - used by js/map.js
// Show "No data" and blank the dashboard when the newest GPS fix is older than this (seconds).
// The old hard-coded value was 20000000 (about 231 days), which is kept until you lower it.
// Something like 120 is typical once the vehicle is reporting live.
var NO_DATA_AFTER_S = 20000000;
// Status dot is green while the newest fix is younger than this many seconds, amber after.
var LIVE_AGE_S = 10;
// How many recent positions the blue breadcrumb trail keeps.
var TRAIL_MAX = 400;

// ---------------------------------------------------------------
//  Shared state (not settings - no need to edit)
// ---------------------------------------------------------------

// map
var map;
var marker;
var keep_centred = true;

// live data
var location_socket;
var gps_data;
var intervalId;
var no_ecu_data = false;
var no_data_count = 0;

// replay
var Replay = false;
var replay_data;
var replay_index = 0;
var replay_pause = false;
var replay_interval;

// video file + sync with replay
var video;
var videosync = false;
var videotimeoffset;
var startgpstime = 0;
var start_video = false;
var base_index = 0;
var sessions_url = "";                         // set by js/auth.js
