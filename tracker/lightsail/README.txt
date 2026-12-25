These scripts are part of rallydash-cloud (tracker\lightsail). Normally deploy.ps1, in the folder above,
runs 2-deploy-app.ps1 for you, with the app from tracker\app.

Your settings are NOT in this folder: they are in %USERPROFILE%\.rallydash\lightsail-settings.ps1 (from
settings.example.ps1), so a new version needs nothing copied. Every script loads them through common.ps1.
Wherever the notes below say config.ps1, read that file.

Rally Tracker on AWS Lightsail - Windows 11 scripts
====================================================

You need
  - AWS CLI v2, version 2.32 or newer (for "aws login"):  https://aws.amazon.com/cli/
    Check with:  aws --version
  - Nothing else: ssh, scp and tar are built into Windows 11.
  - The console user you sign in as needs Lightsail rights (and Route 53 rights if you use HostedZoneId).

One-off: let PowerShell run these scripts
  Open PowerShell in this folder and run:
      Unblock-File .\*.ps1
      Set-ExecutionPolicy -Scope CurrentUser RemoteSigned

Which AWS account
  Set $AccountId in config.ps1 to the 12-digit ID of the account the tracker belongs in.
  Every script checks the signed-in account first and stops, changing nothing, if it is a different one.
  The scripts use their own profile ($AwsProfile = "rallytracker"), so your default profile and
  your other accounts' profiles are never touched.

Sign in (the scripts do this for you when needed)
      aws login --profile rallytracker
  A browser opens; pick the session for the right account, or sign in to it.
  If you have several console sessions open (multi-session), choose the one for $AccountId.
  The sign-in lasts up to 12 hours.

Steps
  1. Edit config.ps1: at least $AccountId, $SiteHost and $Email
     (and $HostedZoneId if the domain is in Route 53 in that same account).
  2. .\1-create-lightsail.ps1
        Creates the $5 Nano instance in Ireland, SSH key, static IP, firewall (22/80/443), nginx,
        and the DNS record (Route 53) or tells you the record to create.
  3. .\2-deploy-app.ps1 C:\path\to\rallytracker
        Give the COMPLETE app folder (index.html, css\, all of js\), not an update zip.
        Copies the app up, and finishes the server setup if first boot did not.
        Run again after every app update.
        js\setglobal.js should have  live_source = 'poll'.
  4. When the DNS record points at the static IP:
     .\3-enable-https.ps1
        Gets a free Let's Encrypt certificate and redirects http to https. It renews by itself.
  5. Add https://<your host>/* to the Google Maps API key's allowed websites.

More domains, sent on to the site (optional, any time after step 4 above)
  .\5-add-domains.ps1            (the domains in $RedirectDomains: rally-dash.co.uk and rallydash.co.uk)
  .\5-add-domains.ps1 a.co.uk,b.co.uk
        For each domain and its www.: a Route 53 A record to the static IP, one Let's Encrypt certificate for
        all of them (renewed by the server, like the main one), and a permanent redirect to https://<your host>/,
        keeping the page's path. Safe to run again, with more domains.
        -DnsProfile <profile>  the hosted zones are in another AWS account
        -NoWww                 not the www. names
        -Force                 replace an existing A or CNAME record that points elsewhere (it says which first)
        No Google Maps change is needed: the pages only ever load at <your host>.

Live video (optional, any time after step 4 above)
  6. In config.ps1 set $VideoPassword (letters and numbers, 12+) and $CamPaths (default "cam").
     .\4-add-video.ps1
        Installs MediaMTX on the same server (plus a 1 GB swap file), passes https://<site>/cam/... to it
        through nginx, and opens TCP 8554 (the Pi), UDP 8189 and TCP 8189 (the video).
        It prints the Pi's RTSP address and a test-card command.
     In js\setglobal.js:  var livecam_base = "";   then run 2-deploy-app.ps1 again.
     Safe to run again after changing the password or camera paths (then update the Pi too).

Your SSH key is saved to  %USERPROFILE%\.ssh\rallytracker-lightsail.pem
To log in to the server yourself:
      ssh -i $env:USERPROFILE\.ssh\rallytracker-lightsail.pem ubuntu@<static IP>

6-remove-public-data-urls.ps1   (Rally Tracker 3.37 and later)
    After 3.37 is deployed and you've checked it works signed in: removes the old public Function URLs of
    get_location, get_history, get_sessions and get_vehicles (the functions stay, unused). It lists what it found
    and asks before removing anything. From 3.37 the data comes from the RallyDash data service, behind sign-in.

A NEW PC (1.14.1)
  Nothing has to come from the old PC. deploy.ps1 makes %USERPROFILE%\.rallydash\lightsail-settings.ps1 and fills in
  the account and address; the server is found in Lightsail; and without the old key file
  (%USERPROFILE%\.ssh\rallytracker-lightsail.pem) the scripts use Lightsail's short-lived SSH access instead.
  Set $Email in the settings before running 3-enable-https.ps1 again.
