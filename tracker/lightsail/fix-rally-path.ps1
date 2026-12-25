# One-off: make the old address (rally-tracker.co.uk/rally/...) redirect to the app, which is now at the top
# of the site. Safe to run more than once. Run in PowerShell from this folder:   .\fix-rally-path.ps1
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
. .\common.ps1
Ensure-AwsLogin
$ip = Get-StaticIp

$remote = Join-Path $env:TEMP "rt-fixpath.sh"
Write-LF $remote @'
set -e
F=/etc/nginx/sites-available/rallytracker
if ! grep -q 'rewrite \^/rally' "$F"; then
  sudo sed -i -E '/^[[:space:]]*index index\.html;/a\    # old address: the app used to be in /rally/\n    rewrite ^/rally/(.*)$ /$1 permanent; rewrite ^/rally$ / permanent;' "$F"
fi
sudo nginx -t
sudo systemctl reload nginx
rm -f /tmp/rt-fixpath.sh
echo 'Redirect from /rally/ is on.'
'@
& scp @SshOpts $remote "ubuntu@${ip}:/tmp/"
if ($LASTEXITCODE -ne 0) { throw "Copying to the server failed." }
& ssh @SshOpts "ubuntu@$ip" "bash /tmp/rt-fixpath.sh"
if ($LASTEXITCODE -ne 0) { throw "Changing the nginx settings failed; the messages above say why." }
Remove-Item $remote -ErrorAction SilentlyContinue
Write-Host "Done: https://$SiteHost/rally/ now goes to https://$SiteHost/" -ForegroundColor Green
