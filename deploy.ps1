# Deploys everything for RallyDash in AWS and the Rally Tracker web app, in the right order, from this one folder:
#   this folder          the AWS setup scripts, accounts\, track\, registration\
#   tracker\app          the Rally Tracker web app (this version's)
#   tracker\lightsail    its Lightsail scripts
# Your own settings are kept outside the version folders, in %USERPROFILE%\.rallydash\, so a new version needs
# nothing copied into it.
#
#   powershell -ExecutionPolicy Bypass -File .\deploy.ps1                  everything
#   powershell -ExecutionPolicy Bypass -File .\deploy.ps1 -Steps site      only the account site (and its functions)
#   powershell -ExecutionPolicy Bypass -File .\deploy.ps1 -Settings        change the remembered settings
#
# Steps, in order (-Steps takes any of them, comma-separated):
#   logs     the log bucket and the role the cars upload through (setup-log-upload.ps1). Only made once: skipped
#            when the bucket is already there.
#   library  what the cars may read and write in S3: layouts, events, their own backup and name (setup-layout-library.ps1)
#   pages    only the account site's pages (accounts\site): no change to sign-in, the functions or the database. Not part of a
#            full deploy, as the site step sends them too.
#   site     the account site, sign-in, registration, the tracker's data service (setup-accounts.ps1, which runs
#            setup-registration.ps1), and the tracker's sign-in client ID written into the tracker's app folder
#   brand    the sign-in page in RallyDash's look: colours, logo, tab icon (brand-sign-in.ps1; pictures in accounts\brand\)
#   signin   passwords, emails from no-reply@rally-tracker.co.uk and email codes (update-sign-in.ps1)
#   tracker  the Rally Tracker web app (tracker\app) to Lightsail (tracker\lightsail\2-deploy-app.ps1)
#   check    the sites answer
#
# In %USERPROFILE%\.rallydash\:
#   deploy-settings.json     your emails (asked the first time; -Settings to change)
#   lightsail-settings.ps1   the Lightsail server's settings (copied from your old config.ps1 the first time)
#   logs\                    a log of each run
# Every step is safe to run again. It stops at the first step that fails.

param(
    [string]$Steps = "logs,library,site,brand,signin,tracker,check",
    [switch]$Settings,
    [string]$AwsProfile = "rallytracker",
    [string]$Region = "eu-west-1",
    [string]$ExpectAccount = "781962120734"
)
$ErrorActionPreference = "Stop"
$here = $PSScriptRoot
$home2 = Join-Path $env:USERPROFILE ".rallydash"
$settingsFile = Join-Path $home2 "deploy-settings.json"
$logDir = Join-Path $home2 "logs"
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$version = (Select-String -Path (Join-Path $here "CHANGELOG.md") -Pattern '^## (\d+\.\d+\.\d+)' | Select-Object -First 1).Matches[0].Groups[1].Value

$all = @("logs", "library", "pages", "site", "brand", "signin", "tracker", "check")
$want = @($Steps -split "[,\s]+" | Where-Object { $_ } | ForEach-Object { $_.ToLower() })
$bad = $want | Where-Object { $all -notcontains $_ }
if ($bad) { throw "Unknown step: $($bad -join ', '). The steps are: $($all -join ', ')." }

# ---------------------------------------------------------------- remembered settings
$trackerApp = Join-Path $here "tracker\app"
$lsDir = Join-Path $here "tracker\lightsail"
$lsSettings = Join-Path $home2 "lightsail-settings.ps1"
$cfg = [ordered]@{ AdminEmail = ""; AlertEmail = ""; ContactEmail = ""; SupportEmail = "" }
if (Test-Path $settingsFile) {
    $saved = Get-Content -Raw $settingsFile | ConvertFrom-Json
    foreach ($k in @($cfg.Keys)) { if ($saved.$k) { $cfg[$k] = $saved.$k } }
}
function Ask([string]$key, [string]$question) {
    $now = $cfg[$key]
    $shown = if ($now) { " [$now]" } else { "" }
    do {
        $a = (Read-Host "$question$shown").Trim().Trim('"')
        if ($a) { $cfg[$key] = $a }
        if (-not $cfg[$key]) { Write-Host "  This one is needed." -ForegroundColor Yellow }
    } while (-not $cfg[$key])
}
if ($Settings -or -not $cfg.AdminEmail) {
    Write-Host "Settings (Enter keeps the value in brackets):" -ForegroundColor Cyan
    Ask "AdminEmail" "Your admin email for the account site"
    if (-not $cfg.AlertEmail) { $cfg.AlertEmail = $cfg.AdminEmail }
    Ask "AlertEmail" "Email for 'new account' alerts"
    if (-not $cfg.ContactEmail) { $cfg.ContactEmail = $cfg.AdminEmail }
    Ask "ContactEmail" "Email for AWS to reply to about email sending"
    if (-not $cfg.SupportEmail) { $cfg.SupportEmail = $cfg.AlertEmail }
    Ask "SupportEmail" "Email for the Contact us form's messages"
    $cfg | ConvertTo-Json | Set-Content -Encoding utf8 $settingsFile
    Write-Host "Saved to $settingsFile"
}

# the Lightsail settings (server, domain, key): yours, kept outside the version folders
if ($want -contains "tracker" -and -not (Test-Path $lsSettings)) {
    # an older config.ps1, next to an older copy of the Lightsail scripts: the newest filled-in one
    $old = Get-ChildItem -Directory -Path $env:USERPROFILE -ErrorAction SilentlyContinue |
           Where-Object { $_.Name -notmatch '^(AppData|\.|OneDrive|Music|Pictures|Videos)' } |
           ForEach-Object { Get-ChildItem -Path $_.FullName -Filter "config.ps1" -Recurse -Depth 4 -File -ErrorAction SilentlyContinue } |
           Where-Object { (Test-Path (Join-Path $_.DirectoryName "2-deploy-app.ps1")) -and
                          (Select-String -Path $_.FullName -Pattern '^\s*\$AccountId\s*=\s*"\d{12}"' -Quiet) -and
                          -not (Select-String -Path $_.FullName -Pattern '^\s*\$AccountId\s*=\s*"000000000000"' -Quiet) } |
           Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if ($old) {
        Copy-Item $old.FullName $lsSettings
        Write-Host "Your Lightsail settings: copied from $($old.FullName) to $lsSettings (from now on, edit that one)." -ForegroundColor Green
    } else {
        Copy-Item (Join-Path $lsDir "settings.example.ps1") $lsSettings
        Write-Host "No Lightsail settings found: made $lsSettings from the example." -ForegroundColor Yellow
    }
}
# settings still holding the example's account and address (made afresh, e.g. on a new PC): fill in what's known.
# The server and its address are found in Lightsail; without the old key file, Lightsail's short-lived SSH access
# is used (common.ps1), so nothing has to come from the old PC.
if ($want -contains "tracker" -and (Test-Path $lsSettings)) {
    $t = [IO.File]::ReadAllText($lsSettings)
    $t2 = $t -replace '(?m)^(\s*\$AccountId\s*=\s*)"000000000000"', ('$1"' + $ExpectAccount + '"') `
             -replace '(?m)^(\s*\$SiteHost\s*=\s*)"tracker\.yourdomain\.co\.uk"', '$1"rally-tracker.co.uk"'
    if ($t2 -ne $t) {
        [IO.File]::WriteAllText($lsSettings, $t2, (New-Object Text.UTF8Encoding $false))
        Write-Host "Lightsail settings: filled in the account ($ExpectAccount) and the address (rally-tracker.co.uk) in $lsSettings." -ForegroundColor Yellow
        Write-Host "  Set `$Email there before turning on https again (3-enable-https.ps1); the deploy doesn't need it." -ForegroundColor Yellow
    }
}

$log = Join-Path $logDir ("deploy-" + (Get-Date -Format "yyyyMMdd-HHmmss") + ".log")
Start-Transcript -Path $log | Out-Null
$results = [ordered]@{}
try {
    Write-Host ""
    Write-Host "RallyDash Cloud $version, from $here" -ForegroundColor Cyan
    Write-Host "Steps: $($want -join ', ')"

    # ------------------------------------------------------------ the right AWS account, signed in
    if (-not (Get-Command aws -ErrorAction SilentlyContinue)) { throw "The AWS CLI isn't installed: https://aws.amazon.com/cli/" }
    function Who {
        $ErrorActionPreference = "Continue"
        $o = & aws sts get-caller-identity --profile $AwsProfile --output json 2>$null
        if ($LASTEXITCODE -ne 0) { return $null }
        return ($o -join "`n") | ConvertFrom-Json
    }
    $id = Who
    if (-not $id) {
        Write-Host "Signing in to AWS (profile $AwsProfile): pick the rally tracker account in the browser."
        & aws login --profile $AwsProfile
        $id = Who
    }
    if (-not $id) { throw "Not signed in to AWS: run  aws login --profile $AwsProfile  and try again." }
    if ($id.Account -ne $ExpectAccount) { throw "Profile '$AwsProfile' is account $($id.Account), not the rally tracker account $ExpectAccount. Nothing changed." }
    Write-Host "AWS: account $($id.Account) as $($id.Arn)" -ForegroundColor Green

    function Step([string]$name, [string]$what, [scriptblock]$run) {
        if ($want -notcontains $name) { return }
        Write-Host ""
        Write-Host "==== $name : $what" -ForegroundColor Cyan
        $t = Get-Date
        try {
            Push-Location $here
            $global:LASTEXITCODE = 0
            & $run
            if ($LASTEXITCODE) { throw "it ended with exit code $LASTEXITCODE" }
            $results[$name] = "done in {0:n0} s" -f ((Get-Date) - $t).TotalSeconds
        } catch {
            $results[$name] = "FAILED: $($_.Exception.Message)"
            throw "Step '$name' failed: $($_.Exception.Message)"
        } finally {
            Pop-Location
        }
    }

    Step "logs" "the log bucket and upload role" {
        $ErrorActionPreference = "Continue"
        & aws s3api head-bucket --bucket "rallydash-logs-$ExpectAccount" --profile $AwsProfile 2>$null | Out-Null
        $there = $LASTEXITCODE -eq 0
        $global:LASTEXITCODE = 0
        $ErrorActionPreference = "Stop"
        if ($there) { Write-Host "Already there: rallydash-logs-$ExpectAccount" }
        else { & (Join-Path $here "setup-log-upload.ps1") -AwsProfile $AwsProfile -Region $Region }
    }

    Step "library" "what the cars may use in S3" {
        & (Join-Path $here "setup-layout-library.ps1") -AwsProfile $AwsProfile -Region $Region
    }

    Step "site" "account site, sign-in, registration, tracker data" {
        $p = @{ AwsProfile = $AwsProfile; Region = $Region; ExpectAccount = $ExpectAccount; AdminEmail = $cfg.AdminEmail; AlertEmail = $cfg.AlertEmail
                ContactEmail = $(if ($cfg.SupportEmail) { $cfg.SupportEmail } else { $cfg.AlertEmail }) }
        $p.TrackerFolder = $trackerApp
        & (Join-Path $here "setup-accounts.ps1") @p
    }

    Step "pages" "only the account site's pages" {
        $site = Join-Path $here "accounts\site"
        $bucket = "rallydash-account-site-$ExpectAccount"
        # config.js is made by the site step and stays out of Git: without it here, the one that's up there is left alone
        if (-not (Test-Path (Join-Path $site "index.html"))) { throw "No account site in $site" }
        $types = @{ ".html" = "text/html; charset=utf-8"; ".js" = "text/javascript; charset=utf-8"; ".css" = "text/css; charset=utf-8"
                    ".svg" = "image/svg+xml"; ".png" = "image/png"; ".ico" = "image/x-icon" }
        $ErrorActionPreference = "Continue"
        # scripts and styles first, so that no page asks for one that isn't there yet
        foreach ($f in (Get-ChildItem -Path $site -Recurse -File | Where-Object { $_.Name -ne "config.js" } | Sort-Object { $_.Extension -eq ".html" }, Name)) {
            $t = $types[$f.Extension.ToLower()]
            if (-not $t) { continue }
            $key = $f.FullName.Substring($site.Length).TrimStart("\").Replace("\", "/")
            & aws s3 cp $f.FullName "s3://$bucket/$key" --content-type $t --cache-control "no-cache" --only-show-errors --profile $AwsProfile --region $Region
            if ($LASTEXITCODE) { throw "Couldn't upload $key" }
            Write-Host "  $key"
        }
        $dist = (& aws cloudfront list-distributions --query "DistributionList.Items[?Comment=='rallydash-account'].Id | [0]" --output text --profile $AwsProfile)
        if ($LASTEXITCODE -or -not $dist -or $dist -eq "None") { throw "The pages are up, but the account site's CloudFront wasn't found to refresh it" }
        & aws cloudfront create-invalidation --distribution-id $dist --paths "/*" --profile $AwsProfile --output json | Out-Null
        if ($LASTEXITCODE) { throw "The pages are up, but CloudFront couldn't be refreshed" }
        Write-Host "Uploaded the pages"
    }

    Step "brand" "the sign-in page's look" {
        & (Join-Path $here "brand-sign-in.ps1") -AwsProfile $AwsProfile -Region $Region -ExpectAccount $ExpectAccount
    }

    Step "signin" "passwords, emails and email codes" {
        & (Join-Path $here "update-sign-in.ps1") -AwsProfile $AwsProfile -Region $Region -ExpectAccount $ExpectAccount -ContactEmail $cfg.ContactEmail
    }

    Step "tracker" "the Rally Tracker web app" {
        # the sign-in client ID, if the site step didn't run this time
        $sg = Join-Path $trackerApp "js\setglobal.js"
        if (Select-String -Path $sg -Pattern 'REPLACED-BY-SETUP' -Quiet) {
            $ErrorActionPreference = "Continue"
            $pools = (& aws cognito-idp list-user-pools --max-results 60 --profile $AwsProfile --region $Region --output json | Out-String | ConvertFrom-Json).UserPools
            $pool = ($pools | Where-Object { $_.Name -eq "rallydash-accounts" } | Select-Object -First 1).Id
            $cl = if ($pool) { (& aws cognito-idp list-user-pool-clients --user-pool-id $pool --max-results 60 --profile $AwsProfile --region $Region --output json | Out-String | ConvertFrom-Json).UserPoolClients } else { @() }
            $tid = ($cl | Where-Object { $_.ClientName -eq "tracker" } | Select-Object -First 1).ClientId
            $global:LASTEXITCODE = 0
            $ErrorActionPreference = "Stop"
            if (-not $tid) { throw "No 'tracker' sign-in client in Cognito yet: run the site step first (.\deploy.ps1 -Steps site,tracker)." }
            $t = [IO.File]::ReadAllText($sg).Replace("REPLACED-BY-SETUP", $tid)
            [IO.File]::WriteAllText($sg, $t, (New-Object Text.UTF8Encoding $false))
            Write-Host "Sign-in client ID written into the tracker: $tid"
        }
        & (Join-Path $lsDir "2-deploy-app.ps1") -Src $trackerApp
    }

    Step "check" "the sites answer" {
        $ProgressPreference = "SilentlyContinue"
        $sites = @(
            @{ n = "Account site";  u = "https://account.rally-tracker.co.uk/";          ok = "RallyDash" },
            @{ n = "Its settings";  u = "https://account.rally-tracker.co.uk/config.js"; ok = "clientId" },
            @{ n = "Its script runs (sent as JavaScript)"; u = "https://account.rally-tracker.co.uk/app.js"; ok = "RDAuth"; type = "javascript" },
            @{ n = "Analysis (trial)"; u = "https://account.rally-tracker.co.uk/analysis.html"; ok = "analysis-sums.js" },
            @{ n = "Its script (sent as JavaScript)"; u = "https://account.rally-tracker.co.uk/analysis.js"; ok = "RDSums"; type = "javascript" },
            @{ n = "Sign-in page (answers)"; u = "https://auth.rally-tracker.co.uk/oauth2/userInfo"; any = $true },
            @{ n = "Marketing pages (the site's home)"; u = "https://rally-tracker.co.uk/"; ok = "data-signup" },
            @{ n = "How it works";  u = "https://rally-tracker.co.uk/how-it-works.html"; ok = "RallyDash" },
            @{ n = "Stage analysis"; u = "https://rally-tracker.co.uk/analysis.html";   ok = "Coming soon" },
            @{ n = "Contact us";    u = "https://rally-tracker.co.uk/contact.html";      ok = "cfText" },
            @{ n = "Rally Tracker (the map)"; u = "https://rally-tracker.co.uk/map/";    ok = "rdauth.js" },
            @{ n = "Tracker data, signed out (should refuse)"; u = "https://account.rally-tracker.co.uk/api/track/vehicles"; code = 401 })
        $fails = 0
        foreach ($s in $sites) {
            $code = 0; $body = ""; $ctype = ""
            try { $r = Invoke-WebRequest -UseBasicParsing -Uri $s.u -TimeoutSec 20; $code = [int]$r.StatusCode; $body = [string]$r.Content
                  $ctype = [string]$r.Headers["Content-Type"] }
            catch { if ($_.Exception.Response) { $code = [int]$_.Exception.Response.StatusCode } }
            $good = if ($s.any) { $code -gt 0 -and $code -lt 500 } elseif ($s.code) { $code -eq $s.code } else { $code -eq 200 -and $body.Contains($s.ok) }
            if ($s.type -and $ctype -notmatch $s.type) { $good = $false; $code = "$code, sent as $ctype" }
            if (-not $good) { $fails++ }
            Write-Host ("  {0,-4} {1,-42} {2}" -f $(if ($good) { "ok" } else { "BAD" }), $s.n, $code) -ForegroundColor $(if ($good) { "Green" } else { "Red" })
        }
        if ($fails) { throw "$fails check(s) failed (a change can take a few minutes to reach CloudFront: run  .\deploy.ps1 -Steps check  again)" }
    }
} finally {
    Write-Host ""
    Write-Host "Summary (RallyDash Cloud $version):" -ForegroundColor Cyan
    foreach ($s in $all) {
        if ($want -notcontains $s) { continue }
        $r = if ($results.Contains($s)) { $results[$s] } else { "not run" }
        Write-Host ("  {0,-8} {1}" -f $s, $r) -ForegroundColor $(if ($r -like "FAILED*") { "Red" } elseif ($r -eq "not run") { "DarkGray" } else { "Green" })
    }
    Write-Host "Log: $log"
    Stop-Transcript | Out-Null
}
