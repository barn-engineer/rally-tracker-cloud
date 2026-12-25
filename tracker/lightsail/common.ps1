# Shared by the Lightsail scripts: loads your settings, then the helpers. Nothing to edit here: your settings are
# in %USERPROFILE%\.rallydash\lightsail-settings.ps1 (from settings.example.ps1).
$LightsailSettings = Join-Path $env:USERPROFILE ".rallydash\lightsail-settings.ps1"
if (Test-Path $LightsailSettings) {
    . $LightsailSettings
} elseif (Test-Path (Join-Path $PSScriptRoot "config.ps1")) {
    . (Join-Path $PSScriptRoot "config.ps1")         # the older place
    $LightsailSettings = Join-Path $PSScriptRoot "config.ps1"
} else {
    throw "No Lightsail settings: copy settings.example.ps1 to $LightsailSettings and fill it in (or run deploy.ps1, which does it)."
}
if (-not $WebRoot) { $WebRoot = "/var/www/rallytracker" }
if (-not $CamPaths) { $CamPaths = @("cam") }
if (-not $VideoUser) { $VideoUser = "pistream" }

# ---- helpers used by the scripts (no need to edit below) ----

# Write a file with Linux line endings and no BOM (the server's bash needs that).
function Write-LF([string]$Path, [string]$Text) {
    [IO.File]::WriteAllText($Path, ($Text -replace "`r`n", "`n"), (New-Object Text.UTF8Encoding $false))
}
# Run an aws command and return its JSON output as objects; stop with a message if it fails.
function Aws-Json {
    $ErrorActionPreference = 'Continue'   # Windows PowerShell would otherwise stop on any AWS CLI warning
    $errFile = [IO.Path]::GetTempFileName()
    $out = & aws @args --region $Region --profile $AwsProfile --output json 2>$errFile
    $code = $LASTEXITCODE
    $err = Get-Content $errFile -Raw -ErrorAction SilentlyContinue
    Remove-Item $errFile -ErrorAction SilentlyContinue
    if ($code -ne 0) { throw "aws $($args -join ' ') failed:`n$err" }
    if ($out) { ($out | Out-String) | ConvertFrom-Json }
}
# True if an aws command succeeds (used to check whether something already exists).
function Aws-Ok {
    $ErrorActionPreference = 'Continue'   # Windows PowerShell would otherwise stop on any AWS CLI warning
    & aws @args --region $Region --profile $AwsProfile --output json 2>&1 | Out-Null
    return ($LASTEXITCODE -eq 0)
}
# Open one port in the instance's Lightsail firewall, leaving the others as they are.
function Open-Port([int]$Port, [string]$Proto) {
    $f = Join-Path $env:TEMP "rallytracker-port.json"
    Write-LF $f ("{""fromPort"":$Port,""toPort"":$Port,""protocol"":""$Proto""}")
    Aws-Json lightsail open-instance-public-ports --instance-name $Instance --port-info "file://$f" | Out-Null
    Remove-Item $f -ErrorAction SilentlyContinue
}
function Get-StaticIp {
    if (Aws-Ok lightsail get-static-ip --static-ip-name $StaticIpName) {
        return (Aws-Json lightsail get-static-ip --static-ip-name $StaticIpName).staticIp.ipAddress
    }
    # not under that name (settings made afresh on a new PC): the server's own public address
    $i = (Aws-Json lightsail get-instance --instance-name $Instance).instance
    if (-not $i.publicIpAddress) { throw "The server $Instance has no public address." }
    return $i.publicIpAddress
}

# The server named in the settings; if there's none by that name but exactly one in the region, that one
# (settings made afresh on a new PC still hold the example name).
function Find-Server {
    if (Aws-Ok lightsail get-instance --instance-name $Instance) { return }
    $all = @((Aws-Json lightsail get-instances).instances)
    if ($all.Count -eq 1) {
        $script:Instance = $all[0].name
        Write-Host "Lightsail server: $($script:Instance) (the only one in $Region; set `$Instance = `"$($script:Instance)`" in $LightsailSettings to say so)" -ForegroundColor Yellow
        $ips = @((Aws-Json lightsail get-static-ips).staticIps | Where-Object { $_.attachedTo -eq $script:Instance })
        if ($ips.Count -ge 1) { $script:StaticIpName = $ips[0].name }
    } elseif ($all.Count -gt 1) {
        throw "No Lightsail server called '$Instance'. In $Region there are: $(($all | ForEach-Object { $_.name }) -join ', '). Set `$Instance in $LightsailSettings."
    }
    # none at all: script 1 makes it
}

# The server's SSH key. Normally the key file made by script 1 ($KeyFile). Without it (a new PC, the old one out
# of reach), Lightsail's own short-lived access (as its browser SSH uses: a key and certificate valid for a few
# minutes, fetched now) does instead. Nothing to keep or copy.
function Ensure-ServerAccess {
    if (Test-Path $KeyFile) { return }
    if (-not (Aws-Ok lightsail get-instance --instance-name $Instance)) { return }      # no server yet (script 1)
    $d = (Aws-Json lightsail get-instance-access-details --instance-name $Instance --protocol ssh).accessDetails
    if (-not $d.privateKey -or -not $d.certKey) { throw "Lightsail gave no temporary SSH access to $Instance." }
    $dir = Join-Path $env:TEMP "rallytracker-ssh"
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    $k = Join-Path $dir "temp-key"
    Remove-Item "$k", "$k-cert.pub" -Force -ErrorAction SilentlyContinue
    Write-LF $k (($d.privateKey.TrimEnd()) + "`n")
    Write-LF "$k-cert.pub" (($d.certKey.TrimEnd()) + "`n")
    # OpenSSH refuses a key others may read
    icacls $k /inheritance:r /grant:r "$($env:USERNAME):(F)" | Out-Null
    $script:SshOpts = @('-i', $k, '-o', "CertificateFile=$k-cert.pub", '-o', 'StrictHostKeyChecking=accept-new', '-o', 'IdentitiesOnly=yes')
    Write-Host "SSH: no key file at $KeyFile, so using Lightsail's short-lived access to $Instance (fetched now)." -ForegroundColor Yellow
}
# Make sure the AWS CLI is new enough and signed in; if the sign-in has expired, open the browser to sign in again.
function Get-CallerIdentity {
    $ErrorActionPreference = 'Continue'
    $out = & aws sts get-caller-identity --profile $AwsProfile --output json 2>$null
    if ($LASTEXITCODE -ne 0 -or -not $out) { return $null }
    return (($out | Out-String) | ConvertFrom-Json)
}

# Make sure the AWS CLI is new enough, signed in, and signed in to the right account.
# If the sign-in has expired, or is for another account, open the browser to sign in again.
function Ensure-AwsLogin {
    $ErrorActionPreference = 'Continue'   # Windows PowerShell would otherwise stop on any AWS CLI warning
    if ($SiteHost -match 'yourdomain') {
        throw "Set `$SiteHost (e.g. rally-tracker.co.uk) in your Lightsail settings ($LightsailSettings); it still holds the example value."
    }
    if ($AccountId -notmatch '^\d{12}$' -or $AccountId -eq '000000000000') {
        throw "Set `$AccountId in your Lightsail settings ($LightsailSettings) to the 12-digit ID of the AWS account the tracker belongs in."
    }
    if (-not (Get-Command aws -ErrorAction SilentlyContinue)) {
        throw "The AWS CLI is not installed. Get v2 from https://aws.amazon.com/cli/ and open a new PowerShell window."
    }
    $v = (& aws --version 2>&1 | Out-String)
    if ($v -match 'aws-cli/(\d+)\.(\d+)\.') {
        if ([int]$Matches[1] -lt 2 -or ([int]$Matches[1] -eq 2 -and [int]$Matches[2] -lt 32)) {
            throw "This AWS CLI is too old for 'aws login'. Install the latest v2 (2.32 or newer)."
        }
    }

    for ($try = 1; $try -le 2; $try++) {
        $id = Get-CallerIdentity
        if ($id -and $id.Account -eq $AccountId) {
            Write-Host "AWS: account $($id.Account) as $($id.Arn) (profile '$AwsProfile')" -ForegroundColor Green
            Find-Server
            Ensure-ServerAccess
            return
        }
        if ($try -eq 2) { break }
        if ($id) {
            Write-Host "Profile '$AwsProfile' is signed in to account $($id.Account), not $AccountId." -ForegroundColor Yellow
            Write-Host "In the browser, choose (or sign in to) a session for account $AccountId."
        } else {
            Write-Host "Not signed in to AWS with profile '$AwsProfile'. Opening the browser to sign in to account $AccountId ..."
        }
        & aws login --profile $AwsProfile --region $Region
    }
    if ($id) {
        throw "Still signed in to account $($id.Account), not $AccountId. Nothing was changed. Run 'aws login --profile $AwsProfile' and pick account $AccountId."
    }
    throw "AWS sign-in did not work. Nothing was changed. Try 'aws login --profile $AwsProfile' yourself."
}

# The server setup (nginx, certbot, site config). Used as the first-boot script by step 1, and run again by
# step 2 if first boot did not finish. Safe to run any number of times.
function Get-ServerSetup {
@"
#!/bin/bash
set -e
export DEBIAN_FRONTEND=noninteractive
# A new Ubuntu server runs its own updates at first boot; wait for them instead of failing on the apt lock.
for _ in `$(seq 1 120); do
  fuser /var/lib/dpkg/lock-frontend /var/lib/dpkg/lock /var/lib/apt/lists/lock >/dev/null 2>&1 || break
  echo 'waiting for apt to be free ...'; sleep 5
done
APT='apt-get -o DPkg::Lock::Timeout=600 -y'
`$APT update
`$APT install nginx certbot python3-certbot-nginx rsync
mkdir -p $WebRoot
[ -f $WebRoot/index.html ] || echo '<h1>Rally Tracker: server ready, app not deployed yet</h1>' > $WebRoot/index.html
chown -R ubuntu:www-data $WebRoot
if ! grep -q 'managed by Certbot' /etc/nginx/sites-available/rallytracker 2>/dev/null; then
cat > /etc/nginx/sites-available/rallytracker <<'NGX'
server {
    listen 80;
    listen [::]:80;
    server_name $SiteHost;
    root $WebRoot;
    index index.html;
    # old address: the app used to be in /rally/
    rewrite ^/rally/(.*)`$ /`$1 permanent; rewrite ^/rally`$ / permanent;
    location / { try_files `$uri `$uri/ =404; }
    # always check for new pages and settings, so updates show up straight away
    location = / { add_header Cache-Control "no-cache"; try_files /index.html =404; }
    location = /map/ { add_header Cache-Control "no-cache"; try_files /map/index.html =404; }
    location ~ \.html`$ { add_header Cache-Control "no-cache"; try_files `$uri =404; }
    location = /index.html      { add_header Cache-Control "no-cache"; }
    location = /js/setglobal.js { add_header Cache-Control "no-cache"; }
}
NGX
fi
ln -sf /etc/nginx/sites-available/rallytracker /etc/nginx/sites-enabled/rallytracker
rm -f /etc/nginx/sites-enabled/default
nginx -t
systemctl enable --now nginx
systemctl reload nginx
echo 'Server setup complete.'
"@
}

$SshOpts = @('-i', $KeyFile, '-o', 'StrictHostKeyChecking=accept-new')
