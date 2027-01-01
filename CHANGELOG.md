# RallyDash Cloud: changelog

## 1.51.5

- **The marketing pages fit computer screens properly.** On a big monitor they were a narrow strip down the middle, with small text: now the
  page is wider, and everything on it larger. On a small laptop, or in part of a screen, they fell into the phone's single column
  with huge pictures: now the words and pictures stay side by side. Phones see what they did before.
- On How it works, the boxes always fill their rows.
- The rules are in one new file, `tracker/app/css/site.css`, used by the home page, How it works, Analysis and Contact.

Deploy: `deploy.ps1 -Steps tracker,check`. No change to the apps is needed.

## 1.51.4

- **The steering wheel is no longer cut off** where it shows through the seat's belt slot, in the picture of the controller on the roll cage.

Deploy: `deploy.ps1 -Steps tracker,check`. No change to the apps is needed.

## 1.51.3

- **The picture of the controller on the roll cage has the same service area outside as the cockpit picture beside it**, in place of a
  computer-drawn one that looked artificial.

Deploy: `deploy.ps1 -Steps tracker,check`. No change to the apps is needed.

## 1.51.2

- **The picture of the controller on the roll cage is tidier**: the dust and dirt are gone, the harnesses are one even red, and a
  service area shows through the windows, to go with the picture beside it.

Deploy: `deploy.ps1 -Steps tracker,check`. No change to the apps is needed.

## 1.51.1

- **The picture of the controller on the roll cage now shows the owner's own car**: a real photo of its cage, seat and harnesses, with
  only the phone, its clamp and its cable drawn in. The makers' names and some marks on the paint are taken out. It still says that it's an illustration.

Deploy: `deploy.ps1 -Steps tracker,check`. No change to the apps is needed.

## 1.51.0

**The marketing pages, tidied.**

- **Three pictures in the car, all one size**, on the home page: the driver's dash, both tablets in the service area (in place
  of the close-up), and a new one of **the controller on the roll cage**. That one is drawn on a computer, and says so.
  The heading and words above them ("One controller, the whole crew") are gone.
- **How it works shows how the parts connect**: the diagram from the user guide, in the site's own colours. It's drawn
  differently on a phone, so that the words can be read.
- **No prices on the marketing pages.** The prices, the link to them and the words about paying are gone from the home page, How it
  works and Stage analysis. The account site still shows them, as that's where services are chosen.

Deploy: `deploy.ps1 -Steps tracker,check`. No change to the apps is needed.

## 1.50.1

- **The home page no longer has the wide picture of the rally car's cockpit**, under the heading. The other pictures stay, and
  the picture's files are kept in case it's wanted again.

Deploy: `deploy.ps1 -Steps tracker,check`. No change to the apps is needed.

## 1.50.0

**Open a place on a run in Google Maps** (the trial analysis page).

- Press anywhere on the route: the page marks it, says how far in it was, when and how fast, and gives a link, **Open in Google Maps**.
- On the whole route the first press goes closer, so that a second one can pick the exact spot. **Whole route** goes back.
- Choosing a bend or a rough stretch marks it and gives the link too.
- Google is told of that one place, and only when you press the link. Nothing else about the run leaves your device.

Deploy: `deploy.ps1 -Steps pages,check`. No change to the apps is needed.

## 1.49.0

**A trial of run analysis, for the admin.** On the account site: Admin, then **Analysis (trial)**. It works on a phone too.

- It opens a run downloaded from a controller (the zip from its Runs page), and shows:
  - **Bends:** for each one, the speed in, the slowest speed, the braking, whether it carried on after turning in, and the grip used.
  - **Rough road:** the roughest 50-metre stretches, and the hardest jolts.
  - **Two runs** of the same road, lined up by place: where the second gained or lost time, and by how much in each bend.
- **Runs stay on the device you open them on.** Nothing is sent to RallyDash or kept, so the admin still can't see any
  customer's tracking. The page only opens for an admin with two-factor sign-in. Its files hold no data and aren't secret.
- It measures only. Advice waits for real stages, as the plan says (`docs/ANALYSIS-SPEC.md`). There's no street map, as the
  account site doesn't allow pictures from elsewhere, and no engine data yet.
- **Deploying:** a new step, `pages`, sends only the account site's pages, and changes nothing else.

Deploy: `deploy.ps1 -Steps pages,check`. No change to the apps is needed.

## 1.48.1

**The website says the apps need Android 11 or newer** (it said Android 8), on *How it works*. The apps need it from RallyDash
Android 2.25.0.

Deploy: `.\deploy.ps1 -Steps tracker`.

## 1.48.0

- **Pictures of RallyDash in a rally car, on the website.** The home page has a wide one of both tablets, the driver's view
  through the wheel, and a close one of the trip meter. How it works has a new part, *In the car*, on the stage and in service.
  The captions say that the tablets are the customer's own and the mounts are an example.
- Phones load smaller copies of them, so the pages stay quick.
- **Manage controller knows the CAN bus setting** in RallyDash Android 2.23.0: it says *CAN bus* when showing a car's saved
  settings. A CAN car's readings arrive in the same form as an OBD-II car's, so tracking and the Control Centre need no change
  (the Control Centre calls such a car OBD-II). Its shared dash layouts go under `layouts/can/`.

Deploy: `deploy.ps1 -Steps tracker,check`. It doesn't matter whether this or the apps go first.

## 1.47.3

- **The website deploy closes by itself** when it's run without a window of its own. Windows' own `ssh` (7.7) never closes
  if it has nothing to read from, so the script now hands it an empty line. The change in 1.47.2 (`ssh -n`) didn't work.
- Nothing changes on the website.

Deploy: nothing needed. The next `tracker` step uses it.

## 1.47.2

- **How it works describes the set-up link as it is now:** one for each car, on My cars, which installs the app and
  registers the phone. It described the account-wide install link, which went in 1.20.0. Its old picture is off the page.
- A first try at stopping the website deploy hanging after "Files in place" when it's run without a window of its own.
  *Correction: it didn't work. 1.47.3 has the fix.*
- The analysis spec says that the home page's car 51 and car 57 pictures are from real tracking data.

Deploy: `deploy.ps1 -Steps tracker,check`.

## 1.47.1

**Two corrections to the website.**

- **How it works** said new accounts are checked and approved, usually within a day. They've been approved straight away
  since 1.21.0, so it now says the account is ready as soon as the email address is confirmed.
- **The home page's prices** left out **Pacenotes** (£4 a month, with the Trip meter). It's there now.

Deploy: `deploy.ps1 -Steps tracker,check`.

## 1.47.0

**Stage analysis: the website says it's coming, and the plan is settled** (with RallyDash Android 2.20.0). No analysis
runs yet: it waits for a real drive to set its limits from.

- **A new page, https://rally-tracker.co.uk/analysis.html**, a section on the home page and one on How it works, all
  marked *Coming soon*. It's linked from the marketing pages' header and footer. No price is given.
- **The three pictures are illustrations from a made-up stage**, and each says so. They're drawn by
  `docs/illustrations/make.py`, and are to be replaced with real screenshots.
- **The spec has your decisions** (`docs/ANALYSIS-SPEC.md`): a paid service for each car that needs Data logging, results
  kept for 1 year, seen only by the car's owner, and a 105 °C coolant limit for the Micra. The Preston data is corrected
  to car 1, recorded by the Pi.
- **What the car sends** (Android 2.20.0): each run in the log bucket also has a stage log, `stage-0001.csv.gz`, and the
  motion log has a new last column, `mounted`. Nothing in AWS has to change to take them.
- The deploy's checks cover the new page.

Deploy: `deploy.ps1 -Steps tracker,check`. It doesn't matter whether this or the apps go first.

## 1.46.0

**Manage controller is steadier, and shows the settings while the car is off** (with RallyDash Android 2.19.0).

- **The car is off, or has no signal:** the Settings, Set-up and Stage list tabs show the settings and stages as last
  saved to AWS, with the date. The controller has always saved them there soon after each change, for a replacement
  phone; now its owner can see them too. They're to look at: changing them needs the car connected. Passwords and
  server addresses are left out, and nobody but the car's owner can see them.
- **Fewer failures:** a question lost while the car's connection was dropping is asked once more after 4 seconds, not
  given up on after 10. A change is never sent twice. The page asks one question at a time, keeps the pages' scripts
  and fonts while it's open, and fetches them together.

Deploy: `deploy.ps1 -Steps site,tracker,check`. Works with older controllers; 2.19.0 is needed for most of the
steadiness.

## 1.45.1

- **Manage controller says who is connected now**, not just how many devices have ever been paired: *2 connected now,
  10 paired in all*, and when each was last used.
- **AWS and video addresses are for the admin only** (with RallyDash Android 2.18.1). When the person managing a car is
  its owner and also RallyDash's admin, with two-factor sign-in on, the service tells the controller so, and the
  addresses are shown, marked *(admin)*. Customers aren't sent them. The admin still can't open a customer's controller.

Deploy: `deploy.ps1 -Steps site,tracker,check`. Either side can go first; both are needed for the changes to show.

## 1.45.0

**Camera recordings, kept online** (with RallyDash Android 2.18.0).

- **My cars › Recordings:** each car's recordings by day, to play, download or delete. Only the car's owner sees them:
  they aren't on the public link, and the admin sees how much storage they take, not the recordings. They stay there
  if the Camera service ends, but no new ones are taken.
- **How a camera sends one:** it asks `POST /api/video/upload` with the car's own upload key, and gets a link that
  writes that one file, of that exact size and content, within the hour. The camera phone holds no AWS keys. The key
  is in the car's file (`car.json` › `video` › `upload`), only with the Camera service; the controller passes it on.
- Files are `video/<car>/<yyyymmdd>/cam1-<yyyymmdd-hhmmss>Z.mp4` in the log bucket, in UTC. One recording never
  replaces another.
- **After 90 days** they move to Glacier Instant Retrieval: cheaper to keep, and they still play at once. Nothing is
  deleted automatically. Any other storage rules on the bucket are kept.
- Storage isn't limited or charged for yet. It's counted for each car (the owner's Recordings page, and Admin ›
  customer), ready for when it is.
- `clear-test-data.ps1` also removes the recordings of the cars it removes.

Deploy: `deploy.ps1 -Steps site,check`, before RallyDash Android 2.18.0. Older apps carry on as before.

## 1.44.0

- **Signing in lands in the right place:** from the home page, an account with **Rally control** goes to the
  **Control Centre**; any other account goes to the **live map**, which shows all of the account's cars. (Rally
  control counts while it's active, cancelled but paid up, or in its payment grace period, and for free accounts,
  the same as the map's menu.) The page stays blank for the moment it takes to decide.
- Signed in on the marketing pages with Rally control, the header's main button is **Control Centre**, with *Live
  map* next to it, and the pages' "Open the live map" buttons open the Control Centre instead.
- Opening /map/ or /control.html directly still signs in and comes back to that page, as before.

Deploy: `deploy.ps1 -Steps tracker,check`.

## 1.43.0

- **Marketing pages, new wording:** the home page's opening now says RallyDash turns an Android phone into a
  complete vehicle tracking and data collection system (real-time tracking, ECU and driving data, live in-car
  video, the rally trip meter, remote monitoring for service and trackside crews, and motion data with GPS and
  engine logs for analysing driving and handling). The dashboard's caption is "live from the ECU"; "One controller"
  says an Android controller phone sits out of sight on the cage.
- No mention of the Raspberry Pi anywhere on the pages.
- **Contact us:** no car box; the page asks for the car's name or number in the message instead.

Deploy: `deploy.ps1 -Steps tracker,check`.

## 1.42.0

- **Contact us** (https://rally-tracker.co.uk/contact.html, linked in the marketing pages' header and footer): a
  form with name, email, what it's about, the car (optional) and the message; signed in, the email is filled in.
  It goes to `POST /api/contact` (no sign-in), which emails it through a new SNS topic, `rallydash-contact`, with
  "Reply to: <their address>" at the top (SNS's emails can't be replied to themselves).
- Against spam without a puzzle: a field people can't see that only bots fill in (such messages are dropped), a few
  seconds on the page before sending, three messages per address in ten minutes, lengths limited, and no messages
  that are mostly links. Subjects are kept to one plain line.
- Where messages go: the deploy's new **SupportEmail** setting (asked once; `deploy.ps1 -Settings` to change it),
  which starts as the alerts' address. When support@rally-tracker.co.uk has a mailbox, change it there and run the
  site step: AWS emails the new address to confirm, and the old one keeps getting them until it unsubscribes (the
  link at the bottom of each email).

Deploy: `deploy.ps1 -Settings -Steps site,tracker,check`, then confirm the subscription in the email AWS sends.

## 1.41.0

- **The marketing pages are the site's home.** https://rally-tracker.co.uk/ is the RallyDash marketing page (it
  was /about/), with **Sign in** and **Sign up** in the header and in the calls to action; *How it works* is
  /how-it-works.html. Signed in, the header has *Live map*, *Your account* and *Sign out* instead. Sign in goes on to
  the map; Sign up goes on to the account site's *My cars*, to add the car and choose its services. The screenshots
  stay in `about/img/`; /about/ and /about/how-it-works.html forward to the new addresses.
- **The map is at /map/.** Same page, scripts and settings (`map/index.html`, with `<base href="/">` so its css/, js/
  and links are still the site's); the Live map links (the menu, the Control Centre, the account site) go there.
  Control Centre and Manage stay at /control.html and /manage.html.
- **Old links keep working:** shared links and replays made for the root (`/?share=...`, `/?v=...`, `/?from=...`)
  go on to /map/ with the same settings, and sign-in still comes back to "/", so nothing changes in Cognito.
- The deploy adds a no-cache rule for /map/ (like the pages'), and its checks now cover /, /how-it-works.html and
  /map/.

Deploy: `deploy.ps1 -Steps site,tracker,check` (the account site's Live map links, then the tracker).

## 1.40.1

- `5-add-domains.ps1` no longer needs `$Email` in the Lightsail settings: it uses the server's existing Let's
  Encrypt account (made for the main site), and only asks for `$Email` on a server without one.

Deploy: nothing to deploy; run `.\5-add-domains.ps1` from this version's `tracker\lightsail`.

## 1.40.0

- **More domains for the Rally Tracker:** `tracker\lightsail\5-add-domains.ps1` points other domains (and their
  www. names) at the Lightsail server and sends them on to the site, keeping the path (rally-dash.co.uk/about/ goes
  to rally-tracker.co.uk/about/). For each one it makes a Route 53 A record to the static IP, then one Let's
  Encrypt certificate covers them all (as the main site's does, and renewed by the server the same way), and nginx
  answers http and https with a permanent redirect. Safe to run again; with no domains given it uses
  `$RedirectDomains` from the Lightsail settings (rally-dash.co.uk and rallydash.co.uk), `-DnsProfile` for hosted
  zones in another AWS account, `-NoWww`, and `-Force` to replace a record that points elsewhere (shown first).
  It checks every name, over http and https, at the end.

Deploy: nothing to deploy. Add `$RedirectDomains = @("rally-dash.co.uk", "rallydash.co.uk")` to
`%USERPROFILE%\.rallydash\lightsail-settings.ps1` (or give the domains), then run `.\5-add-domains.ps1` in
`tracker\lightsail`.

## 1.39.0

- **About page (marketing):** the Tracking and Rally control picture is now two cars on a night navigation rally at
  02:16, drawn from real tracking data over a darkened satellite map (`about/img/two-cars-satellite.jpg`, with the
  imagery credit in its caption; used with Stadia Maps' permission). A new section after it, "Every car on the
  route, live", shows the same moment on the dark drawn map (`about/img/two-cars-night.jpg`).
  `img/rally-control.png` is kept but no longer shown.

Deploy: `deploy.ps1 -Steps tracker`.

## 1.38.0

- **Pacenotes**, a new service per car: £4 a month, goes with the Trip meter (bought with it or once the car has
  it, and stops with it, as Camera and Data logging do with Tracking). Shown after the Trip meter on Services.
- **Manage controller › Pacenotes**: the controller's own pacenotes page from the car (record, check, edit, the
  corner scale, print), as the Settings tab is.

Deploy: `deploy.ps1 -Steps site,tracker`, then RallyDash Android 2.14.0 (`publish-apks.ps1`).

## 1.37.0

- **Control Centre: the Dash size choice works with live video.** It had no effect on a car with the Camera service
  (1.36.0 sized the dash to fit the picture under it). Now the left column takes the size's share of the width and
  the dash its share of the height; the picture fills the rest: **Dash small** gives the most room to the video,
  **Dash large** the biggest dash. Cars without live video are as before.

## 1.36.0

- **Control Centre, a car's full view: its live video under the dashboard.** With live video the dashboard shrinks
  so it and the 16:9 picture share the column's height; the map and readings stay beside them.
  - Only for a car with the Camera service (the tracker's viewing pass, as on the map: its owner, or its public link).
    Without it, the view is as before.
  - **Camera 1 / Camera 2** buttons to switch; "Camera 2 is not sending - waiting for it..." while one is off. It
    reconnects by itself, asks for a new pass before the old one runs out (6 hours), and stops when the view closes.

Deploy: `deploy.ps1 -Steps tracker`.

## 1.35.0

**Two cameras per car** (with RallyDash Android 2.10.0), both included in the Camera service.

- Each car's file has a second address (`video` › `url2`, `srt2`, `path2`): stream `car/<car>/2`, with the car's
  same password. The video relay's check allows exactly `car/<car>` and `car/<car>/2` (no third, no other paths).
- The viewing pass covers both: the Rally Tracker's live video panel shows **Camera 1 / Camera 2** buttons to
  switch (and for car "1", the original **Pi camera** too). A camera that isn't streaming shows "Camera offline -
  waiting for it...".
- Nothing to change on the video server: `4-add-video.ps1` from 1.34.0 already passes both paths.

Deploy: `deploy.ps1 -Steps site,tracker,check`, then RallyDash Android 2.10.0 (`publish-apks.ps1`).

## 1.34.0

**Live video, one private stream per car** (with RallyDash Android 2.9.0).

- Each car with the Camera service has its own stream on the video relay, `car/<car>`, with its own password, made
  from a secret only RallyDash holds (`accounts/video.py`). Its address goes in the car's file
  (`cars/<car>/car.json` › `video`: RTSP and SRT), which only that car can read; the controller passes it to the
  camera phone. Nothing to type.
- **Who may send:** the relay (MediaMTX) asks the account function about every connection
  (`POST /api/video/auth?key=…`, its own key). A car may publish only its own stream, with its password, while it has
  the Camera service (paid up or in its grace days).
- **Who may watch:** the Rally Tracker's live video button asks the tracker's data service for a viewing pass for the
  car being viewed (`GET /api/track/video?c=<car>`, and `/api/public/<link>/video`): only its owner, or holders of
  its public link, get one; it lasts 6 hours. The relay lets in only a browser with a pass for that car.
- The original single stream `cam` (car "1", the Pi) still works, with user `pistream` and `$VideoPassword` (now
  optional: empty leaves it off).
- `tracker/lightsail/4-add-video.ps1`: the relay asks RallyDash (no fixed users), accepts any car's path, takes SRT
  on UDP 8890 (opened) as well as RTSP on TCP 8554, and nginx passes `/car/<car>/` and `/cam/` to it.
- The deploy makes the video secrets once (`RallySettings` › `video`), adds the routes, lets the tracker's data
  service read them, and writes every car's file again (so cars that have the Camera service get their address).

Deploy: `deploy.ps1 -Steps site,tracker,check`, then `tracker\lightsail\4-add-video.ps1`, then RallyDash Android
2.9.0 (`publish-apks.ps1`) on the controller and the camera phone.

## 1.33.0

- **The live map opens on the car that's out.** It remembers the last car viewed in that browser; if that car has
  been quiet for an hour while another of yours has been heard in the last 10 minutes, it shows that one instead
  (it was staying on an old test car, showing "Only test data from this car right now", while a real car was
  sending). A car asked for in the address (`?v=<car>`) is always kept.

Deploy: `deploy.ps1 -Steps tracker,check`.

## 1.32.0

- **A simpler Menu on the Rally Tracker** (map, Control Centre, Manage controller): just *Live map*, *Control
  Centre*, *Manage controller*, then **Your RallyDash account** (cars, services, billing, sign-in: the account site)
  and *Sign out*. The cars, services, basket and account sections are gone from it; they're on the account site.

Deploy: `deploy.ps1 -Steps tracker,check`.

## 1.31.0

- Manage controller › Admin › **Fetch the car's apps now** follows the check to its answer (up to a minute): what
  RallyDash had, the versions now on the controller, whether the controller's own update is waiting, or why it
  couldn't check. Before, it showed the controller's "Checking for new versions" for good.

Deploy: `deploy.ps1 -Steps tracker,check`.

## 1.30.0

- Manage controller › Status has **Car's location**: whether the car's location is being sent, and *Send the location*
  / *Stop sending the location* (RallyDash Controller 2.8.1, where it starts off).

Deploy: `deploy.ps1 -Steps tracker,check` (or `site,tracker,check` if 1.29.0 isn't deployed yet).

## 1.29.0

**Manage a car's controller from anywhere** (with RallyDash Controller 2.8.0), within seconds. My cars › **Manage
controller** (and the Menu) opens `manage.html` on the Rally Tracker:

- **Status**: the controller's own data (version, address, lights, services, paired devices, and the tablets' setup
  code while it isn't set up), refreshed every 5 seconds; "Connected since" / "Not connected · last seen".
- **Settings**, **Set-up** and **Apps**: the controller's own pages, from the car, in a sandboxed frame (it can't
  reach the page or the sign-in; its requests are passed up and relayed). Changes take effect straight away. The
  live dashboard and trip meter screens stay on the tablets.
- **Stage list**: the trip meter's stages (name, length in its units, bogey mm:ss), edited and saved to the car.
- **Admin**: paired tablets (remove), a new admin PIN, fetch the car's apps now, end the current run.

How: the account API (`accounts/manage.py`: `POST /api/manage/request`, `POST /api/manage/status`) publishes the
owner's request on AWS IoT to `RALLY/CMD/<thing>` (only that car may listen), and collects the answer the car sends on
`RALLY/REPLY/<thing>`, which the IoT rule `rallydash_manage_replies` writes to the `RallyManage` table (kept 5
minutes). The rule `rallydash_presence` keeps `RallyPresence` from AWS IoT's connect/disconnect events. Only the
car's owner can ask, only for a registered car, GET or POST, any path on the controller.

Set-up changes (all made by `deploy.ps1 -Steps site`):
- the cars' IoT policy `rallydash-vehicle` gets a new version: subscribe/receive `RALLY/CMD/<own thing>`, publish
  `RALLY/REPLY/<own thing>` (connecting is unchanged);
- tables `RallyManage` (with expiry) and `RallyPresence`; role `rallydash-manage-rules`; the two IoT rules;
- the accounts function: may publish to `RALLY/CMD/*` and use the two tables; `IOT_ENDPOINT`; timeout 20 s.

Not yet (stage 2): preparing settings or the stage list while the controller is off.

Deploy: `deploy.ps1 -Steps site,tracker,check`, then put up RallyDash Android 2.8.0 (`publish-apks.ps1`) and update
each controller to it.

## 1.28.0

- **The Services page ends with the services.** The "The apps" and "Billing" boxes at the bottom are gone:
  - **Billing** (the monthly total, the card, every payment) is now on the **Account** page.
  - The controller comes from each car's set-up link (My cars › *Set up the controller*), the other apps from the
    controller, so there's no separate apps box. Old `#downloads` links go to My cars; the Menu's *Download the apps*
    entry is gone.
- Signing in keeps `#cars?add`, so *Add First Car* opens the add-car form even if the account site asked you to sign in.

Deploy: `deploy.ps1 -Steps site,tracker,check`.

## 1.27.0

- **Services page: each service is a card with its own button.** Every car has a row of cards (name, price, what it
  does, its state, and *Add to basket* / *Cancel* / *Keep it* at the bottom), instead of the description cards at the
  top and a separate list of buttons below. Rally control is a card under "Your account". Tracking comes before the
  Camera and Data logging.
- **Camera and Data logging are greyed out** ("Add Tracking to the basket first") until Tracking is in the basket or
  bought; taking Tracking out of the basket greys them again and takes them out. (Replaces 1.24.0's *Add with
  Tracking*.)
- Before there's a car, the cards show what each service is, each with *Add a car first* (to My cars, the add-car
  form open).

Deploy: `deploy.ps1 -Steps site,check` (or `site,tracker,check` if 1.25.0 or 1.26.0 isn't deployed yet).

## 1.26.0

- The tracker's **Add First Car** goes to **My cars** with the add-car form already open (`#cars?add`); *Add it and
  choose services* then takes you to the Services page, at that car's services.

Deploy: `deploy.ps1 -Steps site,tracker,check`.

## 1.25.0

- The tracker's screen for an account with nothing on the map now reads **"No services yet selected"**, "Add a car to
  your RallyDash account and purchase associated services.", with an **Add First Car** button (to My cars on the
  account site) and no *Check again* button.

Deploy: `deploy.ps1 -Steps site,tracker,check`.

## 1.24.0

- **Camera and Data logging go with Tracking**, since both rely on the car's GPS and the tracking display.
  - Services page: on a car without Tracking their button reads **Add with Tracking** (it puts both in the basket);
    the service cards say "Goes with Tracking". Taking Tracking out of the basket takes them out.
  - Checkout refuses them without Tracking on that car (renewing, or in the same order).
  - Cancelling Tracking cancels them too: the confirmation says so, and they run to the end of the month paid for.
    They can't be kept while Tracking is ending ("keep Tracking first").
  - Any bought before on a car without Tracking stop at their next renewal instead of renewing.
- **The map needs Tracking** (no longer "Tracking or Data logging"): the tracker's "Nothing to show" screen and the
  Menu say *Add Tracking*.
- The marketing page's prices show Camera and Data logging "with Tracking".

Deploy: `deploy.ps1 -Steps site,tracker,check`.

## 1.23.0

- **The registration code goes across by itself.** On a car's set-up page, *Download RallyDash Controller* also
  copies the car's registration code; RallyDash Controller 2.7.8 fills it in when it's first opened, so it's: Download,
  Install, Open, Register. The *Register this phone* button and the typed code still work. (The copying is done by
  `setup.js` from the site: its security policy allows no inline scripts.)
- **Clearer words.** The set-up panel on My cars and the phone's set-up page say exactly what to tap on the phone,
  instead of "installs the app and registers it" and "no signing in needed", which read as if nothing more were
  needed on the controller.

Deploy: `deploy.ps1 -Steps site,check`. Then RallyDash Android 2.7.8 (`publish-apks.ps1`).

## 1.22.0

- **The public link needs Tracking.** My cars shows the *Public link* card only once one of the account's cars has
  Tracking (paid up or in its grace days, or a free account); the API refuses to make one otherwise. A link made
  before stays listed, with a note, so it can be switched off.
- **The map needs Tracking or Data logging.** The Rally Tracker (map, replays, Control Centre) lists only the cars
  with one of them; a public link only the cars with Tracking. A customer with just the dashboard, trip meter or
  camera gets "Nothing to show on the map" (why, and *Add Tracking or Data logging*) instead of an empty map, and the
  Menu's *Live map* points to Services. Car "1" is always shown, as before.
- The tracker no longer says "waiting to be approved" (gone in 1.21.0); only a suspended account is stopped.

Deploy: `deploy.ps1 -Steps site,tracker,check` (the tracker's data service is in the site step; its pages in tracker).

## 1.21.0

- **No waiting for approval.** A new account is approved as soon as it has confirmed its email: sign up › add the car
  › choose services › check out › set up the controller, in one go. You still get an email for each sign-up ("a new
  account": who it was), and **Suspend** on the Admin page still stops an account (Approve lets it back in).
- Accounts left waiting from before are approved the next time they sign in (recorded as "automatic").
- The welcome page says you can start straight away.

Deploy: `deploy.ps1 -Steps site,check`.

## 1.20.0

A simpler sign-up: one code per car, nothing to type, and a clear way to check out.

- **Pay first, then set up the controller.** Add a car › choose its services › **Checkout** › pay › **Set up the
  controller**. Until something on the car is paid for (or the account is free), the car shows only *Choose
  services*, and there's no controller to download.
- **A Checkout button**: at the top of the Services page and in a bar under the cars ("2 services in the basket ·
  £8.00 a month  Checkout ›"), whenever the basket has something in it.
- **After paying**: "Next: set up the controller", with a button for each paid car whose controller isn't set up.
- **Each car's set-up link** replaces the bare registration code: a QR code (scan it with the controller phone),
  *Copy link*, *Email the link* (for an order placed on a PC), and the code. The page it opens on the phone
  (`/api/setup/<code>`, no sign-in) downloads RallyDash Controller and has **Register this phone as <car>**, which
  opens the app with the code (RallyDash Android 2.7.5). Replacement controllers use the same panel.
- **Only the controller is a website download.** RallyDash Dash, Trip and Camera come from the car's controller
  (its Apps page), as their updates already did. The account-wide install link (1.14.0) is gone; old links say so.
- The registration function has a `check` action (is this code still good, for which car), used by the set-up page.
- `setup-accounts.ps1` adds the public routes `GET /api/setup/{code}` and `GET /api/setup/{code}/app`.

Deploy: `deploy.ps1 -Steps site,check`. Then put up RallyDash Android 2.7.5 (`publish-apks.ps1`), so the register
button opens the app.

## 1.19.0

- **Apps can be put up from a script**: RallyDash Android's `publish-apks.ps1` (2.7.3) builds the apps and puts them
  up with the operator's own AWS sign-in. The accounts function takes `{"rallydash": "apk_key"}` (where the file goes)
  and `{"rallydash": "apk_done"}` (make it current: the install link, the downloads and the cars' list of apps follow,
  as from the Admin page). Only a direct invoke reaches these, never a request to the site. Admin › Apps shows
  "publish-apks (user@PC)" as who put it up.

Deploy: `deploy.ps1 -Steps site,check`.

## 1.18.1

- **One stage time per car per stage.** A car can send two finishes for the same stage (the trip meter stopped
  itself at the stage length, then Finish was pressed; or Finish pressed twice). The stage times, the stage-finish
  banner and "fastest so far" now use only the car's newest finish for each stage; the events list still shows both.

Deploy: `deploy.ps1 -Steps tracker,check`.

## 1.18.0

- **The Control Centre has a new layout**, as on the marketing page: every car on **one map**, and a column beside it.
  - **The map** (Google road, terrain or satellite): each car is a dot in its colour with its number, plus its line
    for the last 10 minutes. It keeps every car in view until someone pans or zooms it; it leaves the view alone for
    5 minutes after that, and *All cars* brings them back. A car with an SOS or red alert gets a red ring.
  - **Beside the map**, from the top:
    - the newest **stage finish** (last 10 minutes), with its time, "Finish pressed" or "at the stage length", and
      "fastest so far" when it beats every other car on that stage;
    - a **card per car**: number and name, what it's doing (on SS4, finished SS4, parked, run ended, retired), rpm
      and speed, then coolant, air-fuel and the stage clock;
    - the provisional stage times and the events list, as before.
  - **Clicking a card or a dot** (or a car's name in the header) opens that car's **full dashboard**, with its own
    map, g-meter and readings, as the Control Centre showed every car before. Esc or Close goes back.
  - Alerts work as before: a car's alerts show in its full dashboard when it's open, otherwise in the band across the
    top. Nothing is hidden.
- **Car numbers.** My cars has *Car number* (1 to 4 letters or digits, like 12 or 7A; empty removes it). The Control
  Centre shows "Car 12 · Micra K11", puts the number on the car's dot and orders the cards by it. The tracker's
  data now includes the number. (`POST /api/cars/rename` with `number` and no `name`.)

Deploy: `deploy.ps1 -Steps site,tracker,check`.

## 1.17.1

- The Rally control picture on the marketing page shows a **stage finish** (car 12, SS4 in 9:38.4) instead of an
  emergency alert.

Deploy: `deploy.ps1 -Steps tracker,check`.

## 1.17.0

- The marketing page's tracking section shows **Rally control at an example event**, the Kielder Forest Stages: six
  cars on the stage map, an impact alert, each car's live readings and the events list (`about/img/rally-control.png`;
  the map is an illustration).

Deploy: `deploy.ps1 -Steps tracker,check`.

## 1.16.0

- **Marketing pages on the website**: `https://rally-tracker.co.uk/about/` (features and benefits, pricing) and
  `/about/how-it-works.html`, in `tracker/app/about/` with their screenshots. Plain pages, no sign-in, deployed with
  the tracker step. Made from the RallyDash marketing design, with its edits.
- The account site's welcome page links to them.

Deploy: `deploy.ps1 -Steps site,tracker,check`.

## 1.15.0

- **Sharing a car with another account is taken out.** *Share with…* and *Shared with me* are gone from My cars, the
  routes `POST /api/cars/share` and `/api/cars/unshare` are removed by the site step, and the Rally Tracker (map and
  Control Centre) shows an account only its own cars. Shares already made no longer count (the RallyShares table is
  left as it is, unused; clear-test-data still empties it). **Public links stay**, for showing your cars to anyone.
- The Control Centre therefore shows the account's own cars only.
- Wording: My cars and the tracker's Menu no longer mention sharing or team-mates; the Tracking service's description
  says "for you, and anyone you give its public link to".

Deploy: `deploy.ps1 -Steps site,tracker,check`.

## 1.14.1

- **The tracker deploys from a new PC with nothing from the old one.**
  - No SSH key file (`$KeyFile`)? The Lightsail scripts use Lightsail's own short-lived SSH access to the server
    (the key and certificate its browser SSH uses, fetched each run, valid for minutes). Nothing to keep or copy.
  - Lightsail settings made from the example (a new PC): `deploy.ps1` fills in the account and the address
    (rally-tracker.co.uk) itself, and no longer skips the tracker step.
  - The server: if none has the settings' name but there is exactly one in the region, that one (and its static
    address) is used, and the deploy says which.
  - `$Email` is needed only to turn on https (3-enable-https.ps1), not to deploy.

## 1.14.0

- **The controller's install link** (Services › Apps to download): one address per account that downloads the current
  RallyDash Controller app without signing in, for the phone that is to be the controller. Shown with a QR code,
  *Copy*, *Email the link* and *New link* (which stops the old one). The route `GET /api/install/{token}` needs no
  sign-in; the token is checked by the function. An unknown or old link, or a suspended account, gets a page saying so.
- **The apps come from the controller.** Uploading an app on the Admin page also writes `apks/index.json` in the APK
  bucket (also written when the Admin page opens, and with the daily renewals). Each car's file says where its apps
  are (`apk_bucket`). Cars may now read `apks/*` in the APK bucket. Needs RallyDash Android 2.7.0.
- **The controller's address on My cars**: under each registered car, the addresses the dash and trip tablets open,
  the controller's key and version, and when it last said so. Cars may now write their own
  `cars/<car>/controller.json` in the log bucket (and only that file there).
- Admin › Apps: upload RallyDash Controller there too, for the install link.

Deploy: `deploy.ps1 -Steps library,site,check` (library: what the cars may read and write).

## 1.13.0

- **All cars** on the Rally Tracker map, beside the car picker, only when there are two or more cars: zooms out to
  show every car with a position (not closer than street level), and stops following one car so the view stays.
  Picking a car, or *Follow vehicle*, goes back to one car. Hidden during a replay.
- **A public link shows the tracking only**: no Menu and no sign-in button.
- On a phone, the car picker sits under the toolbar, clear of the status line.

Deploy: `deploy.ps1 -Steps tracker,check`.

## 1.12.0

- **A Menu on the Rally Tracker.** Signing in still opens the live map, but now an amber **Menu** button (first on
  the map's toolbar, and first in the Control Centre's header) opens everything else the customer has:
  - **Tracking**: Live map, and the Control Centre (marked *Add* when the account hasn't got Rally control, going
    to Services).
  - **Your cars**: each car with its services, *Choose* when it has none, *Payment due* in its grace days; *My cars
    and sharing*; *Add a car*.
  - **Services and apps**: Services (with the monthly total, or *Free*), *Download the apps*, the basket.
  - **Account**: Account and two-factor sign-in, Sign out.
  - The first time, a hint points at the Menu. It replaces the person icon at the bottom of the toolbar.
  - On a narrow phone the toolbar's buttons now share the width instead of running off the edge.
- **The account site goes straight to the page asked for.** A link from the tracker (or a bookmark) to *#cars*,
  *#services*, *#downloads*, *#basket* or *#account* signs in and opens that page, rather than stopping at the welcome
  page. *#downloads* is the Services page, at the apps.
- The account site's menu has **Live map** (was *Tracker*) and **Control Centre**.
- ACCOUNTS.md: the clear-test-data commands include `-ExecutionPolicy Bypass`.

Deploy: `deploy.ps1 -Steps site,tracker,check`.

## 1.11.1

- `clear-test-data.ps1` no longer reads every tracking point (it seemed to hang with car "1"'s long history):
  it asks for the points of the cars being removed, car by car, and shows what it's looking at as it goes.
  `-FindOrphans` also looks through all points for cars with no record (slow on a big table; off by default).

## 1.11.0

- **`clear-test-data.ps1`**: clears the test data while RallyDash is being developed. Every car except car "1" (kept
  for a demo, with its history; `-Keep` for more) goes, with its controller identity, tracking points, logs,
  backups and car file; all codes, shares, subscriptions and payments go; accounts stay (cards and test switches
  cleared) unless `-Accounts`. A dry run by default; `-Apply` asks you to type CLEAR and saves the records first.
  Only IoT things named `veh-...` are touched.
- **A car's first registration code needs a service.** My cars shows *Choose services* for a car with none (free
  accounts always get the code); a replacement controller for a registered car is always available. Codes can no
  longer be made from just a name: the car is added first (as the site already does).

## 1.10.0

- **Rally control, a chargeable service for the account** (not a car; £15 a month to start, editable on the Admin
  page): the Control Centre on the Rally Tracker. The Services page has a *Your account* section for it, above the
  cars; basket, checkout, renewals, cancel and grace work as for the cars' services. Free accounts include it.
- The tracker's data service gives the Control Centre's data (`full` / `dash`: every car's full data and
  dashboards) only to accounts with Rally control (paid, in its grace days, or free); public links never. The
  ordinary map and public links are unchanged.
- Rally Tracker `js/control.js` v11: without Rally control, the Control Centre says so, with *Add Rally control*
  (to the account site's Services page), instead of an error.
- Kept as `acct:<account>` in RallySubscriptions; not in any car's file, so the controllers are unaffected.

## 1.9.1

- **Fix: a blank account site after deploying from some Windows PCs.** The AWS CLI on Windows takes file types
  from the registry, which often calls `.js` "text/plain"; the site forbids browsers to run a script labelled so,
  so nothing showed but the title. The site step now sets each file's type itself (HTML, JavaScript, CSS,
  pictures), whatever the PC says.
- The `check` step also checks the account site's script is sent as JavaScript.
- The site step's closing notes: the "temporary password" line only when it has just made the admin account, and
  the "emails from verificationemail.com" line only while that's still so.

## 1.9.0

- **Free accounts.** Admin page › a customer's details › *Make free for all services*: every car on the account
  (and any it adds) gets all five services and all the apps, nothing is charged, checkout isn't needed and renewals
  skip it. *End free access* returns it to what it pays for (anything else goes off once each car has stopped).
  Their Services page says so; the customers list says *free (all services)*. Works with Android 2.5.0 as it is.
- Admin page: a customer's *Billing* line showed "[object Object]"; it now says what they have. The customers
  list's billing words update after a change in the details. Prices stay on one line beside long descriptions.

## 1.8.0

- **Services, per car and monthly**: Dashboard, Trip meter, Camera, Tracking, Data logging, with prices you set on
  the Admin page. A new account sees *Getting started*; **Add a car** now makes the car straight away (before its
  controller registers) and takes you to its services.
- **Basket and checkout** with a **simulated card payment** (test cards for paid, declined, insufficient funds and
  failing renewals; no card number is kept). **Daily renewals** (an EventBridge schedule), **7 days' grace** after
  a failed payment, **cancel** (runs to the end of the month paid for) and *Keep it*. **Billing history**.
- **App downloads**: the controller for every customer, the dash, trip and camera apps with their service, as
  10-minute links; the admin uploads each APK (with its version) on the Admin page, into a new private bucket.
- **What each car has paid for** is written with its name to `cars/<car>/car.json`, which the controller (Android
  2.5.0) checks: it refuses the dash, trip and camera apps and pauses tracking and log upload when theirs is off,
  never switching anything off while the car is moving.
- Admin page: *Services and prices*, *Apps to download*, *Run renewals now*, and each customer's services,
  payments and card (with *Make renewals fail (testing)*). The customers list's billing column is real now.
- Registration: a car added on the site registers its first controller with a code (as a new controller for that
  car), and registering keeps the services in its file. `setup-registration.ps1` no longer overwrites car files.
- New: tables RallySubscriptions, RallyPayments, RallySettings; bucket `rallydash-apks-<account>`; the daily rule
  `rallydash-renewals`; `accounts/billing.py`.

## 1.7.4

- **The map no longer opens on a fixed private location.** It started zoomed in on one set place for everyone;
  now it shows the whole UK until the chosen car has a position, then zooms in on the car. (Rally Tracker
  `index.html`, `js/map.js` v33.)
- **No documents on the web server.** The tracker deploy left `README.md` readable at /README.md (how the system
  is built, and example positions); `.md` files are no longer deployed, and the next deploy removes the one there.
  The README's example positions are now made up.

## 1.7.3

- **Rally Tracker: a car that has never sent a position says so** ("No position from Mini R56 yet. It shows here
  once the car's controller is on, registered and has a GPS fix.") instead of "Cannot read location data (HTTP
  404)", and isn't counted as a lost connection. (Rally Tracker `js/map.js` v32.)

## 1.7.2

- **Tracker updates show straight away.** The server told browsers to re-check `/index.html` but not the site's own
  address (`/`) or `control.html`, so a browser could keep showing the old tracker after a deploy. The `tracker`
  step now adds "always check" for `/` and every page to the server's settings, once (nginx checks the change
  first; if it refuses, the old settings are put back). New servers get it from the start.

## 1.7.1

- **Rally Tracker: no more "Cannot read location data (HTTP 404)" for an account with no cars.** Before the map or
  Control Centre starts, the tracker checks the account: with no cars of its own or shared with it, it shows
  *No cars yet* with *My cars* (to register one), *Check again* and *Sign out*; an account waiting for approval,
  or suspended, gets a page saying so. Nothing else on the page runs, so no errors. (Rally Tracker `js/auth.js` v3.)

## 1.7.0

- **A RallyDash-branded sign-in page** (auth.rally-tracker.co.uk, for the account site and the Rally Tracker): dark
  with amber buttons and links like the account site, the RallyDash logo on the form, and the RallyDash icon on the
  browser tab. `brand-sign-in.ps1`, run by `deploy.ps1` as the new `brand` step. The pictures are
  `accounts\brand\logo.svg` and `icon.svg`: replace them to rebrand.

## 1.6.0

- **Cars can't be moved between accounts** (a car's tracking follows its owner, so it would hand over its history):
  *Give to…* is gone from the Admin page and the API. `claim-unowned-car.ps1` gives an owner only to a car that
  has none (car "1" and others made before accounts).
- **Signed out, the account site shows no menu** (it showed Tracker, My cars and Account before sign-in), and once
  signed in the menu appears only when it knows whether you're a customer or the admin.
- **No "AWS" in what people see**: the controller's switched-off message, the storage line, sign-in and
  registration messages, and the Control Centre's *AWS* light (now *Online*; Rally Tracker `js/control.js` v10).
- `package.sh` (for whoever builds the zips): refuses to package a version number that was already packaged with
  different content, so every change gets a new number.

## 1.5.1

- **The company admin account is just for running RallyDash**: the account site shows it only Admin and Account
  (no Tracker or My cars) and opens on Admin; the Rally Tracker sends it to the Admin page. Your own cars belong in
  an ordinary customer account. (Rally Tracker `js/auth.js` v2.)
- (Sent as a second "1.5.0" zip by mistake.)

## 1.5.0

- **Admin page: Customers.** Every account with its cars, codes waiting and billing status (a placeholder), and
  **Details**: sign-in state, two-factor, public link, and S3 storage per car (logs and backups, sizes only).
  Actions: **Reset password** (switches email codes off first when needed; re-sends the invitation to someone who
  never set a password), **Reset two-factor**, **Sign out everywhere**, and per car **Replace controller** (a code
  for a new or reset phone) and **Switch off / on**.
- **Admins no longer see customers' tracking.** The tracker's data service gives an admin only their own cars and
  cars shared with them, like any account. Rally control at an event: entrants share their cars with it.
- The account API may now list the log bucket (sizes only) and reset passwords and two-factor.
- Note: earlier 1.3.0 and 1.4.0 zips were also re-sent with fixes under the same number; the last of each is the
  one these notes describe.

## 1.4.0

- **One folder for everything web-side.** The Rally Tracker web app (3.37) is now `tracker\app` and its Lightsail
  scripts `tracker\lightsail`, inside this project. `deploy.ps1` deploys them with the rest; it no longer asks where
  they are.
- **Your settings live outside the version folders**, in `%USERPROFILE%\.rallydash\`: `deploy-settings.json`
  (emails) and `lightsail-settings.ps1` (the Lightsail server). The first run copies your old `config.ps1` there.
  The Lightsail scripts load it through `common.ps1`; `config.example.ps1` is now `settings.example.ps1`.
- The tracker's sign-in client ID is written into `tracker\app` on every deploy, so `REPLACED-BY-SETUP` can't
  reach the server.
- `setup-registration.ps1`: reading the car names no longer fails on Windows PowerShell 5.1 (it failed the site step).

## 1.3.0

- **Controllers follow the car's name in My cars** (with RallyDash Android 2.4.1). Registering and renaming write
  the name to `cars/<car>/car.json` in the log bucket; each car's keys can read only its own (read only).
  `setup-registration.ps1` also writes the names of the cars already there.
- **`deploy.ps1`: one script deploys everything**, in order, with your settings remembered between versions
  (`%USERPROFILE%\.rallydash\`), the Rally Tracker web app included, a check that the sites answer, and a log.
- Includes 1.2.0 (email codes, 6-character passwords) if that isn't live yet.

## 1.2.0

- **Two-factor codes by email**, as well as (or instead of) an authenticator app: Account › *Email me a code when I
  sign in*. With both on, the sign-in page asks which to use. Either counts for the admin page. No SMS anywhere.
- **Emails from no-reply@rally-tracker.co.uk** through Amazon SES (sign-up codes, password resets, sign-in codes),
  instead of Cognito's own sender and its 50-a-day limit.
- **Passwords: at least 6 characters** (still upper and lower case and a number).
- `update-sign-in.ps1`: makes these changes to the live user pool, keeping every other setting (it saves a backup
  first and shows the settings after); verifies the domain with SES (DNS in Route 53, plus a DMARC record if there's
  none); offers to send AWS the request to take SES out of its test mode.
- The Control Centre (rally-tracker.co.uk/control.html) works for every account: its own cars and cars shared with
  it (checked; no change needed).

## 1.1.0

**The Rally Tracker behind sign-in: everyone sees only the cars they may.**

- **One sign-in for both sites**: a shared sign-in page at **auth.rally-tracker.co.uk** (Cognito managed login),
  used by the account site and the Rally Tracker. Sign in on one and the other knows you. Signing up, confirming
  your email, forgotten passwords and two-factor codes all happen there now; the account site keeps My cars,
  Account (two-factor set-up, password) and Admin.
- **The tracker's data service** (`track/track.py`, function `rallydash-track`): positions, history, sessions and
  the car list, with the same replies as the old `get_location`, `get_history`, `get_sessions` and `get_vehicles`
  functions, but each request checks which cars you may see: your own, cars shared with you, every car for an admin.
  Any other car answers 404, as if it didn't exist. Car entries never show their owner.
- **Sharing with team-mates**: My cars › *Share with…* (their account's email). They see the car in the tracker but
  can't change it; you can stop sharing, and they can remove it from their list. Giving a car to another owner ends
  its shares.
- **A public link per account**: My cars › *Make a public link*. It shows that account's cars (live and replays)
  without signing in; crew text messages are left out. Making a new link kills the old one; *Switch it off* ends it;
  suspending an account ends its link. Only a hash of the link is stored.
- The API allows the Rally Tracker's address (and no other site) to call it from the browser, and its rate limit is
  raised for live tracking (100 a second).
- `setup-accounts.ps1`: the sign-in page (its certificate and DNS), both sign-in clients, the data service, the
  `RallyShares` table, the new routes; `-TrackerFolder` writes the tracker's sign-in client ID into its settings.
- Works with **Rally Tracker 3.37**.

## 1.0.1

- `setup-accounts.ps1`: Cognito refused to make the user pool ("SMS configuration … required when MFA is
  required/optional"). The pool is now made with two-factor off, then authenticator-app two-factor is switched on
  as optional straight after, which Cognito allows without SMS. Run the script again: it carries on.
- `add-account-dns.ps1`: points account.rally-tracker.co.uk at CloudFront when the domain's Route 53 zone is in
  another account.

## 1.0.0

The AWS side of RallyDash as its own project (it was the `aws` folder of the RallyDash project, up to RallyDash 2.4.0).

- **Account site** at account.rally-tracker.co.uk: Cognito sign-up with email confirmation, approval by the admin,
  optional two-factor sign-in, *My cars*, registration codes (new cars and replacement controllers), an admin page
  (approve and suspend accounts, owners for cars, switch cars off and on, cancel codes). Serverless: S3 and
  CloudFront for the pages, an HTTP API with Cognito sign-in checked by AWS, Lambda with narrow roles; no AWS keys
  stored anywhere.
- **Registration**: codes stored as hashes, single use, 7 days; controllers make their own keys and send a
  certificate request; replacement controllers switch off the old phone's certificate; owners recorded on codes and
  cars.
- `setup-accounts.ps1`, `setup-registration.ps1`, `make-code.ps1`, and the existing `new-vehicle.ps1`,
  `setup-log-upload.ps1`, `setup-layout-library.ps1`. Run from this folder: `.\setup-accounts.ps1`.
- Works with RallyDash Controller 2.4.0 and later (its default registration address is this site's).
