# RallyDash Cloud: notes for Claude Code

Read this first. It is the handover from the claude.ai conversation where this project was built (to 1.44.0, 25 Dec
2026), and the standing rules for working on it. `README.md` is the owner's guide; `CHANGELOG.md` says what each
version did, newest first, each with a `Deploy:` line. The Android apps are a separate repository,
**rallydash-android**.

## What this is

Everything RallyDash runs in AWS, plus the Rally Tracker website.

- **AWS account `781962120734`, region `eu-west-1`**, CLI profile **`rallytracker`** (signed in with `aws login`).
  The owner has other AWS accounts on the same PC: every script checks the signed-in account first and changes
  nothing if it's the wrong one. Keep that guard in anything new.
- `accounts/`: the account API Lambda (`rallydash-accounts`): `api.py` (routes, Cognito post-confirmation, the
  router `handler`), `billing.py` (services and prices, simulated card payments, renewals, car files, APKs),
  `manage.py` (managing a controller over AWS IoT), `video.py` (MediaMTX's auth hook), `recordings.py` (camera recordings in S3, 1.45.0), `contact.py` (the Contact us
  form, 1.42.0). `accounts/site/` is the account site at **account.rally-tracker.co.uk**.
- `registration/`: registering a controller (`POST /api/car/register`), creating its IoT thing `veh-<guid>`.
- `track/track.py`: the tracker's data API (`/api/track/...`, public share links `/api/public/{token}/...`).
- `tracker/app/`: the **Rally Tracker website at rally-tracker.co.uk**, served by nginx on a Lightsail server:
  - `/` the marketing home page, `/how-it-works.html`, `/analysis.html` (stage analysis, "Coming soon"), `/contact.html` (with `js/site.js`: Sign in / Sign up;
    sign-in lands on the Control Centre with Rally control, else the map);
  - `/map/` the live map (`map/index.html` with `<base href="/">`, so its `css/` and `js/` are the site's);
  - `/control.html` the Control Centre (Rally control), `/manage.html` managing a controller;
  - `about/img/` the marketing screenshots; `/about/` only forwards to `/`.
  - Sign-in is Cognito managed login at **auth.rally-tracker.co.uk** (OAuth code + PKCE, `js/rdauth.js`). It always
    comes back to `/`, which finishes it and goes on, so new pages need no Cognito change.
- `tracker/lightsail/`: the server scripts, 1 create, 2 deploy the app, 3 https (Let's Encrypt, renews itself),
  4 live video (MediaMTX), 5 more domains redirected to the site (1.40.0).

## Deploying

`.\deploy.ps1` runs the steps in order; `-Steps a,b` picks some (logs, library, site, brand, signin, tracker,
check); `-Settings` re-asks the remembered settings. Every step is safe to run again. Settings live outside the
repository in `%USERPROFILE%\.rallydash\`: `deploy-settings.json` (AdminEmail, AlertEmail, ContactEmail,
SupportEmail) and `lightsail-settings.ps1` (the server, `$SiteHost`, `$RedirectDomains`, video settings).

## The rules (the owner's, not negotiable)

1. **Every change gets a new version.** Never change what's under a version that has been released. Add a
   `## x.y.z` entry at the top of `CHANGELOG.md` (deploy.ps1 reads the version from it): what changed and why, in
   plain words, and a `Deploy:` line saying which steps to run.
2. **Never commit secrets**: keys, certificates, AWS credentials, `Secrets*.h`, passwords. `accounts/site/config.js`
   is written by `setup-accounts.ps1` and stays out of Git. A video password was once shown in chat: never print
   secrets in script output either.
3. **Customer data:** a customer's tracking data must never be visible to the admin; cars can't be moved between
   accounts; `clear-test-data.ps1` keeps car "1" and only touches IoT things named `veh-*`.
4. **Windows PowerShell 5.1 on Windows 11** (`C:\Users\mike`) runs every script. It treats a native program's
   stderr as an error, so aws calls go through the helpers (`Invoke-AwsCli`/`Try-AwsCli` in setup scripts,
   `Aws-Json`/`Aws-Ok` in `tracker/lightsail/common.ps1`) or inside `& { $ErrorActionPreference = "Continue"; ... }`.
   Files sent to the Linux server are written with LF endings and no BOM (`Write-LF`). Check scripts parse
   (`[System.Management.Automation.Language.Parser]::ParseFile`).
5. **Plain British English** in pages, messages and comments. Comments say why.
6. Pages load scripts and styles with `?v=N`: bump N when you change the file.

## Tests

Against a simulated AWS (moto): `pip install "moto[iot,dynamodb,cognitoidp,sns]" boto3`, then
`python registration/test_lambda.py`, `python track/test_track.py`, and **from inside `accounts/`**
`python test_api.py` (it imports `manage.py` and `contact.py` from its own folder). The analysis page's sums: `node accounts/test_analysis.js`. All pass at 1.45.0. Pages were
checked in a headless browser with the API faked; a real sign-in can only be checked on the live site.

## Where this meets rallydash-android

Change in step and note in both changelogs: registration (`REGISTRATION.md`), the car's identity (thing
`veh-<guid>`, policy `rallydash-vehicle`, topic `RALLY/LOC/<thing>`), the tracking message, log upload (bucket
`rallydash-logs-<account>`, role alias `rallydash-logs`; from Android 2.20.0 each run also has `stage-0001.csv.gz`, and the motion log ends with
`mounted`: the columns are in `docs/ANALYSIS-SPEC.md` and the Android `CLAUDE.md`), camera recordings (`POST /api/video/upload`, keys under `video/`), the layout library and backups, car files (`car.json`,
services and video addresses), and the APK bucket and publishing (`publish-apks.ps1` in the Android repository).

## Open items at handover

- **Which versions are deployed** isn't known here: ask the owner. 1.40.0 to 1.44.0 were packaged on 25 Dec 2026
  (redirect domains, the marketing home page and /map/, Contact us, wording, sign-in landing).
- **rallytracker.co.uk** (no hyphen) is the owner's, suspended at IONOS (expired about 11 Nov 2026; last day to
  renew about 9 Feb 2027). Plan: renew or ask IONOS to set the IPS tag to `GANDI`, transfer it to Route 53 within
  5 days, then `.\tracker\lightsail\5-add-domains.ps1 rallytracker.co.uk`.
- **support@rally-tracker.co.uk** has no mailbox yet. When it does: `deploy.ps1 -Settings` (SupportEmail), the
  site step, and confirm AWS's subscription email.
- **Stage analysis** (`docs/ANALYSIS-SPEC.md`): the app records what it needs from 2.20.0. A trial page for the admin
  (`accounts/site/analysis.html`, 1.49.0) works out runs in the browser, from files on the person's own device: keep it so, as the admin
  mustn't see customers' tracking. Its zip, CSV and forward-direction code is copied from the Android `runs.html`: change both.
  The paid service waits for real stages with engine data; the owner's decisions are in section 7. The site says "Coming soon" with made-up pictures: replace them then.
- **Camera recordings** (1.45.0): not deployed or tried with a real camera yet. Later: charging for storage (it's
  counted for each car now), and perhaps MediaMTX recording the live stream (left out: a lower-quality copy).
- Older backlog: managing a controller while it's offline (settings and stage list), removing the old public data URLs
  (`tracker/lightsail/6-remove-public-data-urls.ps1` exists: ask the owner whether it has been run), privacy levels, a time-to-live on tracking points.
