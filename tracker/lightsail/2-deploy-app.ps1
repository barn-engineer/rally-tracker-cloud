# Step 2: copy the Rally Tracker web app to the server. Run it again whenever you update the app.
# Usage:   .\2-deploy-app.ps1      (this version's tracker\app), or  .\2-deploy-app.ps1 C:\path\to\rallytracker
# Normally run by rallydash-cloud's deploy.ps1.
param([string]$Src = (Join-Path $PSScriptRoot "..\app"))    # this version's Rally Tracker, next to these scripts
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
. .\common.ps1

$Src = (Resolve-Path $Src).Path.TrimEnd('\', '/')     # a trailing \ would break the quoting for tar
# The whole app, not an update zip: the server copy is replaced to match this folder exactly.
$need = 'index.html', 'map\index.html', 'css', 'js\setglobal.js', 'js\map.js', 'js\gauges.js', 'js\ui.js'
$missing = $need | Where-Object { -not (Test-Path (Join-Path $Src $_)) }
if ($missing) {
    throw "$Src is not the complete app: missing $($missing -join ', '). Give the full rallytracker folder (with css\ and all of js\), not an update zip."
}

# Without video there is no location server, so poll mode must be on.
$sg = "$Src\js\setglobal.js"
if ((Test-Path $sg) -and -not (Select-String -Path $sg -Pattern "live_source[^=]*=\s*['""]poll" -Quiet)) {
    Write-Host "Warning: js\setglobal.js does not set live_source = 'poll'. With no location server the map will not get live data." -ForegroundColor Yellow
    if ((Read-Host "Deploy anyway? [y/N]") -notmatch '^[Yy]') { exit 1 }
}

# 3.37 and later: the sign-in needs the tracker's sign-in client ID (from rallydash-cloud's setup-accounts.ps1)
if ((Test-Path $sg) -and (Select-String -Path $sg -Pattern 'rd_api_base' -Quiet)) {
    foreach ($f in 'js\auth.js', 'js\rdauth.js') {
        if (-not (Test-Path (Join-Path $Src $f))) { throw "$Src is missing $f (Rally Tracker 3.37): expand the whole update zip into it." }
    }
    if (Select-String -Path $sg -Pattern 'REPLACED-BY-SETUP' -Quiet) {
        throw "js\setglobal.js has no sign-in client ID yet: deploy with rallydash-cloud's deploy.ps1, which fills it in."
    }
}

Ensure-AwsLogin
$ip = Get-StaticIp
$target = "ubuntu@$ip"

# Pack the app with Windows' own tar (not Git's), leaving out things that don't belong on the web server.
$tgz = Join-Path $env:TEMP "rt-app.tgz"
Remove-Item $tgz -ErrorAction SilentlyContinue
& "$env:SystemRoot\System32\tar.exe" -czf $tgz --exclude=.git --exclude=node_modules --exclude=*.zip `
    --exclude=lambda --exclude=tools --exclude=camstream --exclude=*.md -C $Src .
if ($LASTEXITCODE -ne 0) { throw "Packing the app failed." }

$setup = Join-Path $env:TEMP "rt-setup.sh"
Write-LF $setup (Get-ServerSetup)
$remote = Join-Path $env:TEMP "rt-deploy.sh"
# 3.38: browsers must always check the pages for a new version (the site's address "/" and every .html, not only
# /index.html), or an update can look as if it hasn't happened. Added once to the server's settings; if nginx
# refuses the change, the old settings are put back.
$pagesNoCache = @'
f=/etc/nginx/sites-available/rallytracker
if [ -f "$f" ] && ! grep -q 'location = / {' "$f"; then
  sudo cp "$f" "$f.bak-cache"
  sudo sed -i '/location = \/index.html/i\    location = / { add_header Cache-Control "no-cache"; try_files /index.html =404; }\n    location ~ \\.html$ { add_header Cache-Control "no-cache"; try_files $uri =404; }' "$f"
  if sudo nginx -t 2>/dev/null; then sudo systemctl reload nginx; echo 'Pages are now always checked for updates.'
  else sudo cp "$f.bak-cache" "$f"; echo 'Page cache setting not applied (nginx refused it); left as it was.'; fi
fi
# 1.41.0: the map's own address, /map/ (a folder, so not caught by the .html rule)
if [ -f "$f" ] && grep -q 'location = /index.html' "$f" && ! grep -q 'location = /map/ {' "$f"; then
  sudo cp "$f" "$f.bak-map"
  sudo sed -i '/location = \/index.html/i\    location = /map/ { add_header Cache-Control "no-cache"; try_files /map/index.html =404; }' "$f"
  if sudo nginx -t 2>/dev/null; then sudo systemctl reload nginx; echo 'The map (/map/) is always checked for updates.'
  else sudo cp "$f.bak-map" "$f"; echo 'Map cache setting not applied (nginx refused it); left as it was.'; fi
fi

'@
Write-LF $remote ($pagesNoCache.Replace("`r", "") + "`n" + @"
set -e
echo 'Waiting for first-boot setup to finish ...'
cloud-init status --wait >/dev/null || true
if ! command -v nginx >/dev/null || [ ! -f /etc/nginx/sites-available/rallytracker ]; then
  echo 'First-boot setup did not finish; running it now ...'
  sudo bash /tmp/rt-setup.sh
fi
tmp=`$(mktemp -d)
tar -xzf /tmp/rt-app.tgz -C `$tmp
sudo rsync -a --delete `$tmp/ $WebRoot/      # --delete also takes away anything left from before (e.g. README.md)
sudo chown -R ubuntu:www-data $WebRoot
sudo find $WebRoot -type d -exec chmod 755 {} +
sudo find $WebRoot -type f -exec chmod 644 {} +
rm -rf `$tmp /tmp/rt-app.tgz /tmp/rt-deploy.sh /tmp/rt-setup.sh
echo 'Files in place.'
"@)

Write-Host "Copying the app to $ip ..."
& scp @SshOpts $tgz $remote $setup "${target}:/tmp/"
if ($LASTEXITCODE -ne 0) { throw "Copying to the server failed (is the instance running, and port 22 open?)." }
# The empty line is for Windows' own ssh (7.7): run with no window to read from, it never closes after the last line.
# ssh's -n doesn't cure it (1.47.3).
'' | & ssh @SshOpts $target "bash /tmp/rt-deploy.sh"
if ($LASTEXITCODE -ne 0) { throw "Installing the files on the server failed." }
Remove-Item $tgz, $remote, $setup -ErrorAction SilentlyContinue

Write-Host ""
Write-Host "Deployed. Check http://$SiteHost/  (or http://$ip/ until DNS is set up)."
Write-Host "Next, once $SiteHost points at ${ip}:  .\3-enable-https.ps1"
