# The RallyDash account site: account.rally-tracker.co.uk

Customers sign up (and can buy straight away: you can suspend an account), and set up their cars' controllers with a link. They can make a public link
to show their cars to anyone. You have an admin page. One sign-in (auth.rally-tracker.co.uk) serves this site and the
Rally Tracker, which shows each person only the cars they may see. It's all serverless in AWS: no server to patch, and
no AWS keys stored anywhere.

```
 Browser ── https://account.rally-tracker.co.uk ──▶ CloudFront ──┬─▶ S3 (private): the pages
    │                                                            └─▶ /api/* ─▶ HTTP API ─┬─ Cognito sign-in checked ─▶ rallydash-accounts
    │                                                                                    └─ POST /api/car/register  ─▶ rallydash-registration
    └── sign-up, sign-in, two-factor, passwords ──▶ Amazon Cognito (direct: passwords never reach our code)

 Controller ── POST https://account.rally-tracker.co.uk/api/car/register (code + certificate request) ──▶ rallydash-registration
```

## Setting it up

In PowerShell, in the rallydash-cloud folder, signed in to the rally tracker account (`aws login --profile rallytracker`):

```powershell
powershell -ExecutionPolicy Bypass -File .\setup-accounts.ps1 -AdminEmail you@example.com
```

1. It checks the profile is the rally tracker account (781962120734), and stops if not.
2. It runs `setup-registration.ps1` (the registration function, now with owners), then makes the tables, Cognito,
   the API, the private bucket, CloudFront and the certificate.
3. **The certificate and the address need DNS.** If rally-tracker.co.uk's DNS is in Route 53 in this account, the
   script adds the records itself. Otherwise it prints each record, in yellow, and waits while you add it where
   the domain's DNS is managed:
   - first a CNAME that proves the domain is yours (the certificate). The script waits up to 30 minutes for it;
   - then `account` pointing at CloudFront (`dxxxx.cloudfront.net`, as a CNAME).
   If it times out, run it again: it carries on from where it got to.
4. **Two emails come**: from AWS, to confirm the "new account" alerts (click the link), and from
   Cognito, with your temporary password.
5. Sign in at https://account.rally-tracker.co.uk, choose your password, then **Account › Two-factor sign-in**
   (needed for the admin page).

Run the script again, without `-AdminEmail`, after updating RallyDash: it updates the functions and the pages.

## What customers see

- **Sign in and sign up** on the RallyDash sign-in page, auth.rally-tracker.co.uk: email and a password (6+
  characters, upper and lower case, a number); Cognito emails a 6-digit code to confirm the address. Then the account
  is **approved straight away** (1.21.0): they can add a car and buy its services at once, and you get an email saying
  who signed up. Accounts left waiting from before are approved when they next sign in. The same sign-in works for
  the Rally Tracker.
- **Public link**: on My cars, *Make a public link*, once one of the account's cars has **Tracking** (1.22.0;
  until then the card isn't shown). Anyone with it sees the cars with Tracking on the Rally Tracker, live and
  replays, without signing in; crew text messages are never shown. If Tracking lapses, the card stays (saying the
  link shows nothing) so it can be switched off.
- **The map** (Rally Tracker, and the Control Centre) shows only the cars with **Tracking** paid up (or in its grace
  days); free accounts, and the original car "1", always. Without it, the tracker says "No services yet selected"
  with an *Add First Car* button (to My cars, the add-car form open; then on to the car's services), and the Menu's *Live map* says it comes with Tracking.
- **Camera and Data logging go with Tracking** (1.24.0): they use the car's GPS and the tracking display. They're
  bought with Tracking (their *Add to basket* is greyed out until Tracking is in the basket) or once the car has it renewing; taking Tracking
  out of the basket takes them out; cancelling Tracking cancels them too (they run to the end of their month), and
  they can't be kept while Tracking is ending. Any bought before, on a car without Tracking, stop at their renewal. *Make a new link* kills the old one; *Switch it
  off* ends it. The address is shown only when made.
- **My cars** (once approved): their cars. **Add a car** (just its name) makes the car, then takes them to its
  services; once something on the car is paid for, **Set up the controller** makes the car's **set-up link** (see
  below; until then the car shows **Choose services**; free accounts always can). A new account sees *Getting
  started*: add your car, choose its services, check out, set up the controller; the tablets and camera then get
  their apps from the controller. **Replacement controller** makes a set-up link that moves the car to a new phone
  (the old phone's certificate is switched off); links not used yet, with **Cancel**; **Rename**; **Car number**.
- **Account**: two-factor sign-in, optional: an authenticator app, codes by email, or both (the sign-in page then
  asks which). Change password, sign out everywhere. Forgotten passwords are reset with an emailed code.
- Signing in lasts for the browser tab. Tokens live 60 minutes and renew for up to 12 hours on this site, 24 on the
  tracker (for a Control Centre screen left running). The sign-in page remembers you for a while, so opening the
  other site or a new tab usually doesn't ask again.

## Services, basket and checkout

Each car has its own services, monthly: **Dashboard**, **Trip meter**, **Camera**, **Tracking** and **Data
logging** (prices on the Admin page; starting at £4, £3, £3, £5 and £2).

**Rally control** is for the account, not a car (£15 a month to start): the **Control Centre** on the Rally
Tracker (`control.html`), every car the account can see on one screen with their dashboards and crew messages, for
event control or a team. Without it, the Control Centre says so with a link to add it; the tracker's data service
refuses its data (every car's full data and dashboards at once), so it can't be got round in the browser. The
ordinary map and public links don't need it. Free accounts have it included.

- **Services** page: the services with their prices; for each car, *Add to basket*, or what it has (renews on…,
  *Cancel*, or *Keep it* after cancelling); a **Checkout** button (at the top, and a bar under the cars that says
  how many services and how much a month) as soon as something is in the basket. (1.28.0: no apps or billing boxes
  here: the controller comes from each car's set-up link on My cars, the other apps from the controller, and
  **billing** is on the Account page: the monthly total, the card (brand and last four only) and every payment.)
- **Basket**, then **Pay**. **Payments are simulated**: nothing is charged and no card number is kept. Test cards:
  `4242 4242 4242 4242` pays; `4000 0000 0000 0002` is declined; `4000 0000 0000 9995` has insufficient funds;
  `4000 0000 0000 0341` pays now but its renewals fail. Any future expiry and any 3 digits.
- **Renewals** run once a day (an EventBridge schedule): each account is charged once for what's due. A failed
  renewal is tried again each day; meanwhile the services keep working for **7 days**, then stop.
  **Cancelling** stops the renewal: the service runs to the end of the month paid for.
- **The controller** reads what its car has paid for from `cars/<car>/car.json` (with its name; only that car can
  read it), every 5 minutes, and keeps a copy for when it has no signal. Off services: the dash and trip tablets
  show a page saying so, the camera doesn't record, tracking sends nothing, the logs stay on the phone. A lapsed
  service goes off only once the car has stopped (never while it's moving). A car from before accounts (set up
  from a Secrets.h file) isn't managed by an account and has everything on. Needs RallyDash Android 2.5.0.

On the **Admin page**: *Services and prices* (edit, save; *Run renewals now*), *Apps to download* (upload each
APK with its version, straight into the private APK bucket), and in each customer's details their services,
payments and card, with *Make renewals fail (testing)* to try out a lapse.

**Free accounts**: in a customer's details, *Make free for all services*. Every car on that account (and any it
adds) has all five services and all the apps; nothing is charged, checkout isn't needed and renewals skip it; the
customers list says *free (all services)*. *End free access* puts it back to what it pays for: anything else goes
off once each car has stopped. Who switched it, and when, is shown in the details.

Tables: RallySubscriptions (car + service), RallyPayments (account + payment), RallySettings (prices, apps). The
APKs: the `rallydash-apks-<account>` bucket (private).

## Managing a controller from anywhere (1.29.0)

My cars › **Manage controller** (registered cars), or the Menu, opens `https://rally-tracker.co.uk/manage.html?car=<car>`:
Status, Settings, Set-up, Apps, Stage list and Admin, live from the car (RallyDash Controller 2.8.0 or later, switched
on, with signal). See the 1.29.0 changelog for how it works. If the controller doesn't answer within about 10 seconds
the page says it isn't connected (and when it was last seen) and tries again by itself.

## Signing up a car, and its set-up link (1.20.0)

Add a car › choose its services › **Checkout** › pay › **Set up the controller** › open the link on the controller
phone › the tablets and camera get their apps from the controller. One code per car, and nothing to type.

- **The set-up link** (My cars › *Set up the controller*, or straight after paying): shown as a QR code to scan with
  the phone that will be the controller, with *Copy link* and *Email the link* (the order is often placed on a PC,
  not on that phone), and the code itself. The address is `https://account.rally-tracker.co.uk/api/setup/<code>`:
  the car's registration code (single use, 7 days, only its hash stored). It needs no signing in. Its page names
  the car and has two buttons: **Download RallyDash Controller** (`/api/setup/<code>/app`: the current controller app,
  a 10-minute S3 link) and **Register this phone as <car>**, which opens RallyDash Controller 2.7.5+ with the code
  (`rallydash://register?code=...`); the controller registers itself (asking first if it is already a car). Tapping
  *Download* also copies the code, so RallyDash Controller 2.7.8+ fills it in when first opened (just tap *Register*). If the
  app isn't installed yet, Android comes back to the page, which says to do step 1 first. The page works only while
  the code does (not used, not cancelled, not expired) and the car has something paid for; the registration
  function's `check` action tests the code without using it.
- **The controller app** is also on the Services page once something is paid for. The account-wide install link of
  1.14.0 is gone: old links (`/api/install/<token>`) show a page saying to use the car's set-up link.
- **The other apps come from the controller.** Each upload on the Admin page also writes `apks/index.json` in the
  APK bucket (the current version of each app). Every controller reads it (every 30 minutes, or *Check for new
  versions*), fetches the apps its car has (the controller always; Dash, Trip and Camera with their services) and
  serves them on the car's Wi-Fi at `https://<controller>:8080/apps`. RallyDash Dash and Trip install their own
  updates from there (they offer them; or their menu › *Apps and updates*); a tablet without the app yet, or the
  camera phone, opens that address in a browser. The controller installs its own update from its screen. Android
  always asks to confirm an install. Cars may read `apks/*` in the APK bucket (the *library* step).
- **Where the controller is.** Each controller writes `cars/<car>/controller.json` in the log bucket (its address
  on the car's Wi-Fi, ports, key and version) when it changes and every 15 minutes while online; My cars shows it
  under the car, with the dash and trip addresses.

## The Rally Tracker

From Rally Tracker 3.37, the tracker's pages read their data from this API (`/api/track/...`), with the sign-in;
the old public Lambda addresses are switched off with the tracker's `6-remove-public-data-urls.ps1`. Who sees what:

| | Sees |
|---|---|
| An approved account | its own cars (sharing with other accounts was taken out in 1.15.0) |
| An admin | the same as any account: their own cars. Running RallyDash doesn't show where customers' cars have been. |
| A public link | the cars of the account that made it; no crew text messages |
| Anyone else | nothing: the tracker sends them to the sign-in page |

Still public: the **live video** (MediaMTX on the Lightsail server). Locking it to the same sign-in is the next step.

## Emails and passwords: update-sign-in.ps1

`update-sign-in.ps1` sets the password minimum (6 characters, with upper and lower case and a number) and sends
Cognito's emails from **no-reply@rally-tracker.co.uk** through Amazon SES, which also allows two-factor **codes by
email**. It saves the pool's settings to a backup file first, proves the domain to SES with DNS records in Route 53,
and offers to ask AWS to take SES out of its test mode (until then it only emails verified addresses). No SMS is
used anywhere.

## The car's name

The name in My cars is the car's name everywhere: the account site, the tracker and, within about 5 minutes, the
car's controller (its heading, the laptop pages and the tablets). Registering and renaming write it to
`cars/<car>/car.json` in the log bucket, which only that car can read. A car set up from a Secrets.h file instead
keeps the name typed in its own Settings.

### Forgotten passwords with email codes

Cognito won't send "forgot password" codes to the address that gets two-factor codes, so someone using **email
codes** can't reset their own password (the Account page warns them before they switch it on). To let them, turn
their email codes off, then they use *Forgot your password?* as usual:

```powershell
aws cognito-idp admin-set-user-mfa-preference --user-pool-id <pool id> --username them@example.com `
    --email-mfa-settings Enabled=false,PreferredMfa=false --profile rallytracker --region eu-west-1
```

(The pool ID is in `update-sign-in.ps1`'s backup file name's JSON, or the Cognito console.) Everyone else resets
by email as before. The pool lists phone as a second recovery method only because Cognito insists on one.

## Clearing test data: clear-test-data.ps1

While RallyDash is being developed: removes every car except the ones kept (car "1", the original tracker, by
default: kept for a demo, with all its history), with their controller identities (IoT things `veh-...` and
their certificates), tracking points, logs, backups and car files; and all registration codes, shares,
subscriptions and payments. Accounts stay (their saved card details and test switches are cleared) unless
`-Accounts`, which also removes every customer account (admins stay). Layouts, prices and uploaded apps stay.
IoT things not named `veh-...` (other projects in the account) are never touched.

```powershell
powershell -ExecutionPolicy Bypass -File .\clear-test-data.ps1              # a dry run: lists what would go, changes nothing
powershell -ExecutionPolicy Bypass -File .\clear-test-data.ps1 -Apply       # does it, after you type CLEAR; saves the records to %USERPROFILE%\.rallydash\cleardown-<date>\
powershell -ExecutionPolicy Bypass -File .\clear-test-data.ps1 -Keep "1","veh-..." -Apply     # keep more cars
powershell -ExecutionPolicy Bypass -File .\clear-test-data.ps1 -FindOrphans  # also points of cars with no record (slow on a big table)
```

Phones that were registered as removed cars: clear the controller app's storage, add the car again on the account
site, choose its services and register it with its new code.

## The admin page

The admin account is the company's, for running RallyDash: the site shows it only **Admin** and **Account**, and the
Rally Tracker sends it here. To track your own cars, use an ordinary account with a different email.

Only for the `admins` group, and only with two-factor sign-in switched on, the app or email codes (checked by the API,
not just the page).

- **Customers**: every account, with how many cars and codes it has and its billing status
  (a placeholder until billing is built). **Suspend** (signs them out everywhere and stops them signing in), and
  **Approve** to let a suspended account back in. **Details** shows their sign-in state, two-factor, public link on or off, and storage used in S3
  (each car's logs and backups: file sizes only, nothing is read), with:
  - **Reset password**: their password stops working and they're signed out; their next sign-in emails them a code
    to choose a new one. If they use email codes, those are switched off first (Cognito can't email both). For
    someone who never set a password, the invitation is sent again.
  - **Reset two-factor**: app and email codes off, for a lost phone; they switch it on again themselves.
  - **Sign out everywhere**.
  - Per car, **Replace controller**: a code for a new or reset phone (shown to you, and in their My cars); once
    it's used, the old controller stops working. **Switch off / on**.

  Never shown: positions, history, sessions or dashboard data. The tracker's data service gives an admin only their
  own cars, like anyone else.
- **All cars**: every car and its owner (names only). **Switch off** a car: its certificates are deactivated, so
  its controller can't connect or upload until it's switched back on. Cars **can't be moved between accounts**: a
  car's tracking follows its owner, so moving it would hand its history to someone else. The one exception is a
  car with no owner at all (made before accounts, like car "1"): `claim-unowned-car.ps1 -VehicleId 1 -Email <an
  ordinary account>` gives it one, after asking; it refuses any car that has an owner, and the admin account.
- **Codes not used yet**: cancel any.

To make someone else an admin: Cognito console › the user pool › the user › add to group `admins`.

## Security, in short

- **Passwords and two-factor** are handled by Cognito; our code never sees a password.
- **Every API request** carries the Cognito ID token; API Gateway checks its signature, expiry and audience before
  our code runs. Our code then checks approval, ownership (an account only ever reaches its own cars and codes),
  and admin + two-factor.
- **No AWS keys anywhere**: the pages talk to Cognito and the API; the functions run with their own narrow roles.
- **The pages** are in a private bucket, reachable only through CloudFront; https only (HSTS); a strict content
  security policy (scripts from this site only, nothing inline); no framing; no referrer. Everything shown is
  inserted as text, never as HTML.
- **Registration codes** are stored only as hashes, are single use and expire after 7 days. The public route is
  rate-limited (10 a second across the API, 2 a second on the older `/register` route). The set-up page
  (`/api/setup/<code>`) is public too: the code is checked, nothing is used up, it is never cached, and it sends no
  referrer.
- **Controllers make their own private keys**; only certificate requests leave the phone.

Not yet (worth adding before selling): AWS WAF in front of CloudFront (bot and abuse rules, about $6 a month plus
use), Cognito's threat protection (the Plus tier: blocks leaked passwords and suspicious sign-ins), and your own
email address for Cognito's emails (Amazon SES: Cognito's own sender is limited to 50 emails a day, and comes from
no-reply@verificationemail.com).

## Customers' data: readable only by them

You asked for customers' data (logs in S3, positions) to be readable only by its owner, not even by you. There are
three levels; this build lays the ground for all of them.

**1. Owners and access control (this build).** Every car and code has an owner (the account's Cognito ID). The
API only ever gives an account its own things. Customers are kept from each other. **You can still read everything**
in the AWS console, because you own the AWS account.

**2. A key per customer (AWS KMS).** Each account gets its own KMS key; its cars' logs are encrypted with it, and
the key's policy lets only that customer's signed-in identity decrypt (through a Cognito identity pool), and denies
your admin roles. You couldn't read their data **without deliberately changing the key's policy**, and that change
is recorded in CloudTrail, which can be sent to a separate audit account or shown to the customer. It's honest to
say "we can't read it without leaving a trace", **not** "we can't read it": the owner of an AWS account can always
change its key policies.

**3. End-to-end encryption (only the customer can read it, ever).** The customer's browser makes a key pair. The
private key never leaves their devices unencrypted (it's wrapped with a passphrase, or a passkey). The public key
goes to the car's controller at registration; the controller encrypts each log file for it before upload. Nothing
on the AWS side can decrypt, so not you, not AWS. The costs:
- a customer who loses their passphrase (and recovery key) loses their data;
- nothing can be analysed on the server side;
- **live positions**: organisers, safety crews and the command centre need to see where cars are. Those would stay
  readable by the tracker (or be encrypted for each event's organisers), while logs and history are end-to-end.

**What's in place for that now:** the owner on every car and code, and the registration answer naming the owner.
That answer is also where the account's public key would be handed to the controller for level 3. Moving to level 2
or 3 is a later step: the main work is in the controller's log upload, the account site (making and unlocking the
customer's key), and a "my data" page that decrypts in the browser.

## Files

| | |
|---|---|
| `setup-accounts.ps1` | Sets all of this up, and updates it. |
| `accounts/api.py` | The API (and the "new account" alert). |
| `accounts/site/` | The pages: `index.html`, `app.js`, `style.css`, `qrcode.js` (MIT, for the authenticator QR); `config.js` is written by the setup (not in Git). |
| `accounts/test_api.py` | Tests the API against a simulated AWS: `pip install "moto[iot,dynamodb,cognitoidp,sns]" boto3`, then `python accounts/test_api.py`. |
| `registration/` | The registration function, and its test. |
| `make-code.ps1` | A code by hand, without the site. |
