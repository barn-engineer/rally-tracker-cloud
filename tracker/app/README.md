# Rally Tracker

A live tracking dashboard for a rally car. It shows the car on a Google Map with a dashboard of engine data, can replay any earlier recording, plays a live camera from the car, and can play a recorded video file in sync with the replay. It works on a computer and on a phone.

## Contents

1. [How it fits together](#1-how-it-fits-together)
2. [What is in this repository](#2-what-is-in-this-repository)
3. [Quick start checklist](#3-quick-start-checklist)
4. [Configuration reference](#4-configuration-reference)
5. [Deploying the web app (nginx on EC2)](#5-deploying-the-web-app-nginx-on-ec2)
6. [The video relay (MediaMTX on AWS)](#6-the-video-relay-mediamtx-on-aws)
7. [The Raspberry Pi camera (ffmpeg)](#7-the-raspberry-pi-camera-ffmpeg)
8. [The sessions list (get_sessions Lambda)](#8-the-sessions-list-get_sessions-lambda)
9. [HTTPS and an AWS load balancer](#9-https-and-an-aws-load-balancer)
10. [Using the app](#10-using-the-app)
11. [Data format reference](#11-data-format-reference)
12. [Updating](#12-updating)
13. [Troubleshooting](#13-troubleshooting)
14. [Security notes](#14-security-notes)
15. [Ideas and known limits](#15-ideas-and-known-limits)

## Sign-in and who sees what (3.37)

From 3.37 the tracker is **behind sign-in**. The data no longer comes from public Lambda addresses: it comes from the
RallyDash data service (project **rallydash-cloud**, `track/track.py`), and every request carries the signed-in
person's token.

- **Signing in**: the RallyDash sign-in page, `auth.rally-tracker.co.uk`, shared with the account site
  (account.rally-tracker.co.uk). Opening the tracker without being signed in goes there, then back.
- **The Menu** (`js/rdnav.js`): the amber *Menu* button, first on the map's toolbar and first in the Control
  Centre's header, opens a panel with everything a customer has: the live map, the Control Centre (or *Add*, when
  the account hasn't got Rally control), each of their cars with its services (or *Choose*), My cars,
  Add a car, Services (and the monthly total), Download the apps, the basket, Account and Sign out. The account
  site's pages open in the same tab, already signed in. A hint points at it the first time. It reads the
  account site's `/api/shop`; without it, the links are still there.
- **Several cars**: the car picker (top right) chooses the car the dashboard, trail and replay follow; the others
  are dots on the map. With two or more, **All cars** zooms out to show them all and stops following one.
- **A public link** shows the tracking only: no Menu.
- **The Control Centre** (`control.html`, Rally control): every car on one map (its dot, number and last 10 minutes),
  the newest stage finish, a card per car, stage times and events. A card or dot opens that car's full dashboard.
- **Who sees what**: an account sees its own cars; admins too see only their own (running RallyDash doesn't show
  customers' tracking); a public link shows the cars of the account that made it; nobody else sees anything. Asking for any other car answers 404.
- **Public links**: an account can make one on the account site (*My cars › Make a public link*):
  `https://rally-tracker.co.uk/?share=<token>`. It shows only that account's cars, live and replays, without
  signing in, and never crew text messages. Replay links made in a public view keep the `share=` part.
- **The files**: `js/rdauth.js` (signing in; the same file as the account site's), `js/auth.js` (sets the data
  addresses, waits for the sign-in, adds the token to every data request, the user menu), and in `js/setglobal.js`:

| Setting | |
|---|---|
| `rd_api_base` | `https://account.rally-tracker.co.uk/api` |
| `rd_auth_domain` | `auth.rally-tracker.co.uk` |
| `rd_client_id` | the tracker's sign-in client ID, printed by rallydash-cloud's `setup-accounts.ps1` (or written here by it with `-TrackerFolder`) |

`history_url`, `live_poll_url`, `vehicles_url` and `sessions_url` are now set by `js/auth.js`; sections 8 and 11
below describe the replies, which are unchanged.

**Switching over** (in this order):
1. Expand the 3.37 update into your deploy folder.
2. In rallydash-cloud: `.\setup-accounts.ps1 -TrackerFolder <your deploy folder>` (makes the sign-in page, the data
   service and the tracker's sign-in client, and writes its ID into `js\setglobal.js`).
3. Deploy as usual: `.\2-deploy-app.ps1 <your deploy folder>`. Check the tracker signed in, and with a public link.
4. Give vehicle "1" an owner on the account site's admin page (*Give to…*) if you still use it.
5. Run `.\6-remove-public-data-urls.ps1` to switch off the old public addresses.

Still public: the **live video** (MediaMTX). Locking it to the same sign-in is the next step.

Words in capitals that start with `YOUR_` (for example `YOUR_ELASTIC_IP`) are placeholders. Replace them with your own values.

---

## 1. How it fits together

```
 IN THE CAR                              AWS                                      VIEWERS

 ESP32 (GPS + Speeduino data) ------>  DynamoDB table (rally_tracker)
                                          |   ^
                                          |   |  get_history (API Gateway) - replay data
                                          |   +--------------------------------------+
                                          |   get_sessions (Lambda) - list of sessions |
                                          v                                            |
                                       Location server (socket.io) -- live data -----> | Browser
                                                                                       | (this app)
 USB camera -> Raspberry Pi            MediaMTX (video relay)                          |
   ffmpeg ---- 4G, RTSP over TCP ---->   WebRTC (WHEP) ------------------------------> |
                                                                                       |
                                       nginx serves this app's files ----------------> |
```

- **Live data** (position, speed, engine readings) comes from the car's ESP32 into DynamoDB. The browser gets the newest reading one of two ways, chosen by the `live_source` setting ([4.1](#41-jssetglobaljs-the-file-you-edit)):
  - **`poll`** (simplest): the browser asks the `get_location` API every second. No extra server is needed and everything is https.
  - **`socket`** (the original): a location server streams each new reading to every open browser using socket.io. It pushes readings as they arrive, but it is one more server to run, and behind a load balancer it needs its own route and target group.
- **Replay** asks an API Gateway endpoint (`get_history`) for a time window of stored readings. The **sessions list** asks a small Lambda (`get_sessions`) which time windows contain data.
- **Live video** is pushed once from a Raspberry Pi to MediaMTX over the 4G link. Each browser then pulls it from MediaMTX over WebRTC, so extra viewers cost nothing on the car's connection.
- **This repository** is the web app (static files) plus the `get_sessions` Lambda. The three Lambda functions in `lambda/` are included. The ESP32 firmware is summarised in [15.2](#152-the-esp32-firmware-what-it-does) below. The DynamoDB ingest and the location server already exist elsewhere and are not documented here, except for what this app expects from them (see [section 11](#11-data-format-reference)).

---

## 2. What is in this repository

```
index.html                 the site's home: the marketing page, with Sign in and Sign up (1.41.0). It also finishes
                           sign-in (the sign-in page comes back to "/") and sends old map links on to /map/
how-it-works.html          the marketing pages' "How it works"
analysis.html              the marketing page for stage analysis, "Coming soon" (1.47.0)
contact.html               Contact us (1.42.0): a form, sent to <rd_api_base>/contact and from there by email (SNS)
map/index.html             the map (map, toolbar, dashboard, replay panel), at /map/ since 1.41.0; its <base href="/">
                           keeps its css/, js/ and links at the site's root, as before
js/site.js                 the marketing pages' Sign in / Sign up / signed-in header, and the old-link hand-over
css/
  dash.css                 layout for desktop and phone
  livecam.css              the floating live-video panel and video-file player
js/
  setglobal.js             SETTINGS - the file you edit for your setup
  map.js                   map, live data, replay, video-file sync
  gauges.js                the SVG gauges and bars (edit GAUGE_DEFS to change them)
  ui.js                    dashboard open/close, replay panel (drag, minimise)
  drag.js                  shared "drag a panel by its handle" helper
  sessions.js              the "Recorded sessions" list in the replay panel
  livecam.js               live video player (WebRTC / WHEP)
  rdauth.js                signing in with the RallyDash sign-in page (the same file as the account site's)
  auth.js                  sign-in for this site: data addresses, the token on every data request, who's signed in
  rdnav.js                 the Menu: the map, Control Centre, cars and their services, services, apps, account
about/                     the marketing pages' screenshots (about/img/); /about/ and /about/how-it-works.html only
                           forward to the new addresses (/ and /how-it-works.html)
tools/
  speeduino_test.py        PC test script for reading the Speeduino's secondary serial port
camstream/                 (separate zip) Raspberry Pi app: USB camera to MediaMTX with button, LED, test card, adaptive quality
```

From 3.37 there is no `lambda/` folder: the old public functions (get_location, get_history, get_sessions,
get_vehicles) are replaced by the RallyDash data service in the **rallydash-cloud** project (`track/track.py`), behind
sign-in. Sections 8 and 11 still describe the replies, which are unchanged.

The app has no build step and no installed dependencies. It loads jQuery, socket.io and the Google Maps API from their CDNs.

### Files from earlier versions that are no longer used

You can delete these from the repository: `css/map.css`, `js/streaming.js`, `js/streaming-working.js`, `js/janus.js`, the `video/` folder (Janus demos), `js/knob*.js`, `css/knob*.css`, `stream1.html`, `stream2.html`, `popout.html`, `index.html.2103`, `scale.py`, and `replay/index.html` (an old page that does not work with the current `map.js`).

Do not commit `node_modules/`. Add it to a `.gitignore` file.

---

## 3. Quick start checklist

1. **Web app:** put the files on a web server ([section 5](#5-deploying-the-web-app-nginx-on-ec2)) and edit `js/setglobal.js` ([section 4](#4-configuration-reference)).
2. **Google Maps:** make sure your API key allows your site's address ([section 5.4](#54-google-maps-api-key)).
3. **Video relay:** install MediaMTX and open its ports ([section 6](#6-the-video-relay-mediamtx-on-aws)).
4. **Live data:** choose `live_source = 'poll'` (needs nothing extra) or `'socket'` (needs the location server running and reachable). See [4.1](#41-jssetglobaljs-the-file-you-edit).
5. **Camera:** set up the Raspberry Pi so it publishes to MediaMTX ([section 7](#7-the-raspberry-pi-camera-ffmpeg)). Test with a test card first.
6. **Sessions list (optional):** deploy the `get_sessions` Lambda ([section 8](#8-the-sessions-list-get_sessions-lambda)).
7. **HTTPS (optional but recommended):** put an AWS load balancer in front ([section 9](#9-https-and-an-aws-load-balancer)).

---

## 4. Configuration reference

### 4.1 `js/setglobal.js` (the file you edit)

| Setting | Default | What it does |
|---|---|---|
| `live_source` | `'socket'` | How live readings reach the page: `'poll'` asks the `get_location` API every `live_poll_ms`; `'socket'` uses the socket.io location server. **Use `'poll'` if you have no location server, or are finding it hard to reach through a load balancer.** Poll mode never needs `location_server`. Capitals and `'polling'` are accepted. To see which source is in use, press F12 and read the Console: it says `Live data: polling ...` or `Live data: socket.io server ...` when the page loads. |
| `live_poll_ms` | `1000` | Poll mode only: how often to ask, in milliseconds (minimum 50). Readings can be up to this old. |
| `live_poll_url` | the `get_location` address in `js/map.js` | Poll mode only (optional): a different API address. |
| `location_server` | `'http://52.50.198.174:5050'` | **Socket mode only.** Where live data is streamed from (socket.io). A full address, or `''` for "the same address as this page" (used with a load balancer). **An https page needs an `https://` address.** |
| `location_socket_options` | `{}` | Socket mode only. Optional socket.io settings, for example `{transports: ['websocket']}` or `{path: '/live/socket.io'}`. |
| `livecam_base` | `"http://YOUR_ELASTIC_IP:8889"` | MediaMTX's WebRTC address. A full address, or `""` for the same address as the page. **An https page needs an `https://` address.** While it still contains `YOUR_`, the video panel says "not configured". |
| `livecam_streams` | one camera: `{name: "Cam 1", path: "cam"}` | One entry per camera. `path` is the name the Pi publishes to (`rtsp://.../cam`). Add `{name: "Cam 2", path: "cam2"}` for a second camera. |
| `iceServers` | Google's public STUN server | Helps the browser find a route to MediaMTX. |
| `NO_DATA_AFTER_S` | `20000000` (about 231 days) | If the newest GPS reading is older than this many seconds, the dashboard blanks and says "No data". The default effectively never triggers; **about `120` is typical once the car reports live.** |
| `LIVE_AGE_S` | `10` | The status dot is green while the newest reading is younger than this many seconds, amber after. Raise it if your ESP32 reports less often. |
| `TRAIL_MAX` | `400` | How many recent positions the blue breadcrumb trail keeps. |
| `ECU_HOLD_S` | `3` | When engine (ECU) data has a gap, the last engine values stay on screen this many seconds before the engine gauges blank. Speed is never blanked by this. |
| `DASH_START_OPEN` | `false` | `true` makes the dashboard start open on a computer. Phones always start closed. |
| `INJ_SQUIRTS` | `1` | Injector squirts per engine cycle, used to work out the DC (duty cycle) bar. Match "Squirts per cycle" in TunerStudio. |
| `MAP_BAR_MAX` | `240` | The MAP value in kPa that fills the MAP bar. About `110` suits a non-turbo engine. |
| `REPLAY_MAX_GAP_S` | `3` | Replay: gaps in the recording longer than this many seconds are shortened to it. |
| `REPLAY_SMOOTH` | `true` | Replay: the car glides along the recorded route between readings. `false` makes it jump from reading to reading. |
| `LIVE_SMOOTH` | `true` | Live view: the car moves smoothly through every GPS fix, `live_delay_ms` behind real time. `false` makes it jump to each reading as it arrives. |
| `REPLAY_RUN_GAP_S` | `120` | Replay: a silence longer than this many seconds starts a new run, drawn as a separate line in its own colour. |
| `vehicles_url` | not set | The `get_vehicles` function's address (see "Several vehicles" below). Set it and the app lists the cars in `RallyVehicles`, shows a vehicle picker, and draws the other cars on the live map. Not set: the app shows car `1` only, as before. |
| `fleet_poll_ms` | `3000` | How often (ms) the live map refreshes the other cars' positions. The chosen car still updates every `live_poll_ms`. |
| `live_delay_ms` | `1500` | Live view draws the chosen car this far behind its newest GPS fix, so it can move smoothly through every fix (see "RallyDash 1.4 data" below). `0` = as soon as data arrives. |
| `show_test_data` | `false` | `true` shows messages marked as simulated (`test = "1"`) on the live map, the other cars and in replays. |
| `alert_after` | `['impact', 'spin']` | Which triggers of a `possible_off` raise the red alert. Add `'stop'` to alert after a hard stop too. |
| `SHOW_ROUTE` | `true` | Whether the route lines (blue live trail, amber replay route) start shown. Once someone uses the toolbar button, their choice is remembered in that browser instead. |

Anything else in that file is internal state, not a setting.

Optional settings are read if you add them to `setglobal.js`:

| Setting | Default | What it does |
|---|---|---|
| `history_url` | the API Gateway `get_history` address in `js/map.js` | The address replay data is fetched from. Set it to a Lambda Function URL to call the function directly (see [8.6](#86-calling-lambda-functions-directly-instead-of-api-gateway-optional)). The app adds `?c=1&s=...&f=...` itself. |
| `sessions_url` | the `get_sessions` address in `js/sessions.js` | The address of your `get_sessions` endpoint (usually a Lambda Function URL, see [section 8](#8-the-sessions-list-get_sessions-lambda)). |
| `sessions_car` | `1` | The car/device number (the `c=1` in the API addresses). |

### 4.2 Advanced overrides

Define these (before the scripts load, for example in `setglobal.js`) only if you need to.

| Setting | Defaults | Notes |
|---|---|---|
| `livecam_config` | `gatherMs 1500`, `postTimeoutMs 8000`, `retryMinMs 2000`, `retryMaxMs 10000`, `stallMs 6000`, `discMs 5000`, `mobileQuery '(max-width: 768px)'` | Video timing. For example `var livecam_config = {stallMs: 8000};`. |
| `sessions_config` | `gapS 120`, `daysPerPage 7`, `maxEmptyPages 4`, `minBlockS 10`, `maxSegmentS 3600`, `earliest 1704067200` (1 Jan 2024), `timeoutMs 30000` | Sessions list. `gapS` is how long a silence ends a session. `maxSegmentS` must not exceed the largest replay Duration option (now 24 hours, so up to `86400`; for example `var sessions_config = {maxSegmentS: 43200};` to load sessions of up to 12 hours in one go). |
| `GAUGE_DEFS` | in `js/gauges.js` | Each gauge's range, units and colour zones. Edit it there. The speed gauge is 0 to 100 with no unit, because the unit your ESP32 sends is not recorded anywhere. |

### 4.3 Values that are written into the code

| Where | What | When to change it |
|---|---|---|
| `map/index.html` | The Google Maps API key | New key. Restrict it to your site (see [14](#14-security-notes)). |
| `map/index.html` (bottom) | `initMap(54.6, -3.4, 6)`, the starting view (the whole UK) until the car has a position | A different starting area. Never put anyone's own location here: everyone who opens the map sees it. |
| `js/map.js` | The default API Gateway addresses for `get_history` and `get_location` (override them with `history_url` and `live_poll_url` rather than editing the code), and `c=1` (car number) | A second car. |
| `js/map.js` | `mapId: "rally_track"`, your Google Maps map ID | New map ID. |

### 4.4 What the browser remembers

The app stores a few preferences in the browser (`localStorage`): the live-video panel's position, size and chosen camera (`lc.pos`, `lc.w`, `lc.cam`), and the replay panel's position and whether it is minimised (`ui.replay.pos`, `ui.replay.min`), and whether route lines are shown (`ui.route`). Clearing site data resets them.

---

## 5. Deploying the web app (nginx on EC2)

These steps assume an Amazon Linux EC2 instance. On Amazon Linux 2 use `yum` in place of `dnf`. The same instance can also run MediaMTX ([section 6](#6-the-video-relay-mediamtx-on-aws)).

### 5.1 Put the files on the server

From your own computer, in the folder that contains the zip of the app:

```bash
scp rallytracker.zip ec2-user@YOUR_ELASTIC_IP:~
```

On the instance:

```bash
sudo dnf install -y nginx unzip
sudo mkdir -p /usr/share/nginx/html/rally
sudo unzip -o ~/rallytracker.zip -d /usr/share/nginx/html/rally
sudo systemctl enable --now nginx
```

The zip should contain `index.html`, `css/` and `js/` at its top level. Do not include `lambda/`, `node_modules/` or the old files listed in [section 2](#2-what-is-in-this-repository).

### 5.2 Edit the settings

```bash
sudo nano /usr/share/nginx/html/rally/js/setglobal.js
```

Change at least `livecam_base` (see [4.1](#41-jssetglobaljs-the-file-you-edit)). In nano, Ctrl+W searches, Ctrl+O then Enter saves, Ctrl+X exits.

To replace the placeholder in one go instead, use the find-and-replace tool `sed`. The text between the first two `#` characters is what to find, and the text between the last two is what to put in its place:

```bash
sudo sed -i 's#YOUR_ELASTIC_IP#54.12.34.56#' /usr/share/nginx/html/rally/js/setglobal.js
grep livecam_base /usr/share/nginx/html/rally/js/setglobal.js
```

(Use your real address in place of `54.12.34.56`. The second command shows the result so you can check it.)

### 5.3 Open the port

In the instance's security group, allow inbound **TCP 80**. Then browse to `http://YOUR_ELASTIC_IP/rally/`.

### 5.4 Google Maps API key

The key in `map/index.html` must allow the address you serve the app from, or the map will not load.

1. Go to the Google Cloud console, then APIs & Services, then Credentials, and open your key.
2. Under Application restrictions, choose **Websites (HTTP referrers)** and add each address with `/*` on the end, for example `http://YOUR_ELASTIC_IP/*` and `https://rally.example.com/*`.
3. Save. Changes can take a few minutes.

Press F12 and look at the Console if the map is blank. The common errors are:

| Console error | Meaning |
|---|---|
| `RefererNotAllowedMapError` | The key does not allow this address. Add it as above. |
| `ApiNotActivatedMapError` | Enable the "Maps JavaScript API" for the key's project. |
| `BillingNotEnabledMapError` | The Google Cloud project has no billing account. |
| `InvalidKeyMapError` | The key is wrong or was damaged when copied. |

If there is no Maps error and the map area is blank, check that `css/dash.css` loaded (Network tab) and that `document.getElementById('map').offsetHeight` is not `0`.

### 5.5 Other hosting

Any static web host works (for example S3 with CloudFront). Remember that the live-video and location addresses must match the page's protocol (see [section 9](#9-https-and-an-aws-load-balancer)).

---

## 6. The video relay (MediaMTX on AWS)

[MediaMTX](https://github.com/bluenviron/mediamtx) is a single-file media server. The Raspberry Pi pushes one video stream into it, and it serves that stream to every browser over WebRTC.

### 6.1 Ports to open

In the instance's security group:

| Port | Protocol | Purpose |
|---|---|---|
| 22 | TCP | SSH. Restrict this to your own address. |
| 8554 | TCP | The Raspberry Pi pushes RTSP here. |
| 8889 | TCP | WebRTC set-up (the app talks to this). With a load balancer, allow it only from the load balancer's security group. |
| **8189** | **UDP** | **The video itself.** Must be open to the world, and can never go through a load balancer. |
| 8888 | TCP | HLS fallback. Optional. |
| 80 / 443 | TCP | The web app and HTTPS, if served from this instance. |

Give the instance an **Elastic IP** so its address never changes.

### 6.2 Install

Download the pre-built program from the releases page, not with `git clone` (that gives you source code that would need compiling):

```bash
uname -m        # x86_64 means "amd64"; aarch64 means "arm64"

sudo mkdir -p /opt/mediamtx && cd /opt/mediamtx
VERSION=$(curl -s https://api.github.com/repos/bluenviron/mediamtx/releases/latest | grep '"tag_name"' | cut -d '"' -f4)
echo $VERSION

# x86_64 instances:
sudo wget https://github.com/bluenviron/mediamtx/releases/download/${VERSION}/mediamtx_${VERSION}_linux_amd64.tar.gz
# ARM (Graviton, t4g) instances, use this instead:
# sudo wget https://github.com/bluenviron/mediamtx/releases/download/${VERSION}/mediamtx_${VERSION}_linux_arm64.tar.gz

sudo tar xzf mediamtx_*.tar.gz
ls        # should show: mediamtx  mediamtx.yml  LICENSE
```

If `echo $VERSION` prints nothing, GitHub rate-limited the request. Open the releases page in a browser, copy the link for the `linux_amd64.tar.gz` file, and `wget` that.

### 6.3 Configure

```bash
sudo nano /opt/mediamtx/mediamtx.yml
```

Find these two settings and change them **in place**. The keys already exist in the file, so edit them rather than adding duplicates (a duplicated key stops MediaMTX starting).

```yaml
webrtcAdditionalHosts: [YOUR_ELASTIC_IP]

authInternalUsers:
  - user: pistream
    pass: "CHOOSE_A_PASSWORD"
    ips: []
    permissions:
      - action: publish
        path: cam
  - user: any
    pass:
    ips: []
    permissions:
      - action: read
        path: cam
```

- `webrtcAdditionalHosts` is the single most important line. It tells browsers which address to send the video to. Without it you get a page that loads but a picture that never appears.
- The first user (`pistream`) is the only one allowed to **publish**. Choose a password with only letters and numbers, to avoid trouble when it goes into a web address (see [7.4](#74-the-ffmpeg-command)).
- The `any` user lets anyone **watch** the stream. See [section 14](#14-security-notes) if that is not what you want.
- For a second camera, repeat both entries with `path: cam2`.

YAML is strict:

- Indent with **spaces only** (never tabs). List items (`- user:`) must all line up exactly, and the keys under them must be indented consistently.
- Always put a **space after the colon** (`path: cam`, not `path:cam`).
- Put a password containing symbols such as `@` in quotes.

The two mistakes that stop MediaMTX starting most often:

| Log message | Cause |
|---|---|
| `ERR: [71:4] value is not allowed in this context` | A list item is indented differently from the others. |
| `ERR: [83:9] non-map value is specified` | A missing space after a colon (for example `path:cam`). |

### 6.4 Run it as a service

```bash
sudo tee /etc/systemd/system/mediamtx.service > /dev/null <<'UNIT'
[Unit]
Description=MediaMTX
After=network.target

[Service]
ExecStart=/opt/mediamtx/mediamtx /opt/mediamtx/mediamtx.yml
Restart=always

[Install]
WantedBy=multi-user.target
UNIT

sudo systemctl daemon-reload
sudo systemctl enable --now mediamtx
sudo systemctl status mediamtx
journalctl -u mediamtx --no-pager -n 30      # the real error messages
```

If it fails to start, run it in the foreground to see the error straight away: `cd /opt/mediamtx && sudo ./mediamtx mediamtx.yml`. If systemd gives up with "Start request repeated too quickly", run `sudo systemctl reset-failed mediamtx` after fixing the problem.

### 6.5 Check it

Open `http://YOUR_ELASTIC_IP:8889/cam` in a browser. A "stream not found" message is correct until something is publishing. Once the Pi (or a test card, see [7.7](#77-testing-without-the-pi)) is publishing, the picture appears there.

### 6.6 Good to know

- **Viewers:** the Pi sends one stream however many people watch. Each viewer pulls about 1.5 Mbps from AWS (roughly 650 MB per hour per viewer), which is the part that scales with viewers and AWS outbound data costs. A `t3.micro` copes with a handful of viewers because MediaMTX forwards packets without re-encoding.
- **Everyone gets the same quality.** There is no automatic adjustment for a viewer on a poor connection. If that matters, publish a second, lower-bitrate stream on another path.
- **Viewers whose network blocks UDP** can be helped by the TCP fallback (`webrtcLocalTCPAddress: :8189` in `mediamtx.yml`, and TCP 8189 open). Check the MediaMTX documentation for the exact setting in your version.
- **Only the video picture needs UDP 8189 directly.** The set-up request (port 8889) can go through a load balancer.

---

## 7. The Raspberry Pi camera (ffmpeg)

The Pi reads the USB camera, compresses it to H.264 with `ffmpeg`, and pushes it to MediaMTX over the 4G link. A system service keeps it running and reconnects whenever the connection drops.

```
USB camera -> /dev/video0 -> ffmpeg (H.264) -> RTSP over TCP -> 4G router -> MediaMTX :8554
```

### 7.1 What you need

- A Raspberry Pi with a USB camera (a UVC webcam).
- A 4G router in the vehicle, with the Pi on its network.
- A MediaMTX server reachable from the internet ([section 6](#6-the-video-relay-mediamtx-on-aws)), with the publish user and password set.
- Power: see [7.8](#78-living-in-a-vehicle).

Why the Pi pushes out to a server: mobile networks usually put you behind carrier-grade NAT, so a browser cannot connect in to the Pi. The Pi makes an outbound connection instead.

### 7.2 Install the tools

```bash
sudo apt update
sudo apt install -y ffmpeg v4l-utils
```

### 7.3 Find out what your camera can do

```bash
v4l2-ctl --list-devices              # which /dev/videoN is the camera
v4l2-ctl --list-formats-ext          # formats, sizes and frame rates it supports
ls -l /dev/v4l/by-id/                # stable names that do not change between reboots
```

Look for `MJPG` (or `YUYV`) at a size like 1280x720. A stable path such as `/dev/v4l/by-id/usb-...-video-index0` is safer in the service than `/dev/video0`, because the number can change if you unplug and replug.

### 7.4 The ffmpeg command

Try this by hand first, replacing the password and address:

```bash
ffmpeg -f v4l2 -input_format mjpeg -video_size 1280x720 -framerate 25 \
  -i /dev/video0 \
  -c:v libx264 -preset ultrafast -tune zerolatency \
  -b:v 1500k -maxrate 1500k -bufsize 3000k -g 50 -pix_fmt yuv420p \
  -f rtsp -rtsp_transport tcp rtsp://pistream:YOUR_PASSWORD@YOUR_ELASTIC_IP:8554/cam
```

While it runs, ffmpeg prints a line that keeps updating (`frame=... fps=... bitrate=...`). Open `http://YOUR_ELASTIC_IP:8889/cam` and the picture should appear.

What the options do:

| Option | Meaning |
|---|---|
| `-f v4l2 -input_format mjpeg` | Read the camera in MJPEG mode. If the camera only lists YUYV, use `-input_format yuyv422`. |
| `-video_size 1280x720 -framerate 25` | Picture size and frame rate. Must be something the camera lists. |
| `-c:v libx264 -preset ultrafast -tune zerolatency` | Compress to H.264 on the CPU, as fast and low-delay as possible. |
| `-b:v 1500k -maxrate 1500k -bufsize 3000k` | Aim for about 1.5 megabits per second and never exceed it. |
| `-g 50` | A full picture every 50 frames (every 2 seconds), so a viewer who joins late sees video quickly. |
| `-pix_fmt yuv420p` | A format every browser can play. |
| `-f rtsp -rtsp_transport tcp` | Send over TCP, which copes better than UDP with a lossy mobile link. |

**If the password contains `@`** (or other symbols), write it URL-encoded in the address (`@` becomes `%40`). Simplest of all: choose a password with only letters and numbers.

If some phones show a black picture, try adding `-profile:v baseline` after `-pix_fmt yuv420p`. This is a commonly needed setting for broad WebRTC compatibility, but it is untested on your setup, so try it only if you see the problem.

### 7.5 Run it as a service

Create `/etc/camstream.env`, which holds the address (and password) so that it is not in the service file:

```bash
sudo tee /etc/camstream.env > /dev/null <<'ENV'
RTSP_URL=rtsp://pistream:YOUR_PASSWORD@YOUR_ELASTIC_IP:8554/cam
ENV
sudo chmod 600 /etc/camstream.env
```

Then the service:

```bash
sudo tee /etc/systemd/system/camstream.service > /dev/null <<'UNIT'
[Unit]
Description=Camera stream to relay
After=network-online.target
Wants=network-online.target

[Service]
EnvironmentFile=/etc/camstream.env
ExecStart=/usr/bin/ffmpeg -f v4l2 -input_format mjpeg -video_size 1280x720 -framerate 25 -i /dev/video0 \
  -c:v libx264 -preset ultrafast -tune zerolatency -b:v 1500k -maxrate 1500k -bufsize 3000k -g 50 -pix_fmt yuv420p \
  -f rtsp -rtsp_transport tcp ${RTSP_URL}
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
UNIT

sudo systemctl daemon-reload
sudo systemctl enable --now camstream
journalctl -u camstream -f          # watch it; Ctrl+C to stop watching
```

- `Restart=always` with `RestartSec=3` is what makes it reconnect by itself after the 4G link drops or the Pi reboots. `enable` makes it start at boot.
- The environment file is used because systemd treats a `%` in a service file as special (it must be written `%%`), which would trip up a URL-encoded password. In an environment file it is taken literally.
- If you prefer, you can put the full address straight into `ExecStart` instead. Remember that `%` must then be written `%%`.

Useful commands: `sudo systemctl restart camstream`, `sudo systemctl stop camstream`, `systemctl status camstream`.

### 7.6 Tuning for a mobile connection

Uplink speed varies a lot in a moving vehicle. Start with the default and lower it if the picture stutters.

| Situation | Try |
|---|---|
| Normal (default) | 1280x720, 25 fps, `-b:v 1500k` |
| Weak signal | 1280x720, 15 fps, `-b:v 1000k` |
| Very weak signal | 640x480, 15 fps, `-b:v 600k`, adjusting `-maxrate` and `-bufsize` to match (bufsize about twice the bitrate) |

**Data use:** at 1.5 Mbps expect about 650 MB per hour on the car's SIM. Check the data allowance. Viewers do not add to this figure.

**Encoder:** `libx264` (software) at 720p is fine on a Pi 4 and a Pi 5. As far as I know, the Pi 4 has a hardware H.264 encoder you can use instead (`-c:v h264_v4l2m2m` in place of the `libx264 ...` options), and the Pi 5 does not. Check this for your model before relying on it.

**A second camera:** run a second copy of the service with its own `/dev/v4l/by-id/...` camera, its own name, and a different path (`.../cam2`). Add the path to MediaMTX ([6.3](#63-configure)) and add `{name: "Cam 2", path: "cam2"}` to `livecam_streams` ([4.1](#41-jssetglobaljs-the-file-you-edit)).

### 7.7 Testing without the Pi

The server side can be tested from any computer, which is useful before the car is available.

**A test card (no camera needed)**, from Linux, macOS or Windows:

```bash
ffmpeg -re -f lavfi -i testsrc=size=1280x720:rate=25 \
  -c:v libx264 -preset ultrafast -tune zerolatency -g 50 -pix_fmt yuv420p \
  -f rtsp -rtsp_transport tcp rtsp://pistream:YOUR_PASSWORD@YOUR_ELASTIC_IP:8554/cam
```

**A Windows webcam.** Install ffmpeg (`winget install Gyan.FFmpeg`, then reopen PowerShell), find the camera's name, then publish:

```powershell
ffmpeg -list_devices true -f dshow -i dummy

ffmpeg -f dshow -video_size 1280x720 -framerate 25 -i video="Integrated Camera" `
  -c:v libx264 -preset ultrafast -tune zerolatency `
  -b:v 1500k -maxrate 1500k -bufsize 3000k -g 50 -pix_fmt yuv420p `
  -f rtsp -rtsp_transport tcp rtsp://pistream:YOUR_PASSWORD@YOUR_ELASTIC_IP:8554/cam
```

Use your camera's exact name in place of `Integrated Camera`. The backtick at the end of a line is PowerShell's line continuation.

Running the stream from a laptop over a phone's hotspot is a good way to see how the picture copes with a weak uplink.

### 7.8 Living in a vehicle

- **Power:** use a proper 5 V supply for the Pi (a 12 V to 5 V converter rated for the Pi, ideally with brown-out protection). Voltage dips while the engine is cranked can corrupt the SD card, so consider a read-only filesystem or an SSD.
- **Reconnection:** the service restarts ffmpeg after any failure. The app also keeps retrying by itself, so the picture resumes without a page refresh when the Pi comes back.
- **The camera's position** matters for anything you add later (see [section 15](#15-ideas-and-known-limits)).

### 7.9 Pi and video problems

| What you see | Likely cause |
|---|---|
| The app's video panel says "Camera offline - waiting for it..." and the browser console shows 404s on `/cam/whep` | Nothing is publishing. Check `journalctl -u camstream`. |
| ffmpeg says 401 or "unauthorized" | The user name or password does not match `mediamtx.yml`. Check for symbols such as `@` in the password. |
| ffmpeg: connection refused or timeout | TCP 8554 is not open in the security group, or the address is wrong. |
| ffmpeg: cannot set input format or size | The camera does not support that combination. Check `v4l2-ctl --list-formats-ext`. |
| The service starts, then stops with the camera device missing | `/dev/video0` changed. Use the `/dev/v4l/by-id/...` path. |
| The test page at `:8889/cam` works but the picture is black or stuck on "Connecting" | UDP 8189 is not open, or `webrtcAdditionalHosts` is not your Elastic IP. This is the most common cause. |

### 7.10 The camstream app (button, LED, test card, adaptive quality)

`camstream.zip` is a Python app that replaces the single-command ffmpeg service of 7.5. It finds the USB camera and its USB port by itself, starts and stops the live camera with a push button, shows its state on an LED, sends a **test card** whenever the live camera is not streaming, adapts the frame rate, picture size and bitrate to the uplink, and starts at boot. It publishes to the same MediaMTX address, so nothing else changes. It has a `--selftest` mode that checks the encoder speed, camera, button, LED, network, server and the Pi's power and temperature on the real hardware. Its own `README.md` covers the first run on a Pi 4, the wiring (button on GPIO 17, LED on GPIO 27), the install (`sudo ./install.sh`), every setting, how the adaptation works, and exactly what was and was not tested (a simulated camera against a real MediaMTX; **not** a real Pi, USB camera or 4G link).

---

## 8. The sessions list (get_sessions Lambda)

The replay panel's **Recorded sessions** list needs one small AWS Lambda function. Without it the app works as before, and the list shows an error when opened.

It asks DynamoDB for just the timestamps in a window, newest first, and groups them into **sessions**: runs of readings with no silence longer than `gap` seconds (default 120). If it runs out of time it stops, keeps the newest sessions, and says so, and the app continues from there.

```
GET <function address>?c=1&s=<from, unix seconds>&f=<to, unix seconds>&gap=120

{ "blocks": [ {"start": 1760434200, "end": 1760435990, "count": 1790}, ... ],
  "scannedFrom": 1759830000,
  "truncated": false }
```

### 8.1 Settings at the top of `lambda/get_sessions.mjs`

These describe your DynamoDB table. They must match it.

| Setting | What to put |
|---|---|
| `TABLE` | Your table name (for example `rally_tracker`). |
| `PK_NAME` | The name of the table's **partition key**, the attribute holding the car number (the `c=1` in the URLs). |
| `PK_TYPE` | `'S'` if that key's type is String, `'N'` if Number. (In the original deployment it was a String, so `'S'`.) |
| `SK_NAME` | The name of the **sort key**, the timestamp attribute (`gps_time`). |
| `SK_IN_MS` | `true` if the timestamps are stored in milliseconds, `false` for seconds. |

You can read the key names and types on the DynamoDB console: Tables, then your table.

For the `rally_tracker` table in the original deployment the values are `TABLE = 'rally_tracker'`, `PK_NAME = 'car_id'`, `PK_TYPE = 'S'`, `SK_NAME = 'gps_time'` and `SK_IN_MS = true`.

### 8.2 Create the function

1. In the AWS console, go to **Lambda** and choose **Create function**: author from scratch, name `get_sessions`, runtime **Node.js 22.x**.
2. On the **Code** tab, replace the contents of `index.mjs` with `lambda/get_sessions.mjs`, edit the five settings, and click **Deploy**. (Forgetting Deploy is the commonest mistake: the old sample code keeps running.)
3. **Configuration, General configuration:** set the **timeout to 30 seconds**.
4. **Configuration, Permissions:** open the function's **role** (a link under "Execution role"), then **Add permissions, Create inline policy**, switch to the **JSON** tab, and paste the following. Replace the region, account number and table name with your own:

   ```json
   {
       "Version": "2012-10-17",
       "Statement": [
           {
               "Sid": "AllowQueryRallyTable",
               "Effect": "Allow",
               "Action": "dynamodb:Query",
               "Resource": "arn:aws:dynamodb:eu-west-1:123456789012:table/YOUR_TABLE_NAME"
           }
       ]
   }
   ```

   Name it something like `get-sessions-query` and create it. This is a permission attached to the role (an identity-based policy), so it must **not** contain a `Principal` element. Do not use `dynamodb:*` or `"Resource": "*"`: `Query` on that one table is all the function needs.
5. **Configuration, Function URL:** create one with auth type **NONE**, and under CORS allow your page's origin (or `*`) for the `GET` method. Copy the address it shows.
6. Add it to `setglobal.js`:

   ```js
   var sessions_url = "https://xxxxxxxx.lambda-url.eu-west-1.on.aws/";
   ```

Alternative: expose it through an API Gateway route instead. In that case set the Lambda's environment variable `ADD_CORS` to `1`, because the function must then send the CORS header itself. With a Function URL leave it unset (sending it twice makes browsers reject the reply).

### 8.3 Test it

On the Lambda's **Test** tab, create an event like this and run it:

```json
{ "queryStringParameters": { "c": "1", "s": "1791400000", "f": "1791990000" } }
```

A good result has `"statusCode": 200` and a body starting `{"blocks":[` (an empty list is fine if there is no data in those dates). Then open the app, switch on Replay, and open **Recorded sessions**.

### 8.4 If it fails

A 500 reply includes a `detail` field with the error type. The full message is in the function's CloudWatch log (Monitor, then View CloudWatch logs).

| Where you see it | Meaning and fix |
|---|---|
| The app says `unexpected reply: Hello from Lambda!` | The new code was pasted but not **deployed** (or is in the wrong file). Deploy `index.mjs`. |
| `ValidationException ... Condition parameter type does not match schema type` | A key type is wrong. Usually `PK_TYPE` (try the other letter). |
| `ValidationException ... Query condition missed key schema element` | `PK_NAME` (or `SK_NAME`) is not the real key name. |
| `ResourceNotFoundException` | Wrong `TABLE`, or the function is in a different region from the table. |
| `AccessDeniedException ... dynamodb:Query` | The inline policy is missing, or its table address is wrong. |
| `Task timed out` | The timeout is still the 3-second default. Set 30 seconds. |
| A bare `Internal Server Error` (no JSON) from a Python function | The function crashed or timed out before it could answer. Open Monitor, then View CloudWatch logs, and read the newest `REPORT` and `ERROR` lines. Look for `Task timed out`, `Runtime.HandlerNotFound` or `Response payload size exceeded`. |
| The app says `HTTP 403` or `HTTP 404` | `sessions_url` is wrong, or the Function URL's auth type is not NONE. |
| The browser blocks the request (CORS error in the console) | Add your page's origin to the Function URL's CORS settings. |

### 8.5 Cost and size

The function reads every reading in the window (DynamoDB bills by item size read, even though only the timestamps are returned), so the app asks for one week at a time and only when the list is opened. A week of continuous readings takes a few seconds. Each request is capped at 31 days and about 20 seconds.

### 8.6 Calling Lambda functions directly instead of API Gateway (optional)

API Gateway is only a front door. Any Lambda function can have its own https address (a **Function URL**), exactly as `get_sessions` does, so `get_history` and `get_location` do not need API Gateway either.

**Why you might:** Function URLs cost nothing extra (you pay only for the function run), whereas API Gateway charges per request. That matters most with `live_source = 'poll'`, which makes a request every second for each viewer. It also removes one thing to configure.

**What you give up:** API Gateway's throttling and usage plans, API keys, request validation, caching, WAF and custom domains. A Function URL with auth type NONE is open to anyone, as your API is today. To cap runaway use, set a reserved concurrency limit on the function.

Do this for each function:

1. **Use the functions in `lambda/`.** `get_history.py` and `get_location.py` ([8.7](#87-the-get_history-and-get_location-functions-python)) read `event.queryStringParameters`, which works through a Function URL, and they return the same shapes the app has always received. (If you keep your own versions instead, they must read their inputs from `event.queryStringParameters`.)
2. **Create the Function URL:** Configuration, Function URL, auth type **NONE**. Copy the address.
3. **Check the reply.** The functions in `lambda/` send `Access-Control-Allow-Origin` themselves, so **leave the Function URL's own CORS settings empty** (or set the `CORS_ORIGIN` environment variable to an empty value and use the URL's settings instead). Sending it twice makes browsers reject the reply.
4. **Try it in a browser:** `<address>?c=1&s=1791400000&f=1791401000` for history and `<address>?c=1` for the latest location. You should see the same JSON the API Gateway address returns.
5. **Point the app at it** in `setglobal.js`:

   ```js
   var history_url = "https://aaaaaaaa.lambda-url.eu-west-1.on.aws/";
   var live_poll_url = "https://bbbbbbbb.lambda-url.eu-west-1.on.aws/?c=1";
   ```
6. **Check replay and live data**, and once you are happy, delete the API Gateway routes (or the API) so you stop paying for it and it stops being a second way in.

The app makes these as plain GET requests with no custom headers, so the browser does not send a CORS preflight first, and no special header settings are needed on the Function URL.

A function URL's response can be up to 6 MB, which is the same practical limit as API Gateway. A load balancer's Lambda target is limited to 1 MB, so do not route `get_history` through one: a long replay could exceed it.

### 8.7 The `get_history` and `get_location` functions (Python)

`lambda/get_history.py` and `lambda/get_location.py` are two complete, separate Lambda functions (Python 3.12 or newer). They replace an earlier single file that held both. Each is deployed as its own function, with its own Function URL, and neither imports anything from the other.

| Function | Request | Reply |
|---|---|---|
| `get_history` | `?c=1&s=<from>&f=<to>` (unix seconds) | `200 {"Count": n, "Items": [...], "Truncated": false}` with the readings oldest first in DynamoDB's typed form, `404` (empty body) when the window has no data, `400` for a bad request |
| `get_location` | `?c=1` | `200` with the newest reading as plain JSON, `404` (empty body) when the car has no readings, `400` for a bad request |

Both return `500 {"error": "query failed", "detail": "<AWS error type>"}` if the database call fails. They name the error type only, never the full message.

**What changed from the original code**

- **No access keys in the code.** The functions use their own execution role. The original had an AWS access key and secret written into both functions, which anyone who could read the code (or a copy of it) could use. See [14](#14-security-notes) if a key has ever been shared.
- **`get_history` now follows every page of results.** DynamoDB returns at most 1 MB per request, so the original silently dropped the end of a long replay. It now reads on until the window is complete, or until the reply would reach about 5.8 MB, in which case it sets `"Truncated": true`. The limit is measured as the reply is really sent (every quote escaped, because the body travels inside another JSON string), since a Lambda reply over 6 MB fails outright with `Internal Server Error`.
- **Requests are checked.** Missing or non-numeric values, a start that is not before the finish, and a window longer than 6 hours all return `400` without touching the database. (The original joined `"000"` onto the text to convert to milliseconds, which fails on anything but plain digits.)
- **The replies are unchanged in shape**, so the app needs no change: typed `Count`/`Items` for history, plain JSON for location, `404` with an empty body for "no data".
- **`get_location` sends `Cache-Control: no-store`**, so the latest reading is never served from a cache.
- **It no longer logs the entire request.**
- **CORS:** they send `Access-Control-Allow-Origin: *`, as the original did. Set the environment variable `CORS_ORIGIN` to your site's address to restrict it, or to an empty value to send no header (if you configure CORS on the Function URL instead).

**Deploy each one** (repeat for the second):

1. In Lambda choose **Create function**, author from scratch, name `get_history` (or `get_location`), runtime **Python 3.12** or newer.
2. On the **Code** tab, replace `lambda_function.py` with the file's contents and click **Deploy**.
3. **Configuration, Permissions:** open the function's role and add an inline policy allowing `dynamodb:Query` on the table, exactly as in [8.2](#82-create-the-function) step 4. **This matters**: the original functions got their database access from the keys in the code, so a new function has no access until its role is given it. Without it you will see `AccessDeniedException`.
4. **Configuration, General configuration:** timeout **30 seconds** and memory **512 MB** for `get_history`; the defaults are fine for `get_location`. **This matters:** the default 3-second timeout is too short for a replay (it must start up, read the data and build the reply), and a function that times out gives the browser a bare `Internal Server Error`. More memory also gives the function more CPU, which makes it faster.
5. **Configuration, Function URL:** create it with auth type **NONE** and leave CORS empty (the code sends the header).
6. **Test** in the browser: `<address>?c=1` for location, and `<address>?c=1&s=1791400000&f=1791401000` for history. On the Test tab use an event like `{ "queryStringParameters": { "c": "1" } }`.
7. Put the addresses in `setglobal.js` ([8.6](#86-calling-lambda-functions-directly-instead-of-api-gateway-optional)).

If you ever change the table, the names are the constants at the top of each file (`REGION`, `TABLE`, `CAR_KEY`, `TIME_KEY`).

---

## 9. HTTPS and an AWS load balancer

Once the page is served over `https://`, browsers refuse to let it call `http://` addresses ("mixed content"). The location server and the video address are plain `http://` by default, so both must change. The app reports this clearly in the status pill and the video panel instead of failing silently.

### 9.1 Recommended: one domain with path rules

**If you use `live_source = 'poll'`, the location server is not involved at all**: skip the `/socket.io/*` rule and the `live` target group below. Everything the page calls (the `get_location` API, `get_history`, the sessions Lambda and Google Maps) is already https. You only need the video and web app routes.

An Application Load Balancer (ALB) holds your certificate and sends each kind of request to the right service:

| URL path | Goes to |
|---|---|
| `/socket.io/*` | the location server (port 5050). **Socket mode only.** |
| `/cam/*` and `/cam2/*` | MediaMTX (port 8889) |
| everything else | the web app (nginx, port 80) |

Because everything shares one address, no CORS settings are needed, and these lines go in `setglobal.js`:

```js
var live_source = 'poll';        // or 'socket', with:  const location_server = '';
var livecam_base = "";
```

**The video picture itself never goes through the load balancer.** A load balancer does not carry UDP, so the video flows directly from MediaMTX's UDP port 8189 to the viewer. Only the set-up request goes through it.

### 9.2 Steps

1. **Domain and certificate.** Choose a name such as `rally.example.com` and point it at the load balancer. In AWS Certificate Manager request a public certificate for it (DNS validation), in the **same region** as the load balancer.
2. **Target groups** (protocol HTTP). The `live` group is needed only in socket mode:

   | Name | Port | Health check |
   |---|---|---|
   | app | 80 | path `/rally/` (or wherever the app is), success `200` |
   | live | 5050 | any path your location server answers `200` on. Switch on **stickiness** (load-balancer cookie). |
   | cam | 8889 | path `/`, success codes `200-404`, because MediaMTX answers 404 there while it is perfectly healthy |

   Register your instance in each. If the location server is a different EC2 instance, register it by instance ID. (A load balancer cannot send traffic to a public IP address.)
3. **The load balancer.** An internet-facing Application Load Balancer across at least two subnets.
   - Listener **443 (HTTPS)** with your certificate and the rules in the table above, with the app as the default action.
   - Listener **80** that redirects to 443.
   - Set the **idle timeout** to 120 seconds, so long-lived live connections are not cut.
4. **Security groups.**
   - The load balancer's group allows TCP 80 and 443 from anywhere.
   - The instance's group allows TCP 80, 5050 and 8889 **only from the load balancer's group**.
   - The instance's group allows **UDP 8189 from anywhere** (and TCP 8189 if you use the TCP fallback).
5. **MediaMTX:** keep `webrtcAdditionalHosts: [YOUR_ELASTIC_IP]`. Media goes direct to the instance, not via the load balancer.
6. **Google Maps key:** add `https://rally.example.com/*` to its allowed referrers ([5.4](#54-google-maps-api-key)).
7. **The sessions Lambda:** if you restricted the Function URL's CORS to your old address, add the new origin.

### 9.3 Notes

- **Stickiness for socket.io (socket mode only):** socket.io may start with long-polling before upgrading to WebSocket, and polling needs every request to reach the same server. Stickiness handles that. If your location server supports WebSocket, you can instead add `var location_socket_options = {transports: ['websocket']};` and stickiness no longer matters. If it does not support WebSocket (some Python server modes do not), leave the options out.
- **A non-standard socket.io path:** change the load balancer rule and set `path` in `location_socket_options` to match.
- **Separate subdomains instead:** set `location_server` and `livecam_base` to full `https://` addresses (for example `https://live.example.com` and `https://cam.example.com`). You will then also need the socket.io server to allow your page's origin, and `webrtcAllowOrigins` in `mediamtx.yml` to include it.
- **A login:** the load balancer can require sign-in (Amazon Cognito or another identity provider) in front of the whole site without any change to this app.

---

## 10. Using the app

### 10.1 The screen

- **Map:** fills the screen. An arrow marks the car and points the way it is travelling. A blue breadcrumb trail shows where it has just been.
- **Toolbar:** a vertical strip of icons on the left (a strip along the top on a phone). Hover over an icon for its name.

  | Icon | What it does |
  |---|---|
  | Gauge | Open or close the dashboard. |
  | Crosshair | **Follow the car.** On, the map keeps the car in the centre. Dragging the map switches it off; tap it to follow again. |
  | Layers | Satellite map on or off. |
  | Terrain | Terrain map (contours and hill shading) on or off. Satellite and Terrain are one-or-the-other; with both off the normal road map shows. The choice is remembered in that browser. |
  | Route | **Route lines** on or off: the blue trail behind the car and the amber line of a loaded replay. They keep recording while hidden, so switching back on shows the whole trail. |
  | Clock-rewind | **Replay** on or off. |
  | Film strip | **Video file** player on or off. |
  | Camera | **Live camera** on or off. |

- **Status pill** (top centre, along the top on a phone): a coloured dot and the time of the latest reading.

  | Dot | Meaning |
  |---|---|
  | Grey | Waiting for the first reading. |
  | Green | Live: the newest reading is younger than `LIVE_AGE_S` (10 s). |
  | Amber | Connected, but the newest reading is older than that (the text says how old). |
  | Red | The connection to the location server has dropped, or there is no data. |
  | Blue | Replay mode. |

- **Summary strip and dashboard:** the dashboard starts closed, showing a strip of the key readings: speed, RPM, TPS, coolant temperature and AFR. Open it (the gauge icon, or the arrow on the strip) to see the full gauges and bars. On a phone it is a panel that slides up from the bottom, and tapping the map folds it away.
- **Gauges** are green normally, yellow in a warning zone and red in a danger zone. The inner ring shows where the zones are. Engine readings keep their last value for `ECU_HOLD_S` (3 s) if the engine data briefly drops out, then blank. Speed comes from the GPS and is never blanked by that.

### 10.2 Live camera

Tap the camera icon. A small floating panel appears. It connects, shows the picture, and reconnects by itself if the Pi's connection drops.

- Drag the title bar to move it, and drag the corner to resize it (a computer). It remembers where you left it.
- With two cameras, choose between them with the chips in the title bar.
- The expand button (phones) makes it full width, and the full-screen button fills the screen.
- It only connects while open. Closing it stops the video from AWS.

### 10.3 Replay

1. Switch on **Replay** (clock-rewind icon). The live feed pauses and the replay panel appears. Drag its header to move it. The chevron minimises it to a slim bar, with play, pause and a progress line, **and the replay keeps playing** while minimised.
2. Choose what to replay, either way:
   - Open **Recorded sessions**. It lists every block of recorded data, newest first and grouped by day. Tap one, and it fills in the start time and duration and loads it. Long sessions are split into 60-minute parts. **Load older** goes back a week at a time.
   - Or enter a **Start** time and a **Duration** (1 to 60 minutes), then press **Get data**. Times are in your browser's local time.
3. **Durations up to 24 hours.** Long windows are fetched an hour at a time and joined, with a progress line in the panel, and the map zooms to show the whole route. Each run (a stretch of driving with no silence longer than `REPLAY_RUN_GAP_S`, default 2 minutes) is drawn in its own colour.
   Replay always runs in recorded-time order, so a place visited twice is simply passed twice. The arrow points the way the car actually goes over the next 8 m and holds its direction while the car is stopped, so GPS wander at a standstill no longer spins it round.
   **Tap the line to play from that point.** If the car passed that spot more than once (a loop, a stage run twice, the service area), a popup lists each pass with its time and run, and you choose which to play.
4. Or press **play**. The **Speed** slider runs the replay from 1x to 20x. Drag the progress slider to jump around, and use the arrows to step one reading at a time.

**Sharing a replay.** The **Share link** button (next to the speed slider) makes a link to what is loaded, starting at the current point and at the current speed. On a phone it opens the share sheet (WhatsApp, messages, email); on a computer it copies the link. Anyone opening the link gets the tracker in replay with that window loaded, playing from that point. Links can also be written by hand:

| Part | Meaning |
|---|---|
| `from=2026-12-13T08:25:00Z` | Start of the window (UTC with `Z`, or with an offset such as `+01:00`; or Unix seconds). Required. |
| `to=2026-12-13T09:25:00Z` | End of the window. Or `dur=3600` (seconds). Default: one hour. At most 24 hours. |
| `v=veh-3f9c...` | The vehicle (its ID from `RallyVehicles`; `1` = the original tracker). Links made with the Share link button always include it. Without it the viewer's own choice is used. |
| `at=2026-12-13T08:40:00Z` | Optional: where to start playing. Default: the start. |
| `speed=5` | Optional: 1 to 20. |
| `play=0` | Optional: load and wait, instead of playing straight away. |

Example: `https://rally-tracker.co.uk/?v=veh-3f9c2a1e-7b4d-4c1a-9e2f-0a1b2c3d4e5f&from=2026-12-13T08:25:00Z&to=2026-12-13T08:31:00Z&at=2026-12-13T08:27:10Z&speed=2`


   Play and pause toggle. Pressing play at the end starts again from the beginning. Dragging the slider or using the arrows keeps playing from the new point if it was playing. Gaps in the recording (a dropout, or the tracker waiting for GPS) are shortened to `REPLAY_MAX_GAP_S` seconds (default 3), so playback never freezes for the length of the gap. Between readings the car glides along the recorded route (`REPLAY_SMOOTH`), so a one-a-second recording still moves smoothly; the gauges change at each reading. At high speeds the gauges update at most 10 times a second. Under the slider the panel shows how many readings were loaded and how often they were recorded.
4. The dot turns blue, and the dashboard, marker and the amber route line follow the recording.

To go back to live, switch Replay off (or press the x on the replay panel).

### 10.4 Playing a video file alongside a replay

The **Video file** icon opens a small player. Use it to watch footage you recorded in the car (an onboard camera file, for example) in step with the GPS and engine data.

1. Start a replay and load the time range that covers the footage.
2. Choose the video file in the player.
3. Find a moment you can recognise in both. Use the replay slider to put the car where it was at that moment, and pause the video on the matching frame. **Back** and **Fwd** nudge the video by 0.1 s at a time.
4. Press **Sync Play**. This ties the video's current moment to the current replay reading and starts both together.

### 10.5 On a phone

The layout changes at 768 px wide. The toolbar becomes a strip along the top, the dashboard a bottom panel that peeks with the key readings, the live camera a small picture-in-picture, and the replay panel docks above the dashboard. Drag-to-move is a computer feature.

---

## Control Centre (control.html)

`https://<your site>/control.html` is a monitoring screen for a control centre or the service area: every car at once, each with a mirror of its in-car RallyDash dashboard and the readings around it. It needs `vehicles_url` (the `get_vehicles` function).

**One fixed screen (kiosk layout).** On a screen at least 900 × 520 px the page never scrolls: header and alerts across the top, the cars on the left, stage times and the event log on the right. Only boxes inside it scroll: each car's alerts, the stage times and event log (headings stay put), each car's extras, and the car area itself when there are more cars than fit. Up to two rows of cars share the height, so four cars fit on a 1920 × 1080 screen (`var control_rows = 3;` in `setglobal.js` for three rows). In each car the dash stays in view; when the car's box is wide the extras sit beside the dash, otherwise under it, and the car's map grows into the room left. **Dash small / medium / large** in the header sets how much of each car's box the dashboard takes (medium by default, or `var control_dash_size = 'small';`); each screen remembers its choice. For a wall screen, use the browser's full-screen mode (F11).

**Alerts and messages are in the window of the car they came from**, under its stage line (SOS first, then red, amber and messages; the box scrolls if a car has many). The car's frame takes the colour of its most serious alert (flashing red for an SOS), and so does its chip in the header, so a car scrolled out of view still shows. Nothing scrolls by itself: each car's messages are in a box of fixed size under its stage line that scrolls on its own, and a redraw keeps where you scrolled it to. Click a car's name in the header to go to it (the tick box still shows or hides it). A car that is hidden (unticked) has its alerts in a band across the top instead, so nothing is ever out of sight.

**Driving events (braking, cornering, jumps, stops) are a map overlay, not a list.** On a stage they come every few seconds, so the event log and each car's recent-events list leave them out and keep to what needs attention: possible offs, impacts, spins, crew messages, stage starts and finishes, resumed / crew OK and run ends. Each car's small map shows them as small coloured dots for the last 10 minutes, the same span as the car's line, so they move along with the car. The header button **Driving on map / Driving off map** switches the overlay (remembered on that screen). The default can be set in `setglobal.js` with `var control_driving_events = false;` (on if not set). Phones and small windows keep an ordinary scrolling page.

**Per car**

- **The dash mirror**, drawn as RallyDash 1.8.0 draws it (see the *RallyDash dashboard: display design* doc): the 32-segment rev strip with the shift light (red and blinking at the car's `shift_rpm`), engine rpm with the LAUNCH ARMED / LAUNCH LIMIT / CLUTCH FAULT badges and red digits on the limiter or with no crank sync, speed and gear, the gauge tiles and the status line. It uses the car's own layout and alarm limits from its `dash` message (stock layout until one arrives; the function finds the newest from the last 15 minutes, so a new viewer does not wait). The stock eight follow the car's engine data (`dash.source`, or worked out from the message): Speeduino cars Coolant, Inlet air, Air–fuel, Battery, Manifold, Throttle, Ignition, Injector duty; OBD-II cars Coolant, Inlet air, Battery, Engine load, Manifold, Throttle, Ignition, Air flow; GPS-only cars GPS speed, Heading, Altitude, Satellites, Accel/brake, Cornering, Vertical, Yaw rate.
- **Status lights** (RallyDash 1.7.0, the car's `dash.lamps`): the Speeduino status bits the car has chosen (sync, running, cranking, ASE, WUE, accel/decel enrichment, DFCO, idle control, rev limit, launch, boost cut, ECU error, nitrous, fuel table 2, engine protection, VVT error, fan, staging, outputs 1–8, clutch, armed), with the car's own names. Off is a faint label; on fills with its colour; no data (a 40-byte car, or an OBD-II car) is a dashed box. Sync reads FULL SYNC (green), HALF SYNC (amber) or NO SYNC (red); protection names its cause (PROTECT OIL). More than six lights go in two rows; with 12 gauges as well, the gauges tighten and rpm and speed shrink to fit. Coolant, inlet-air, battery and air–fuel tiles turn amber (warn) or red (alarm) by the same rules as the car.
- Values are shown as they arrive, about once a second, never smoothed. A message more than 5 s old is not shown as live: the dash falls back to the unlit 8s and `----`.
- Status lights mean, for a viewer: **ECU** engine data in the message; **Signal** messages arriving on time (within 2.5 s); **GPS** a recent fix with at least 4 satellites; **AWS** messages arriving at all (within 10 s). A failed light is a red square. Simulated data shows **SIMULATED**; the right-hand side says Speeduino, OBD-II or GPS only.
- **A small map** under the dash: the car's position, with the arrow pointing the way it is going (blue live, grey when it has gone quiet), its line for the last 10 minutes drawn through every GPS fix (including `pts`), and its events as coloured dots (hover for details). It follows the car; pan it by hand and following pauses for 30 s. The header's style picker (Road map, Terrain, Satellite) sets all the small maps and is remembered on that screen. It uses the same Google Maps key as the map page, so that key's allowed websites must include the site (they already do if the map page works). Each small map counts as one map load in Google's billing each time the page is opened.
- **Under the map:** g-meter; satellites, HDOP, altitude, heading, GPS fixes per message and the age of the last message; trend lines of coolant, battery and speed for the last 10 minutes (built while the page is open); the car's recent events.

**Page-wide:** the possible-off alerts (same rules and settings as the map: `alert_after`, cleared by `resumed` / `crew_ok`, dismissals shared with the map page in that browser), an event log of all cars for the last two hours, a clock, and a Day / Night switch that changes only that screen.

**Which cars:** every car heard from in the last day is shown; tick or untick cars in the header (remembered on that screen). *Show on map* opens the map tracker on that car.

**Not yet:** the shared layout library (RallyDash 1.6.0+, `layouts/` in the RallyDash S3 bucket) is not shown here; it would need a small function with read access to that folder.

**Gauge catalogue.** The in-car gauges and lights come from RallyDash's `web/fields.js` (`FIELDS`, `LAMPS`). The light ids used here are `sync`, `running`, `cranking`, `ase`, `wue`, `accel`, `decel`, `dfco`, `idle`, `rev_limit`, `launch`, `boost_cut`, `error`, `nitrous`, `fuel2`, `protect`, `vvt_error`, `fan`, `staging`, `out1`–`out8`, `clutch`, `armed`; an unknown light shows dashed with its id. The page knows the stock eight and the common ids (`clt`, `iat`, `afr`, `batt`, `map`, `tps`, `adv`, `duty`, `load`, `rpm`, `pw`, `ve`, `ego`, `dwell`, `boost`, `baro`, `fuel_press`, `oil_press`, `fuel_temp`, `oil_temp`, `maf`, `g_lon`, `g_lat`, `g_vert`, `yaw`, `gps_speed`, `heading`, `alt`, `sats`, `gear`, `vss`); a gauge it does not know shows unlit with its id as the label. Values the message does not carry (fuel trims and level on most OBD-II cars) stay unlit, as the design asks.

**Data.** One request a second: `get_vehicles?full=1` (every car's whole newest message), with `&dash=1` once a minute and `&events_since=` every 10 s. Fonts (DSEG7 Classic Bold Italic and Barlow Condensed, both SIL Open Font License) are in `fonts/` and served by your own site.

## RallyDash 1.4 data

Cars running RallyDash 1.4 or later send more than the original tracker. The app uses it automatically; older messages work as before.

| Data | What the app does |
|---|---|
| **OBD-II values** (`rpm`, `clt_c`, `iat_c`, `tps_pct`, `map_kpa`, `afr`, `load_pct`, `batt_v`, `advance_deg`, `maf_gs`, `oil_c`, `kmh`), sent with an empty `ecu` | Fill the RPM, coolant, intake, AFR gauges and the TPS and MAP bars; the others show in a row under the bars. PW and DC show `--` (not available over OBD-II). Only values the car sends are shown. |
| **`pts`** (the GPS fixes between messages) and **`gps_ms`** (when the fix was taken) | **Live:** the chosen car is drawn `live_delay_ms` (1.5 s) behind its newest fix and moves through every fix at the time it was taken; if messages stop it carries on along its last heading at its last speed for up to 2 s, then waits. **Replay:** each message's fixes become points on the line, so corners follow the real path, and every point is timed by `gps_ms`, so a backlog sent after a dead spot plays back in the right place. |
| **`evt`** (motion events) | Markers on the map: braking B (red), cornering C (amber), jump J (blue), impact ! (purple), spin S (teal), sudden stop X (grey), possible off !! (black, red ring). Tap one for the details. In replay the popup has **Play from here** (starts 3 s before). Live, the chosen car's events of the last two hours are shown. |
| **`possible_off`** from any car, after an impact or spin | A red alert at the top of the screen naming the car, the time, how long ago and what happened, and what the car has done since (still there and sending, moved on, or nothing heard), with **Show** (switch to that car and zoom to it) and **Dismiss**. It stays until dismissed, also after a reload; phones vibrate. When the page opens it shows alerts from the last two hours. A `possible_off` after a plain `stop` (GPS only: from 1.4.2, 50 mph to a standstill within 3 s, then still for 60 s) is only marked on the map; set `var alert_after = ['impact', 'spin', 'stop'];` in `setglobal.js` to alert on those too. No data from a car never raises an alert by itself. |
| **`resumed`, `crew_ok`** (RallyDash 1.4.2) | Clear the matching alert (same `ref_ms`) for everyone, with a green note for a minute: "Micra K11: the crew pressed WE'RE OK" or "moving again". If both arrive before someone opens the page, no alert is shown at all. |
| **`session_end`** (1.4.2) | Marked on the map (E). An alert still standing for that car says the run was ended and that no more data is expected; the other car's tooltip says "run ended". |
| **`engine`, `peak_g`** on `possible_off` (1.4.2) | Added to the alert text: "engine stopped, peak 4.6 g". |
| **`g_lon`, `g_lat`** | The g-meter in the dashboard: the dot is the peak g since the previous message (braking up, cornering to the side the car turns). |
| **`test = "1"`** (simulated data) | Left out of the live map, the other cars, events and replays, unless `show_test_data = true`. |

Live events and alerts come from `get_vehicles` (`?events_since=`), which every viewer asks every 10 seconds for the last 3 minutes of all cars' events, so they need `vehicles_url` set. Replay events come from the loaded messages, so they work without it.

`get_location` must return the whole stored payload (not only lat, long, speed and ecu) for the live smoothing, g-meter and OBD-II values to work. To check, open its address with `?c=<vehicle id>` in a browser: the reply should include `pts`, `g_lon` and the OBD-II fields when the car sends them.

## Stages and crew messages (RallyDash 1.10.0 and 1.11.0)

**Stages.** When the crew has chosen a stage on the trip meter, each message carries `stage`, `stage_state`, `stage_s`, `stage_len_m` and `stage_bogey_s`, and the car sends `stage_start` and `stage_finish` events.

- **Control Centre:** a line under each car's name shows the stage, its state, the running time (it keeps counting between messages), the bogey with the time left or over, and the length. A **Stage times** table lists every finish of the last two hours with time, bogey, difference, how it finished and distance. These are the trip meter's own times, so they are provisional, not official.
- **Map page:** stage starts (GO) and finishes (F) are marked on the chosen car's route and in replays.

**Crew messages** (`crew_msg` events, with a `code`; they can be queued and arrive late):

| Code | Control Centre | Map page |
|---|---|---|
| `sos` | Top alert, flashing, with sound if switched on. Never cleared by anything automatic; **Acknowledge** asks for confirmation | Same red alert, first in the list |
| `need_help`, `blocking` | Red alert until the same car sends `clear` | Same |
| `stopped_ok`, `mechanical` | Amber card until the car sends `clear` or `at_start`; settles that car's possible-off alert | Marker; settles the possible-off alert |
| `retired` | Car greyed out with RETIRED until it starts a stage again; settles a possible-off | Car's dot grey, "(retired)" |
| `clear` | Settles the car's possible-off, need-help and blocking alerts (never an SOS) | Same |
| `at_start` | Log only | Marker |
| `text` | Message card until dismissed | Not shown (free text is for rally control) |

When an alert someone could see is settled, a green note says why for a minute. When a page opens it looks back two hours for events, so an SOS sent before someone opened the page still shows. The Control Centre's **Sound** button (off by default; browsers only allow sound after a click) plays a tone for new alerts: a long pattern for SOS, two tones for red, one for amber or a message. These messages supplement the event's own safety procedures (OK/SOS boards, radio); they don't replace them.

**Not yet:** RallyDash's event library (`events/` in the RallyDash S3 bucket, stage names, lengths and bogeys) is not read or written by the web app.

## Several vehicles

Each car has its own vehicle ID: `veh-<GUID>` for cars set up with RallyDash 1.3 or later, `1` for the original ESP32/Pi tracker. Positions for every car are in the same `rally_tracker` table, with the vehicle ID as the partition key (`car_id`); the `RallyVehicles` table gives each ID a name. All three existing functions (`get_location`, `get_history`, `get_sessions`) already take the car as `c=`, so they need no change.

**What the app does with `vehicles_url` set:**

- A **vehicle picker** (top right) lists the cars by name. The chosen car drives the dashboard, the trail, Replay, the sessions list and share links. The choice is remembered in that browser.
- On first visit, the app picks the car heard from most recently.
- **Live view** shows the other cars as coloured, labelled dots, refreshed every `fleet_poll_ms`. A car not heard from for 10 minutes is faded; after a day it is left off. Click a dot to follow that car.
- **Replay** shows the chosen car only. Changing car in Replay clears what was loaded.
- **Share links** carry the vehicle (`v=`), so the person opening one sees that car whatever they had chosen.

Optional attributes in `RallyVehicles` that the app uses: `name` (shown everywhere), `colour` (for example `#ff5a5f`, the car's dot on the live map).

**The `get_vehicles` function** (`lambda/get_vehicles.py`, Python 3.12): `GET <address>` returns `{"vehicles": [{"vehicle_id", "name", ..., "latest": {"gps_time", "lat", "long", "speed", "time_stamp"} or null}]}`, sorted by name; `?latest=0` leaves out the positions. Its role needs `dynamodb:Scan` on `RallyVehicles` and `dynamodb:Query` on `rally_tracker`. The Windows script `5-add-vehicles-api.ps1` creates the role, the function and its public address (with both permissions AWS requires for new Function URLs since October 2025) and prints the `vehicles_url` line for `setglobal.js`.

To do it in the console instead: create function `get_vehicles` (Python 3.12), paste the file into `lambda_function.py`, Deploy; timeout 10 s; add the two permissions above to its role; add a Function URL with auth type NONE (the console adds both invoke permissions itself); put the address in `vehicles_url`.

The location server (`live_source = 'socket'`) serves one car only; use `live_source = 'poll'` with several cars.

## 11. Data format reference

### 11.1 Live reading (socket.io event `data_stream`)

A JSON string:

```json
{
  "gps_time": 1760434200000,
  "payload": { "lat": "54.2510", "long": "-2.9010", "speed": "42", "ecu": "0A,1F,..." }
}
```

`gps_time` is in milliseconds. `speed` is whatever unit your ESP32 sends (the app does not label it). The app also listens for `stream_started` and `stream_stopped`, and asks for the stream by emitting `start_stream` when it connects.

#### Poll mode (`get_location`)

In poll mode the browser fetches `get_location?c=1` and expects the newest reading. The app accepts whichever of these forms the API returns, so you do not need to change the API:

- a plain reading, exactly like the socket form above;
- an API Gateway wrapper such as `{"statusCode": 200, "body": "<the reading as a JSON string>"}`;
- DynamoDB's typed JSON (`{"gps_time": {"N": "..."}, "payload": {"M": {"lat": {"S": "..."}, ...}}}`);
- `{"Items": [...]}` or a list of readings (the newest is used).

If the reply is none of these, the status pill shows the start of what came back (for example `unexpected reply: ...`), which says what to fix.

### 11.2 The `ecu` string

A comma-separated list of uppercase hexadecimal bytes, or `NO_DATA`, or empty. The ESP32 builds it from the Speeduino's **Generic Fixed List** reply: the reply is `6E 32 7B` followed by **123 data bytes** in the legacy fixed order (checked against the 2025.01.7 firmware source; see `speeduino_protocol_reference.md`), and the string holds the **first 40 data bytes** only (the header is removed). Positions below are zero-based within those data bytes.

| Byte(s) | Field (from the reference) | How to read it |
|---|---|---|
| 0 | `secl`, a counter that goes up each second | the byte |
| 2 | `engine` flags | bit 0 running, 1 cranking, 2 after-start enrichment, 3 warm-up, 5 TPS accel, 7 MAP accel |
| 4, 5 | MAP (low byte, high byte) | 16-bit value in kPa: byte 5 times 256, plus byte 4 |
| 6 | inlet air temperature | byte minus 40, in degrees C |
| 7 | coolant temperature | byte minus 40, in degrees C |
| 9 | battery voltage | byte divided by 10, in volts |
| 10 | primary O2 (AFR) | byte divided by 10 |
| 14, 15 | RPM (low, high) | byte 15 times 256, plus byte 14 |
| 18 | VE | byte, in % |
| 19 | AFR target | byte divided by 10 |
| 20, 21 | injector pulse width 1 (low, high) | 16-bit value in microseconds; divide by 1000 for milliseconds |
| 23 | spark advance | signed byte, in degrees |
| 24 | TPS | 0.5 % steps (0 to 200): **byte divided by 2** gives the percentage |
| 29, 30 | **boost target**, **boost duty** | not an injector duty cycle |
| 31 | spark flags | bit 7 is **sync** (engine position known), bit 5 is error |
| 40 | barometer | byte, in kPa |
| 73 | TPS, raw | 0 to 255 |
| 100, 101 | vehicle speed sensor (low, high) | 16-bit value; the unit is set in the Speeduino configuration |
| 102 | **gear** | byte; worked out by the Speeduino |
| 103, 104 | fuel pressure, oil pressure | byte |

**How the dashboard reads it (v3.12).** `update_dashboard` in `js/map.js`:

1. **DC (injector duty cycle)** is not in the packet, so it is worked out: duty % = pulse width in ms x `INJ_SQUIRTS` x RPM / 1200. Set `INJ_SQUIRTS` in `setglobal.js` to match TunerStudio's "Squirts per cycle". (Earlier versions read bytes 29 and 30, which are the boost target and boost duty.)
2. **MAP** is read as 16-bit (byte 5 x 256 + byte 4). The bar fills at `MAP_BAR_MAX` kPa.
3. **TPS** is byte 24 divided by 2. This is correct; do not change it.
4. A string with too few bytes, or bytes that are not hex, is treated as a gap in the engine data (the last values are held for `ECU_HOLD_S`, then blanked).

**What the ESP32 does not send.** Only the first 40 of the 123 bytes are kept (`inIndex < 41` in `get_ecu_state`), so the barometer is the last useful field that arrives. **Vehicle speed (bytes 100 and 101), gear (102), TPS raw (73) and oil and fuel pressure are read from the Speeduino and thrown away.** The 40-byte string is also about as long as the message buffers allow (`jsonBuffer[250]`, queue entries of 325 characters), so sending more means changing the message format, for example sending selected bytes, or the hex without commas.

### 11.3 Replay data (`get_history`)

`GET .../get_history?c=1&s=<start, unix seconds>&f=<finish, unix seconds>` returns the raw DynamoDB form:

```json
{ "Count": 2,
  "Items": [ { "gps_time": {"N": "1760434200000"},
               "payload": {"M": { "lat": {"S": "54.2510"}, "long": {"S": "-2.9010"},
                                  "speed": {"S": "42"}, "time_stamp": {"S": "..."}, "ecu": {"S": "0A,1F,..."} }} } ] }
```

Note that the **request** times are in seconds and the stored `gps_time` is in milliseconds.

### 11.4 What the app expects of the table

A DynamoDB table (`rally_tracker` in the original deployment) with a **partition key** `car_id` (a String, holding the car number) and a **sort key** `gps_time` (a Number, in milliseconds), plus a `payload` map with the fields above.

---

## 12. Updating

- **The web app:** unzip or copy the new files over the old ones. **Do not overwrite `js/setglobal.js`** unless you mean to, because it holds your own settings. If a release adds a setting, it is described in the release notes and in [section 4](#4-configuration-reference), and the code has a built-in default so that an older `setglobal.js` keeps working.
- **Browsers cache files.** `index.html` adds a `?v=` number to each file, which is changed whenever the file changes, so a normal reload is enough. If something looks stale, hard-refresh with Ctrl+Shift+R.
- **The Lambda:** paste the new `lambda/get_sessions.mjs` into `index.mjs`, keep your five settings, and click **Deploy**.
- Keep a copy of your `setglobal.js` somewhere safe.

---

## 13. Troubleshooting

### 13.1 Map

| Problem | Check |
|---|---|
| Blank or grey map | The Console (F12) for a Google Maps error ([5.4](#54-google-maps-api-key)). Then `document.getElementById('map').offsetHeight` should not be `0`. |
| Map loads but never moves | The status pill. Grey means no data has arrived. |
| The dashboard shows `--` everywhere | No ECU data is arriving, or the newest reading is older than `NO_DATA_AFTER_S`. |

### 13.2 Status pill messages

| Message | Meaning |
|---|---|
| `Waiting for data...` | Nothing received yet. |
| `Last update 10:05:55` | The time of the newest reading. A suffix like `2m ago` appears when it is older than `LIVE_AGE_S`. |
| `No data` | The newest reading is older than `NO_DATA_AFTER_S`. |
| `Cannot reach location server (HTTP 502)...` | Socket mode. The socket could not connect. The code in brackets says why: `HTTP 404` means the request went to the wrong place (check the load balancer rule and socket.io path), `HTTP 502`/`503`/`504` mean the load balancer cannot reach a healthy server (check the target group's health and the security group), `HTTP 400` means the server rejected the request (often its allowed-origin setting), and a bare `(xhr poll error)` means no reply at all (network, certificate or CORS problem). Opening `https://YOUR_DOMAIN/socket.io/?EIO=4&transport=polling` in a browser should show text starting `0{"sid":`. |
| `Not in poll mode: add live_source = 'poll' (HTTP 404)` | You have set `live_poll_url` but not `live_source`, so the app is still in socket mode and is trying a socket.io server that is not there. Add `var live_source = 'poll';` to `setglobal.js` and hard-refresh. (`live_poll_url` only does anything in poll mode.) Also make sure `js/map.js` is a version that has poll mode (`index.html` should load `map.js?v=7` or higher). |
| `Cannot read location data (HTTP 502)...` | Poll mode. The `get_location` API could not be read. `network error` usually means a CORS or certificate problem. `unexpected reply: ...` shows what the API sent back instead of a reading. One failed request is ignored; the red dot appears after three in a row. |
| `Connection lost - retrying...` | The socket to `location_server` dropped after working. It reconnects by itself. |
| `Connection lost · last update ...` | The socket dropped after data had arrived. |
| `Blocked: location_server must be https:// (this page is https)` | The page is https but `location_server` is `http://`. See [section 9](#9-https-and-an-aws-load-balancer). |
| `Replay 09:30:42` | Replay mode, at that recorded time. |

### 13.3 Live video panel messages

| Message | Meaning |
|---|---|
| `Live video is not configured` | `livecam_base` is missing or still contains `YOUR_`. |
| `Blocked: this page is https, so livecam_base must be https:// too` | Mixed content. See [section 9](#9-https-and-an-aws-load-balancer). |
| `Connecting...` | Setting up. If it never finishes, UDP 8189 or `webrtcAdditionalHosts` ([6.3](#63-configure)). |
| `Camera offline - waiting for it...` | Nothing is publishing to MediaMTX. The browser console shows 404s on `/cam/whep`, which is normal in this state. See [7.9](#79-pi-and-video-problems). |
| `Cannot reach video server - retrying...` | The address or port is wrong, or the network blocks it. |
| `Video server error (N) - retrying...` | MediaMTX returned an error. Check `journalctl -u mediamtx`. |
| `Not authorised to view this camera` | MediaMTX's `read` permission does not allow it. |
| `Video stalled - reconnecting...` / `Signal lost...` | The stream stopped arriving. It reconnects by itself. |
| `Live video is not available in this browser` | The browser has WebRTC switched off or unsupported. |
| `Tap to play` | The browser blocked autoplay. Tap the picture. |

### 13.4 Sessions and replay

See [8.4](#84-if-it-fails) for sessions-list errors. A replay loads up to 24 hours at a time, fetched an hour at a time. When Get data fails, the alert says why:

| Alert | Meaning and fix |
|---|---|
| `No Data Found Between These Dates` | The request worked and the window really has no readings (HTTP 404 or an empty list). |
| `Could not load replay data (HTTP 500: AccessDeniedException)` | The `get_history` function's role has no permission to read the table. Add the inline `dynamodb:Query` policy ([8.7](#87-the-get_history-and-get_location-functions-python)). |
| `Could not load replay data (HTTP 500: ResourceNotFoundException)` | Wrong region or table name in the function. |
| `Could not load replay data (HTTP 502). The replay function itself failed or timed out` | The browser got a bare `Internal Server Error`: the function crashed, ran out of time, or its reply was too big. Most often the **timeout is still the 3-second default** (set 30 seconds and 512 MB, [8.7](#87-the-get_history-and-get_location-functions-python)). Check the function's log for `Task timed out`, `Runtime.HandlerNotFound` (the code is not in `lambda_function.py`, or the handler setting is not `lambda_function.lambda_handler`) or `Response payload size exceeded`. |
| `Could not load replay data (HTTP 403)` | The Function URL is not public. Recreate it with auth type NONE. |
| `Could not load replay data (HTTP 400: ...)` | The function rejected the request. The reason follows the colon. |
| `Could not reach the replay data service (network or CORS problem)` | Wrong address, or CORS. The functions send the CORS header themselves, so leave the Function URL's own CORS settings empty. |
| `The replay data service sent a reply the app does not recognise` | `history_url` points at the wrong function (for example `get_location`). |
| `Could not read the replay data (the reply was not valid JSON)` | `history_url` points at something that is not the function. |
| `There is a lot of data in this period, so only the first part could be loaded` | The reply hit the size limit. Choose a shorter Duration. |

Press F12 and open the Network tab, then Get data again: the request to your `history_url` shows its status and reply.

---

## 14. Security notes

- **Sign-in (3.37).** The cars' data is only reachable signed in (each person sees only the cars they may), or
  through an account's public link. See *Sign-in and who sees what* at the top. The page files themselves are public,
  and hold no secrets. **The live video is still public** until MediaMTX checks the sign-in too.
- **The Google Maps key** is visible in the page. Restrict it to your site's addresses and to the Maps JavaScript API ([5.4](#54-google-maps-api-key)).
- **MediaMTX:** the `any` read user lets anyone view the stream. A password for viewers does not help, because it would have to be written into the page's JavaScript where anyone can read it. Use a login in front of the site, or MediaMTX's token or JWT authentication, if you need real control. The publish password protects the Pi's feed from being hijacked. Choose a strong one and keep it only on the Pi (`/etc/camstream.env`, mode 600) and in `mediamtx.yml`.
- **The `get_sessions` Function URL** is public like the existing API. It only returns time ranges, but anyone with the address can trigger a database read. If that concerns you, put it behind API Gateway with throttling.
- **Never put AWS access keys in code, and never paste passwords or secret keys into chats, issues or the repository.** Lambda functions do not need keys: give the function's role the permission it needs ([8.7](#87-the-get_history-and-get_location-functions-python)). If a key has been exposed in any way, treat it as compromised: in IAM, find the user it belongs to, open Security credentials, make the key **Inactive** and then **delete** it, and look through CloudTrail for activity you do not recognise. A key that was written into a function's code may also still be in older versions of that function and in any copy of the code (including a git history).
- Restrict SSH (port 22) to your own address, and keep the Pi and the instance updated.

---

## 15. Ideas and known limits

### 15.1 Gear detection (not built)

The Speeduino can work out the gear itself when it has a vehicle-speed sensor, and its Generic Fixed List reply already contains both values: **vehicle speed at bytes 100 and 101, and gear at byte 102** ([11.2](#112-the-ecu-string)). So nothing needs inferring in the app. Two things stand between those bytes and the dashboard:

1. **The Speeduino needs the sensor and the gear ratios** set up in TunerStudio.
2. **The ESP32 keeps only 40 of the 123 bytes**, so it never sends bytes 100 to 102. The firmware's message format has to change to carry them (see 11.2). The app could then show a gear number, and use the ECU's speed with the GPS as a fallback.

If you add a sensor for the Speeduino:

- Do not share the Terratrip's **2-wire** sensor with the Speeduino. A 2-wire sensor is a passive type with no power wire, and connecting both devices to it can upset the trip meter. A separate sensor is safer.
- The Speeduino normally uses a **3-wire Hall sensor** powered from the ECU. Check the Speeduino documentation for the vehicle-speed input and its pin for your board and firmware.
- A sensor on the **gearbox output or propshaft** gives the best gear detection. A driven wheel is nearly as good. A non-driven wheel gives true ground speed but suffers in wheelspin.
- Once it is running, `speeduino_test.py --rt n` shows bytes 100 to 102 (15.3), so you can check the values before changing any firmware.

### 15.2 The ESP32 firmware: what it does

From the firmware's `main.cpp` (two FreeRTOS tasks). The values in `tracker.h` (`ECU_BAUD`, `ecu_cmd`, the size of `ECU_Data`) were not seen, so check them there.

- **Reading the ECU** (`get_ecu_state`, every 100 ms, on the serial port set up with pins RX 19 and TX 18, 8N1):
  1. It empties the receive buffer and sends **one byte, `ecu_cmd`** (0x6E, the Generic Fixed List request).
  2. It waits up to **400 ms** for a reply shaped like **`6E 32 LL` followed by `LL` data bytes**: the command byte, then `0x32`, then a length byte.
  3. It keeps the **first 40 data bytes** as an uppercase, comma-separated hex string. That string is the `ecu` field the dashboard decodes, which is why the dashboard's byte positions count from the first data byte, after the 3-byte header.
  4. If no valid reply arrives in time, the `ecu` string is left empty.
- **Reading the GPS** (TinyGPS++, on its own serial port): latitude, longitude, time and **speed in miles per hour** (`gps.speed.mph()`).
- **Publishing:** whenever the GPS reports a new position, it builds one JSON message with `time_stamp`, `lat`, `long`, `ecu` and `speed` (all as text) and puts it on a 250-entry queue. The other task sends the queue to AWS IoT Core over MQTT with TLS (the topic `AWS_IOT_PUBLISH_LOC`), and the readings reach the DynamoDB table from there. The same message is also served at `http://<ESP32 address>:9090/`.

Points to be aware of when testing on a bench:

- **No GPS fix probably means no data.** As written, `get_gps_state()` loops until the GPS reports a new position, and it is called from the same loop that reads the ECU and builds the message. Without a fix (for example indoors), the loop would stay inside it, so after the first read the ECU would not be polled again and nothing would be published. This is a reading of the code, not something that has been run. If it is right, an ESP32 tested away from a GPS signal looks as if the ECU read has failed. A non-blocking version would only feed the GPS bytes that have arrived and return.
- **The Speeduino must be in Generic Fixed List mode** for this request to be answered ([15.3](#153-testing-the-speeduinos-serial-port-from-a-pc)). A tune reload or firmware update can reset the secondary serial protocol setting.
- Nothing prints the ECU string on the ESP32's own serial output, so a failing ECU read is silent. One `Serial.println(ECU_Data)` after `get_ecu_state()` makes it visible.

### 15.3 Testing the Speeduino's serial port from a PC

`tools/speeduino_test.py` checks that raw data can be read from the Speeduino's **secondary serial port** using a USB-to-serial adapter, with no ESP32 involved. It is useful for separating "the wiring or settings are wrong" from "the ESP32 code is wrong".

```
py -m pip install pyserial            (the package is "pyserial", not "serial")
py tools\speeduino_test.py --list              the COM ports
py tools\speeduino_test.py COM5 --scan         find the baud rate that answers
py tools\speeduino_test.py COM5                full test: S, Q, then a realtime packet
py tools\speeduino_test.py COM5 --watch --log run.csv      keep reading, and save each reading
py tools\speeduino_test.py COM5 --send "72 00 30 00 00 4B 00"      send any bytes and show the reply
py tools\speeduino_test.py COM5 --loopback     test the USB-serial adapter itself (Speeduino unplugged)
py tools\speeduino_test.py COM5 --diagnose     listen with nothing sent, then send harmless bytes: is it a real protocol?
py tools\speeduino_test.py COM5 --probe        send the standard read-only requests (S, Q, C, F, A, n, r) and show each reply
py tools\speeduino_test.py COM5 --monitor 15   listen only for 15 s and send nothing; describes what arrives
py tools\speeduino_test.py COM5 --scan --rt n  Generic Fixed List mode: find the baud rate using the 0x6E request
py tools\speeduino_test.py COM5 --rt n         Generic Fixed List mode: full test, as the ESP32 does it (--cmd HEX sets the request byte)
```

The full test sends `S` (signature) and `Q` (firmware version), which are the simplest "is anyone there" checks, and then the realtime request (`A`, or `--rt r --length N` for the newer command). It prints the reply as a hex dump with byte positions, as the comma-separated `ecu` string the dashboard reads, and decoded using the same byte positions as `js/map.js`. Check those decoded values against TunerStudio at the same moment. The number of bytes a Speeduino sends varies with its firmware version, so the script reports the length it receives. The CSV log has one row per reading: the time, then the `ecu` string.

**Reading the `--scan` output.** The scan tries 15 baud rates from 4,800 up to 2,000,000 and prints what came back at each, asking twice to see whether the reply repeats. A line with `YES` is the answer. If instead every rate returns a few junk bytes (mostly `00`), look at the tags. **`[identical on repeat]` means the junk is deterministic**: random noise would differ each time. That is *either* a real, repeatable transmission from the device *or* a repeatable electrical artefact, for example the adapter's own transmit signal coupling into a receive wire that is floating or wired to the wrong pin, which looks the same every time. Do not assume it is the device replying until the link test in 15.5 has shown the wiring is sound. The junk gets **longer** the higher the listening speed, but that is normal for any reply heard at the wrong speed and does not mean the device is fast: the bytes shown at the device's own rate (115200 for a Speeduino by default) are its genuine reply. If the junk **differs** each time it is noise: check the wiring, the ground, which pin the adapter's RX is on, and the voltage level. Before scanning, the script also listens for a second with nothing sent. If bytes arrive on their own, it warns you (a noisy or floating line, or a device that streams by itself; use `--monitor`). Some adapters cannot do the highest rates, and the scan says so and carries on.

**Is it really answering? (`--diagnose`).** A reply that merely exists proves nothing: a port that sends the same bytes after every byte it receives is not speaking a protocol. `--diagnose` listens for six seconds with nothing sent, then sends harmless bytes (a null byte, a space, 0xFF, and the read-only `S`, `Q` and `C`), and says which of these it is: broadcasting by itself, answering every byte with the same fixed message, streaming varying data, or genuinely interpreting what it is sent. It then lists the physical tests that separate the causes. `--probe` also judges each reply against the request it answered (for example `C` must answer `01`, and `S` and `Q` must contain the Speeduino name) and says plainly if the same bytes come back to every request.

**Finding out what a port answers (`--probe`).** `--probe` sends these read-only requests one at a time, twice each, at the chosen baud rate, and shows every reply as hex, as text where it is text, and whether the repeat matched: `S` (signature), `Q` (firmware version), `C` ("is anyone there", normally answers `01`), `F` (protocol version), `A` (realtime data), `n` (Generic Fixed List) and `r` (the newer realtime request). It then says whether the port speaks the plain single-letter protocol. Nothing it sends writes, burns or changes any setting. The requests are from memory of the Speeduino protocol, so any reply to any of them is useful. `--probe --framed` adds two CRC-framed requests (length, letter, CRC-32), which some newer firmware expects. They are optional, because each ends in four arbitrary CRC bytes that a plain-protocol device reads as commands. The two frames sent contain no letters of any known write or burn command, but use this on the bench only, and read the warning it prints first.

**A lone `00` is not a reply.** A UART reports a `00` byte when its line is held low for longer than a byte (a break) or glitches. If every request is followed by a single `00` and nothing else, the receive wire is not really connected to the Speeduino's transmit pin: it is floating, or wired to the wrong pin, or picking up the adapter's own transmit signal. On an **inverted** line (see 15.5) the same lone `00` appears as the break the adapter reports when the line falls back to its idle-low level after a burst. Another common cause is wiring the signals straight across. **Pin 14 on a Mega is labelled TX3 but is an output, so it goes to the adapter's RX; pin 15 (RX3) is an input and goes to the adapter's TX.** The script now recognises this case and says so (full test, `--probe`, `--diagnose` and `--scan`).

**The secondary serial protocol setting.** TunerStudio has a setting for which protocol the secondary serial port uses (its name and options vary with firmware version). In **TunerStudio** mode the port behaves like the primary one: it answers requests such as `S`, `Q`, `A` and `r`. In **Generic Fixed List** mode it answers a single request, the byte `0x6E` (the letter `n`), and the earlier ESP32 set-up used exactly that. In that mode `S`, `Q` and `A` get no reply at all, so the default test and `--scan` find nothing even though everything is wired correctly. Use `--rt n` (with `--scan` too). Every reply is also decoded with the Speeduino's own layout (all 119 bytes are named, and `--all` lists them), and the output ends with a **dashboard check** that says what `js/map.js` would show for that packet and where it disagrees with the reference (11.2). The test contains a line-for-line port of the ESP32's reply parser (15.2). It reports whether **your ESP32 code would accept the reply** (the header `6E 32 LL`, then `LL` data bytes), and prints the exact `ecu` string the ESP32 would send (the first 40 data bytes). If the header is missing, it says the ESP32 would time out, and falls back to decoding the reply at several offsets and marking the one that gives sensible numbers (RPM, coolant and inlet temperatures, AFR, throttle). Use that value as `--skip N`. `--watch --rt n` does the same on each reading, and its CSV log holds the string the ESP32 would send. Other options may transmit on their own at a fixed rate or expect different framing. To see what a mode sends without asking for anything, set it in TunerStudio, burn it to the Speeduino, and run `--monitor`. It sends nothing, and reports whether bytes arrive, how big each burst is, how often they repeat, and whether they look like text lines (for example CSV).

**If the Speeduino's secondary port will not answer as expected (firmware and settings).** The Speeduino's own release notes (https://github.com/speeduino/speeduino/releases) list several fixes to the secondary port in the 2024 fix releases, so the firmware version matters:

- secondary comms did not work if one of its two pins had been given an I/O function in the tune;
- serial comms, primary and secondary, could fail if malformed or unexpected data arrived on the secondary port (so probing it with odd bytes can upset an affected version: power-cycle the Speeduino afterwards);
- the secondary TunerStudio protocol could be tried even while a USB connection was active, which was changed so that it is not allowed;
- a general hardening so corrupt data no longer causes pauses or hangs.

Checks that cost nothing: the firmware version (the reply to `Q`, or TunerStudio); that **Enable secondary serial** is on; that the two secondary pins (Serial3 on a Mega 2560 is pins 14 and 15) are not assigned to another function in the tune; whether the USB cable is connected; and, after changing any setting, **burn it and power-cycle**. Flashing new firmware can also reset the settings, and restoring an old tune can put back a pin assignment that blocks the port. In older source, the secondary-protocol choices were listed as generic fixed list, generic ini-file list, CAN, msDroid and RealDash; the exact names in TunerStudio depend on the firmware version. The main loop looks at the secondary port only every 32nd pass, so a reply can take a few tens of milliseconds, which is why the script waits at least 0.6 s. If the firmware was changed, the reply header the ESP32 expects (`6E 32 LL`) may no longer be what that version sends, even when the port itself works; the script shows what really comes back.

**What the firmware source does on the secondary port** (read from `comms_secondary.cpp`, `comms.cpp` and `comms_legacy.cpp` of the firmware whose version strings say 2025.01; check that matches what is flashed). The part that calls it (`speeduino.ino`) and the port set-up were not included.

- **Generic Fixed List and Generic ini list:** single letters are handled one at a time in `secondserial_Command()`. `n` replies `6E 32 7B` followed by 123 data bytes (126 bytes in all; the layout sheet names 119 of them). `A` replies `41` followed by 75 bytes. `S` and `Q` reply with text. So **in these modes `S` and `Q` should answer too**: a port that answers nothing at all is not a problem with the `n` request or its header.
- **TunerStudio protocol:** everything is handed to the same receiver as the USB port. Single letters count as legacy commands only until a CRC-framed command has been handled on either port; after that they are locked out until the next power cycle. Anything else is read as a framed message (2-byte length, payload, CRC-32), so a lone letter waits 400 ms and then gets a 7-byte "timeout" frame, `00 01 80 3F BA 6C AD`. A TunerStudio connection made over the USB port also switches the TunerStudio protocol off on the secondary port until the next power cycle.
- **So test in this order:** change settings over USB, burn, **switch the Speeduino fully off and on**, and do not connect TunerStudio again before testing the secondary port. Disconnecting the USB cable is not the same as a power cycle.
- **Explained: the signal was bit-inverted.** The six bytes `FD FF 60 91 52 00` first captured are the Speeduino's own timeout reply (`00 01 80 3F BA 6C AD`) heard through an **inverted line** (idle low, start bit high): a UART model of that gives `FD FF 60 91 52` and then a differing last byte, so five of the six bytes match. The firmware was behaving exactly as the source says. See 15.5 for the heartbeat capture that confirmed it (24 of 24 bytes).
- **A fingerprint for "the Speeduino hears something it does not understand".** Run on the real firmware in the simulator ([15.4](#154-simulating-the-speeduino-no-hardware-needed)): in **TunerStudio mode** every byte that is not a valid request (0x00, 0x80, 0xE6, 0xFF and so on) is answered with exactly `00 01 80 3F BA 6C AD`; in **Generic Fixed List mode** the same bytes get **no reply at all**, and only an exact letter (`n`, `S`, `Q`, `A`, `r`) is answered. So "silent in Generic mode, one fixed reply to everything in TunerStudio mode" is what the firmware does when the bytes reaching it are not the letters that were sent. Two causes fit: legacy letters locked out after a CRC-framed command (power-cycle to clear), or the request arriving corrupted (baud, signal level, wiring or noise on the PC to Speeduino direction). `--scan` now recognises that exact frame: the baud rate at which it arrives **intact** is the Speeduino's real transmit speed, and it tries 23 rates, including several either side of 115200. If the frame is still what comes back after a power cycle, the request is being corrupted on the way in.
- **Do not read a baud rate out of garbled bytes.** A search for a transmit speed that would turn the timeout frame into the captured `FD FF 60 91 52 00` found no candidate that stood out, so the captured bytes could not be explained that way; they turned out to be an inverted signal instead (above).

**Watching the secondary handler from inside.** With the Arduino serial monitor on the Mega's USB port at 115200, add these lines at the top of `secondserial_Command()` (remove them afterwards; they use the port TunerStudio uses):

```cpp
Serial.print(F("SEC proto=")); Serial.print(configPage9.secondarySerialProtocol);
Serial.print(F(" enable="));   Serial.print(configPage9.enable_secondarySerial);
Serial.print(F(" avail="));    Serial.print(secondarySerial.available());
Serial.print(F(" first=0x"));  Serial.println(secondarySerial.peek(), HEX);
```

Then send one byte from the PC. **No line at all:** the handler is never called (the main-loop call, the enable setting, the port set-up, or a settings mismatch between TunerStudio's `.ini` and this firmware). **A line with `first=0x6E` but no reply:** the fault is inside the reply code (`sendValues`, the log function, or the Mega's transmit side). **A line with a different first byte:** the Mega is receiving corrupted bytes (baud or signal level at its receive pin). **`proto=` is not the value selected in TunerStudio:** the `.ini` and the firmware disagree about the setting.

**Test the adapter first.** Unplug the Speeduino, join the adapter's TX pin to its RX pin with a jumper wire, and run `--loopback`. It sends 280 bytes and checks they all come back. If it passes, the driver, the COM port and the adapter work, and any remaining problem is on the Speeduino side. `--list` also names the adapter's chip (CH340, FTDI, CP210x or Prolific) so you know which Windows driver it needs. On Windows, Device Manager (Ports) shows the adapter without a yellow warning triangle once its driver is installed.

**Use a TTL adapter only.** An adapter with bare pins labelled TX, RX and GND is TTL. A cable ending in a 9-pin D-shaped plug is RS-232, which swings to about plus and minus 12 V and can damage the Speeduino's serial pins.

Wiring: the adapter's TX goes to the Speeduino's secondary-serial RX and its RX to the Speeduino's TX (they cross over), with the grounds joined and the adapter's power pin left unconnected. The logic levels must match (a Mega-based Speeduino is 5 V, a Teensy-based one is 3.3 V). Close TunerStudio first, because only one program can use a COM port.

If nothing answers, the script prints a checklist: baud rate, wiring, voltage level, whether the secondary serial option is enabled in TunerStudio, and whether another program has the port.

### 15.4 Simulating the Speeduino (no hardware needed)

`speeduino-sim/` (a separate zip) builds the **official Speeduino firmware** for the Mega 2560 and runs it in the simavr AVR simulator, with the secondary port (Serial3) exposed as a virtual serial port. `speeduino_test.py` can talk to it exactly as it talks to a real Speeduino, and `avr-gdb` can stop it inside `secondserial_Command()` and read its variables. It needs Linux (on Windows, WSL). See `README_SIM.md` in the kit. The Speeduino project's own build file selects simavr as the debug tool for the Mega, so this is a supported way to debug it.

What the simulation of stock firmware 2025.01.7 established, and how it differs from a real Mega:

- **In Generic Fixed List mode** it answers `n` with `6E 32 7B` plus 123 data bytes (126 in all), which the ESP32's parser accepts; `S`, `Q`, `A` and `r` answer too. So the firmware logic for the ESP32's request is sound.
- **In TunerStudio mode on a fresh boot** it answers `S`, `Q`, `C`, `F` and `A` normally. **After a single CRC-framed command** (which is what TunerStudio sends when it connects over USB, and what `--probe --framed` sends) **every plain letter gets the same 7-byte reply, `00 01 80 3F BA 6C AD`, until the Speeduino is power-cycled.** That reproduces the "same reply to every request" symptom, but not its bytes (the captured reply was `FD FF 60 91 52 00`), which remain unexplained.
- The two secondary-serial settings are **forced** in the simulation (a simulated Mega starts with an empty EEPROM), and the electrical side (baud error, signal levels, wiring, the adapter) is not simulated. So a result in the simulation shows what the code does when the port is enabled, not whether the real Mega's saved settings or wiring are right.

### 15.5 Isolating the serial link (no Speeduino firmware)

`serial3_link_test.ino` (version 2) is a small Arduino sketch (about 6 KB) that tests the real serial link between the PC's adapter and the Mega's Serial3, with **no Speeduino firmware involved**. Flash it to the same Mega or test board instead of Speeduino for a few minutes, then put Speeduino back. (While it is on the board, TunerStudio will report a "signature mismatch" because it reads the sketch's text. Choose **Work offline** or close the dialog, and do **not** choose "Update ECU Definition".)

Wiring (5 V logic): adapter RX to **pin 14 (TX3, an output)**, adapter TX to **pin 15 (RX3, an input)**, grounds joined, and the adapter's power pin left unconnected. The two signal wires cross over.

What the sketch does:

- sends `MEGA-TX3-OK 0123456789` on Serial3 every 2 seconds (not while bytes are arriving);
- echoes every received byte straight back;
- prints, on the Mega's **USB serial port** (serial monitor at 115200): every burst of bytes that **arrived on pin 15**, in hex (with a warning when a burst is all `00`), and every 5 seconds a **status line** with the idle level of pin 15 and pin 14 (HIGH is right for both when idle), the bytes received, and how many were `00`. Connecting TunerStudio or opening the serial monitor resets the Mega; that is normal.

The two halves of the link are tested separately, because the Mega's USB monitor shows what arrived at pin 15 and the PC shows what came from pin 14:

| What the Mega's USB monitor shows | What it means |
|---|---|
| `RX3 1 byte(s): 53` after the PC sends `S`, and the PC gets `53` back | The link works both ways at 115200. The problem is in the Speeduino's state or configuration, not the link |
| `RX3` lines appear but every byte is `00`, or the status line says **pin15 idle=LOW** | The PC to Mega direction is the fault: pin 15 is held low or sees a break. Check the adapter's TX wire, the ground, the adapter's logic level, and that it is not an RS-232 type |
| No `RX3` lines at all when the PC sends | Nothing reaches pin 15: the adapter's TX wire is not connected to pin 15 (or the adapter's TX is dead) |
| `RX3` lines are correct, but the PC (`--monitor 10`) hears no heartbeat and gets no echo | The Mega to PC direction is the fault: pin 14 to the adapter's RX wire |

Run on the PC: `py speeduino_test.py COM11 --monitor 10` (listen only: the heartbeat), `py speeduino_test.py COM11 --send "53"` (one byte, then look at the Mega's monitor), and `py speeduino_test.py COM11 --loopback` (280 bytes out and back, which should say `LOOPBACK OK`).

The sketch was checked by running it in the simulator of 15.4 (the heartbeat keeping going after the PC has sent bytes, the echo, the all-zero warning and the loopback all behave as described). The **pin-level report could not be checked there** (the simulator does not drive the pins high when idle), and none of it has run on a real Mega.

**First real result: an inverted signal.** With the link-test sketch on a real Mega, `--monitor` heard the heartbeat every 2.003 seconds, 24 bytes each time, but the bytes were `59 5D 5C 5F 69 D5 2A 56 0B A5 FD 9F 9D 9B 99 97 95 93 91 8F 8D E5 EB 00` instead of the text `MEGA-TX3-OK 0123456789` plus CR and LF. The ten digits arrived as `9F 9D 9B 99 97 95 93 91 8F 8D`: descending by 2 where the digits ascend by 1, which is what bit inversion does. A UART model fed the inverted line reproduces **all 24 bytes exactly**, and the best un-inverted model matches none. So the Mega's transmit wire reaches the adapter, but the signal is inverted somewhere between them. `speeduino_test.py` now checks captured bytes against known messages (the heartbeat, the Speeduino's timeout reply and its signatures) heard through an inverted line, and says so in `--monitor`, `--scan`, `--probe`, `--diagnose` and the full test.

An inverted link explains everything seen on that bench: replies that look like junk; a lone `00` after each send; no answer in Generic Fixed List mode (the request arrives inverted, so it is not a valid letter); and one fixed reply to everything in TunerStudio mode (the Speeduino answering garbage with its own timeout frame).

**What causes it, and what to do.** The usual cause is a USB-to-serial adapter with a **9-pin D-shaped plug (RS-232)**. Such an adapter swings between roughly +9 V and -9 V and inverts the data, so it cannot talk to a Mega's 5 V pins in either direction, and **its transmit output goes negative, which can damage the Mega's RX3 pin**. Disconnect it from the Mega. Use a **TTL-level adapter** (a small module with pins labelled TX, RX and GND, usually FTDI, CP2102 or CH340, set to 5 V logic), or put a MAX3232-type level shifter between the Mega and the RS-232 adapter. To confirm what you have, measure the adapter's TX pin against GND with nothing connected: a TTL adapter idles at about +3.3 V or +5 V, an RS-232 one at about -5 V to -12 V. The link-test sketch's status line shows `pin15 idle=LOW` when the adapter's TX is inverted. This is a diagnosis from a model that reproduced the captured bytes exactly, not a measurement of the adapter itself.

**About debugging the real Mega with a debugger.** As I understand the options (not tried here): real on-chip debugging of an ATmega2560 needs a JTAG tool (Atmel-ICE, AVR Dragon and similar); Arduino-style fuse settings usually have JTAG switched off, so a fuse change would be needed, and JTAG takes over pins A4 to A7. The software alternative (PlatformIO's `avr-stub`) talks over the USB serial port, needs the code built with little optimisation, and Speeduino is already about 218 KB of the 256 KB flash, so it may not fit. Either way, **a breakpoint stops the processor while the UART keeps receiving**, so stepping through the code loses the very bytes under investigation. For timing and corruption problems, the link test, a few `Serial.print` lines and a cheap logic analyser on pins 14 and 15 are more reliable than a debugger. The simulator (`debug_tool = simavr`, already set in Speeduino's `platformio.ini`) can single-step the same firmware without touching the hardware, but only with the bytes you feed it.

### 15.6 Testing the ECU link from the ESP32 itself (no PC adapter)

`esp32_ecu_test.ino` removes the PC adapter from the picture. It runs on the ESP32 and asks the Speeduino for its Generic Fixed List data exactly as the tracker firmware does: the same pins (RX 19, TX 18), the same request byte, the same 400 ms wait, and the same reply parser. It needs no GPS, WiFi or AWS. Flash it **instead of the tracker firmware** for a few minutes, keep the ESP32's **existing wiring and level conversion** to the Speeduino's Serial3, set `ECU_BAUD` and `ECU_CMD` to the values in `tracker.h`, and open the serial monitor at 115200. The Mega's pins are 5 V and the ESP32's are 3.3 V and not 5 V tolerant, so never connect the Mega's TX3 straight to an ESP32 pin.

Once a second it prints what it sent and received. On success: `ACCEPTED: header 6E 32 7B, then 123 data byte(s)`, the 40-byte `ecu` string the tracker would send, and a decoded line (RPM, coolant, inlet air, MAP, battery, AFR, and the raw TPS byte). If bytes arrive without the header it says so, with the likely causes (wrong baud, wrong secondary-serial mode, an inverted or RS-232-level signal); if nothing arrives it lists the wiring and settings to check. Before testing: the Speeduino running (not a test sketch), secondary protocol Generic Fixed List and saved, then **power-cycled fully**, with no TunerStudio connection over USB.

How it was checked: its parser matched the script's port of the tracker's `get_ecu_state()` on 6,000 generated byte streams (3,720 of them accepted) with no differences, and the sketch's own code, unmodified, was run on a PC against the **real Speeduino 2025.01.7 firmware in the simulator** (15.4): the reply was accepted, the live counter in the first byte advanced each second, and a Mega echoing bytes gave the "no header" message. It has **not** been compiled for or run on a real ESP32 (the ESP32 core was not available), so check for typos when you compile it.

**An RS-232 to RS-485 converter cannot be used as a substitute adapter.** RS-485 is a differential signal on an A/B pair at different levels again, and it cannot connect to the Mega's 5 V pins. The RS-232 adapter's problem was signal level and polarity, and this converter adds no TTL side.

### 15.7 Known limits

- **Speed is in miles per hour.** The ESP32 firmware sends `gps.speed.mph()`. The speed gauge runs 0 to 100 with no unit label; edit `GAUGE_DEFS` in `js/gauges.js` if you want a label or a different range.
- **Replay loads up to 24 hours at a time.** Long windows are fetched an hour at a time and joined, so they take a few seconds; the panel shows the progress. Longer sessions appear as several parts unless `sessions_config.maxSegmentS` is raised.
- **Live video needs UDP 8189** to reach MediaMTX directly. It cannot go through a load balancer.
- **Everyone watches the same video quality.**
- **Times are in the browser's local time**, including replay start times and the sessions list.
- **Modern browsers only.** The app uses WebRTC, `datetime-local` inputs and CSS grid.
