# RallyDash Cloud

Everything for RallyDash that runs in AWS, and the Rally Tracker web app that goes with it.

```
rallydash-cloud\
  deploy.ps1            deploys all of it (below)
  setup-*.ps1, ...      the AWS setup scripts (deploy.ps1 runs them)
  accounts\, track\, registration\    the account site, the tracker's data service, registration
  tracker\app\          the Rally Tracker web app
  tracker\lightsail\    its Lightsail server scripts

%USERPROFILE%\.rallydash\   your own settings, kept between versions
  deploy-settings.json, lightsail-settings.ps1, logs\
```

Each version is a new folder, `C:\Users\<you>\rallydash-cloud-<version>\rallydash-cloud`; nothing needs copying
into it. The Android apps (Controller, Dash, Trip, Camera) are a separate
project, **rallydash-android**: the two are developed, versioned and released separately.

| | What | Set up with |
|---|---|---|
| **Account site** | account.rally-tracker.co.uk: sign-up (buy straight away; you can suspend), *My cars*, each car's controller set-up link (QR, email), public links, an admin page. Cognito, CloudFront, S3, an HTTP API, Lambda. | `setup-accounts.ps1 -AdminEmail you@example.com` |
| **Services** | Per car, monthly: dashboard, trip meter, camera, tracking, data logging. Basket, checkout (simulated payments), daily renewals, 7 days' grace; the controller download (the other apps come from the controller); the controller checks what's paid. | `setup-accounts.ps1` |
| **One sign-in** | auth.rally-tracker.co.uk: the sign-in page for the account site and the Rally Tracker (Cognito managed login, optional two-factor). | `setup-accounts.ps1` |
| **Tracker data** | The Rally Tracker's positions, history and sessions, for the cars each person may see (own and shared, admins included), or an account's public link. | `setup-accounts.ps1` |
| **Registration** | Controllers become cars with a code: they make their own key, AWS IoT signs their certificate. | `setup-registration.ps1` (run by `setup-accounts.ps1`) |
| **Sign-in page look** | RallyDash colours, logo and tab icon on auth.rally-tracker.co.uk. Pictures in `accounts\brand\`. | `brand-sign-in.ps1` (the `brand` step) |
| **Emails and passwords** | Emails from no-reply@rally-tracker.co.uk (SES), two-factor codes by email, the password minimum (6). | `update-sign-in.ps1` |
| **Clear test data** | Removes every car but car "1" (and anything else kept), with its identity, tracking points and files; codes, shares, subscriptions, payments; customer accounts with `-Accounts`. A dry run unless `-Apply`. | `clear-test-data.ps1` |
| **A car with no owner** | Gives a car made before accounts (like car "1") to an ordinary account. Refuses any car that has an owner. | `claim-unowned-car.ps1 -VehicleId 1 -Email you@example.com` |
| **Cars by hand** | A car's AWS identity as a `Secrets-<car>.h` file (the older way); or a code without the site. | `new-vehicle.ps1 -Name "Micra K11"`, `make-code.ps1 -Name "Mini R56"` |
| **Log upload** | The S3 bucket for the controllers' full logs, and the IoT role alias they upload through. | `setup-log-upload.ps1` |
| **Layout library** | Shared dash layouts and the cars' setting backups in S3. | `setup-layout-library.ps1` |

## Deploying

One script does it all, in order, in PowerShell on Windows with the AWS CLI v2:

```powershell
powershell -ExecutionPolicy Bypass -File .\deploy.ps1
```

It signs in to AWS if needed (profile `rallytracker`), checks it's the rally tracker account, then runs the steps:
`logs` (made once), `library`, `site` (account site, sign-in, registration, tracker data; writes the tracker's
sign-in client ID into its app folder), `brand` (the sign-in page's look), `signin` (passwords, emails, email codes), `tracker` (the Rally Tracker to
Lightsail) and `check` (the sites answer). It stops at the first step that fails and ends with a summary.

- The first run asks for your admin email (kept in `%USERPROFILE%\.rallydash\deploy-settings.json`; `-Settings`
  changes it) and copies your old Lightsail `config.ps1` to `%USERPROFILE%\.rallydash\lightsail-settings.ps1`.
- `-Steps site` (or any comma-separated steps) runs only those.
- Each run is logged in `%USERPROFILE%\.rallydash\logs\`.

The individual scripts still work on their own, with the same settings.

Every script is safe to run again: it makes what's missing and updates the rest. `setup-accounts.ps1` checks it's
the rally tracker account (781962120734) before changing anything.

## Where the Rally Tracker web app meets this

| | Here | In the tracker |
|---|---|---|
| Sign-in: `auth.rally-tracker.co.uk`, the tracker's sign-in client | `setup-accounts.ps1` (prints the client ID; `-TrackerFolder` writes it) | `js/setglobal.js` (`rd_auth_domain`, `rd_client_id`), `js/rdauth.js` |
| Data: `https://account.rally-tracker.co.uk/api/track/...` and `/api/public/<link>/...` | `track/track.py` | `js/setglobal.js` (`rd_api_base`), `js/auth.js` |

`accounts/site/rdauth.js` and the tracker's `js/rdauth.js` are the same file: change them together.

## Where the Android apps meet this

These are the only things the two projects share. Change them in step, and note it in both changelogs.

| | Defined in | Used by the apps |
|---|---|---|
| Registering a controller: `POST https://account.rally-tracker.co.uk/api/car/register` | `REGISTRATION.md` | RallyDash Controller's setup (its default registration address) |
| A car's identity: IoT thing `veh-<guid>`, policy `rallydash-vehicle`, topic `RALLY/LOC/<thing>` | `registration/`, `new-vehicle.ps1` | the controller's tracker |
| Tracking messages on `RALLY/LOC/<thing>` | the *RallyDash data reference* doc | the controller's tracker |
| Log upload: bucket `rallydash-logs-<account>`, role alias `rallydash-logs`, keys under `rallydash/` | `setup-log-upload.ps1` | the controller's uploader |
| Camera recordings: `POST /api/video/upload`, `car.json` › `video` › `upload`, keys under `video/` | `accounts/recordings.py` | RallyDash Camera's uploader (its key comes through the controller) |
| Layout library and backups | `setup-layout-library.ps1` | the controller's settings and setup |

## Documents

- `ACCOUNTS.md`: the account site: setting it up, what customers and the admin see, security, and the plan for
  customers' data being readable only by them.
- `REGISTRATION.md`: registration codes and the registration API, in detail.
- `CHANGELOG.md`: this project's versions.

## Tests

Against a simulated AWS (moto), on any computer with Python and openssl:

```
pip install "moto[iot,dynamodb,cognitoidp,sns]" boto3
python registration/test_lambda.py
python accounts/test_api.py
python track/test_track.py
```

## Files

| | |
|---|---|
| `accounts/site/` | The account site's pages: `index.html`, `app.js`, `style.css`, `qrcode.js` (MIT); `config.js` is written by the setup (not in Git). |
| `accounts/api.py` | The account site's API (cars, codes, sharing, public links, admin), and the "new account" alert. |
| `accounts/site/rdauth.js` | Signing in with the shared sign-in page (also used by the Rally Tracker). |
| `track/track.py` | The Rally Tracker's data, for the cars each person may see. |
| `registration/lambda_function.py` | Registration: issuing codes, and controllers registering with them. |
| `*.ps1` | The setup scripts above. |
