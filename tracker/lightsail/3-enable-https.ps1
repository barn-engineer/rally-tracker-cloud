# Step 3: get a free Let's Encrypt certificate and switch the site to https. Run once;
# the server renews the certificate by itself from then on.
# Run in PowerShell from this folder:   .\3-enable-https.ps1
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
. .\common.ps1
if (-not $Email -or $Email -match 'yourdomain') {
    throw "Set `$Email in your Lightsail settings ($LightsailSettings): Let's Encrypt sends certificate expiry warnings there."
}
Ensure-AwsLogin
$ip = Get-StaticIp

# Let's Encrypt checks the domain by connecting to it, so DNS must already point here.
Clear-DnsClientCache -ErrorAction SilentlyContinue
$resolved = (Resolve-DnsName $SiteHost -Type A -DnsOnly -ErrorAction SilentlyContinue |
             Where-Object { $_.Type -eq 'A' } | Select-Object -First 1).IPAddress
if ($resolved -ne $ip) {
    throw "$SiteHost resolves to '$resolved', not $ip. Create or fix the DNS A record, wait a few minutes, then run this again."
}

$remote = Join-Path $env:TEMP "rt-https.sh"
Write-LF $remote @"
set -e
# make sure the site answers to this name (it may have been set up under an earlier name)
sudo sed -i -E 's/^([[:space:]]*server_name)[[:space:]].*;/\1 $SiteHost;/' /etc/nginx/sites-available/rallytracker
sudo nginx -t
sudo systemctl reload nginx
sudo certbot --nginx --non-interactive --agree-tos -m '$Email' -d '$SiteHost' --redirect
sudo certbot renew --dry-run
systemctl list-timers certbot.timer --no-pager | head -3
rm -f /tmp/rt-https.sh
"@
& scp @SshOpts $remote "ubuntu@${ip}:/tmp/"
if ($LASTEXITCODE -ne 0) { throw "Copying to the server failed." }
& ssh @SshOpts "ubuntu@$ip" "bash /tmp/rt-https.sh"
if ($LASTEXITCODE -ne 0) { throw "certbot failed; the messages above say why (usually DNS or port 80)." }
Remove-Item $remote -ErrorAction SilentlyContinue

Write-Host ""
Write-Host "https is on: https://$SiteHost/" -ForegroundColor Green
Write-Host "Remember to add https://$SiteHost/* to your Google Maps API key's allowed websites."
