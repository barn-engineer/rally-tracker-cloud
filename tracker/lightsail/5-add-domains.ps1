# Step 5 (cloud 1.40.0): more domains for the Rally Tracker, sent on to it. Each one (and its www.) gets:
#   - a DNS A record in Route 53 pointing at the Lightsail server's static IP,
#   - https with a free Let's Encrypt certificate, as for the main site (one certificate for all of them,
#     renewed by the server by itself, like the main one),
#   - a permanent redirect to https://<your site>/..., keeping the page's path (rally-dash.co.uk/about/ goes to
#     rally-tracker.co.uk/about/).
# Safe to run again (with more domains, or to repair). Run in PowerShell from this folder:
#   .\5-add-domains.ps1                                   the domains in your settings ($RedirectDomains)
#   .\5-add-domains.ps1 rally-dash.co.uk,rallydash.co.uk  these ones
# Options:
#   -DnsProfile other    the domains' Route 53 hosted zones are in another AWS account: that account's CLI profile
#   -NoWww               not the www. names
#   -Force               replace an existing A or CNAME record that points somewhere else (shown first)
param(
    [string[]]$Domains,
    [string]$DnsProfile,
    [switch]$NoWww,
    [switch]$Force
)
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
. .\common.ps1
if (-not $Domains -or $Domains.Count -eq 0) { $Domains = $RedirectDomains }
if (-not $Domains -or $Domains.Count -eq 0) {
    throw "Which domains? Give them (.\5-add-domains.ps1 rally-dash.co.uk,rallydash.co.uk) or set `$RedirectDomains in $LightsailSettings."
}
$Domains = @($Domains | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim().ToLower().TrimEnd('.') } | Where-Object { $_ })
foreach ($d in $Domains) {
    if ($d -notmatch '^[a-z0-9-]+(\.[a-z0-9-]+)+$') { throw "'$d' isn't a domain name." }
    if ($d -eq $SiteHost.ToLower()) { throw "$d is the site itself ($SiteHost): nothing to redirect." }
}
# The server's Let's Encrypt account (made for the main site by 3-enable-https.ps1) is used again, so $Email is only
# needed on a server that has none yet.
$mail = if ($Email -and $Email -notmatch 'yourdomain') { "-m '$Email'" } else { "" }
if (-not $DnsProfile) { $DnsProfile = $AwsProfile }

Ensure-AwsLogin
$ip = Get-StaticIp
Write-Host "Server: $Instance at $ip; the domains will go to https://$SiteHost/" -ForegroundColor Cyan

# ---- Route 53, maybe in another account ----
function R53-Json {
    $ErrorActionPreference = 'Continue'
    $errFile = [IO.Path]::GetTempFileName()
    $out = & aws route53 @args --profile $DnsProfile --output json 2>$errFile
    $code = $LASTEXITCODE
    $err = Get-Content $errFile -Raw -ErrorAction SilentlyContinue
    Remove-Item $errFile -ErrorAction SilentlyContinue
    if ($code -ne 0) { throw "aws route53 $($args -join ' ') failed:`n$err" }
    if ($out) { ($out | Out-String) | ConvertFrom-Json }
}
if ($DnsProfile -ne $AwsProfile) {
    $ErrorActionPreference = 'Continue'
    & aws sts get-caller-identity --profile $DnsProfile --output json 2>$null | Out-Null
    if ($LASTEXITCODE -ne 0) {
        Write-Host "Signing in to the DNS account (profile '$DnsProfile') ..."
        & aws login --profile $DnsProfile --region $Region
    }
    $ErrorActionPreference = 'Stop'
}

$hosts = @()
foreach ($d in $Domains) {
    $zones = @((R53-Json list-hosted-zones-by-name --dns-name $d --max-items 1).HostedZones | Where-Object { $_.Name -eq "$d." })
    if ($zones.Count -eq 0) {
        throw "No Route 53 hosted zone for $d in profile '$DnsProfile'. If it's in another AWS account, run again with -DnsProfile <that account's profile>."
    }
    $zone = $zones[0].Id -replace '^/hostedzone/', ''
    $names = @($d); if (-not $NoWww) { $names += "www.$d" }
    $existing = @((R53-Json list-resource-record-sets --hosted-zone-id $zone).ResourceRecordSets)
    $changes = @()
    foreach ($n in $names) {
        $have = @($existing | Where-Object { $_.Name -eq "$n." -and ($_.Type -eq 'A' -or $_.Type -eq 'CNAME') })
        $same = $have | Where-Object { $_.Type -eq 'A' -and -not $_.AliasTarget -and @($_.ResourceRecords).Count -eq 1 -and $_.ResourceRecords[0].Value -eq $ip }
        if ($same) { Write-Host "  $n already points at $ip"; $hosts += $n; continue }
        if ($have.Count -gt 0) {
            $what = ($have | ForEach-Object { if ($_.AliasTarget) { "$($_.Type) alias to $($_.AliasTarget.DNSName)" } else { "$($_.Type) $((@($_.ResourceRecords) | ForEach-Object { $_.Value }) -join ', ')" } }) -join '; '
            if (-not $Force) {
                throw "$n already has a DNS record ($what). Nothing was changed. Run again with -Force to point it at the Rally Tracker instead (or -NoWww to leave the www. names)."
            }
            Write-Host "  $n : replacing $what" -ForegroundColor Yellow
        }
        # a CNAME, or an alias A, is deleted and the A record created; an ordinary A record is updated in place
        $gone = @($have | Where-Object { $_.Type -eq 'CNAME' -or $_.AliasTarget })
        foreach ($h in $gone) { $changes += @{ Action = 'DELETE'; ResourceRecordSet = $h } }
        $plainA = @($have | Where-Object { $_.Type -eq 'A' -and -not $_.AliasTarget }).Count -gt 0
        $act = if ($gone.Count -gt 0 -and -not $plainA) { 'CREATE' } else { 'UPSERT' }
        $changes += @{ Action = $act; ResourceRecordSet = @{ Name = $n; Type = 'A'; TTL = 300; ResourceRecords = @(@{ Value = $ip }) } }
        $hosts += $n
    }
    if ($changes.Count -gt 0) {
        $f = Join-Path $env:TEMP "rt-dns.json"
        Write-LF $f (@{ Comment = "Rally Tracker redirect (5-add-domains.ps1)"; Changes = $changes } | ConvertTo-Json -Depth 8)
        R53-Json change-resource-record-sets --hosted-zone-id $zone --change-batch "file://$f" | Out-Null
        Remove-Item $f -ErrorAction SilentlyContinue
        Write-Host "  DNS for $d set: $(($names) -join ', ') -> $ip" -ForegroundColor Green
    }
}

# ---- wait for the names to resolve (Let's Encrypt checks them by connecting) ----
Write-Host "Waiting for DNS (usually a minute or two) ..."
$deadline = (Get-Date).AddMinutes(10)
foreach ($n in $hosts) {
    while ($true) {
        $r = $null
        foreach ($srv in @('1.1.1.1', '8.8.8.8')) {
            $r = (Resolve-DnsName $n -Type A -DnsOnly -Server $srv -ErrorAction SilentlyContinue | Where-Object { $_.Type -eq 'A' } | Select-Object -First 1).IPAddress
            if ($r) { break }
        }
        if ($r -eq $ip) { Write-Host "  $n -> $ip"; break }
        if ((Get-Date) -gt $deadline) { throw "$n still resolves to '$r', not $ip, after 10 minutes. The DNS change is made: run this again in a while." }
        Start-Sleep -Seconds 10
    }
}

# ---- the server: a redirect for these names, then the certificate ----
$list = $hosts -join ' '
$dArgs = ($hosts | ForEach-Object { "-d '$_'" }) -join ' '
$remote = Join-Path $env:TEMP "rt-domains.sh"
Write-LF $remote @"
set -e
if [ -z "$mail" ] && ! sudo sh -c 'ls /etc/letsencrypt/accounts/*/directory/*/regr.json' >/dev/null 2>&1; then
  echo "This server has no Let's Encrypt account yet: set \`$Email in $LightsailSettings, or run 3-enable-https.ps1 first." >&2
  exit 1
fi
# These names go to https://$SiteHost/..., keeping the path. Written plain each time; certbot then puts the
# certificate (new or kept) back in. The location (not a server-wide return) leaves Let's Encrypt's checks
# (certbot's own /.well-known/acme-challenge/ location) working, now and at every renewal.
sudo tee /etc/nginx/sites-available/rallytracker-redirects >/dev/null <<'NGX'
server {
    listen 80;
    listen [::]:80;
    server_name $list;
    location / { return 301 https://$SiteHost`$request_uri; }
}
NGX
sudo ln -sf /etc/nginx/sites-available/rallytracker-redirects /etc/nginx/sites-enabled/rallytracker-redirects
sudo nginx -t
sudo systemctl reload nginx
sudo certbot --nginx --non-interactive --agree-tos $mail --cert-name rallytracker-redirects --keep-until-expiring --expand $dArgs
sudo nginx -t
sudo systemctl reload nginx
sudo certbot certificates --cert-name rallytracker-redirects 2>/dev/null | grep -E 'Domains|Expiry' || true
rm -f /tmp/rt-domains.sh
"@
& scp @SshOpts $remote "ubuntu@${ip}:/tmp/"
if ($LASTEXITCODE -ne 0) { throw "Copying to the server failed." }
& ssh @SshOpts "ubuntu@$ip" "bash /tmp/rt-domains.sh"
if ($LASTEXITCODE -ne 0) { throw "The server setup failed; the messages above say why (usually DNS not there yet, or port 80)." }
Remove-Item $remote -ErrorAction SilentlyContinue

# ---- check each one, http and https ----
Write-Host ""
$bad = 0
foreach ($n in $hosts) {
    foreach ($scheme in @('https', 'http')) {
        $r = (& curl.exe -s -o NUL -w "%{http_code} %{redirect_url}" "${scheme}://$n/about/" 2>$null | Out-String).Trim()
        if ($r -eq "301 https://$SiteHost/about/") { Write-Host "  ok    ${scheme}://$n/about/ -> https://$SiteHost/about/" -ForegroundColor Green }
        else { Write-Host "  FAIL  ${scheme}://$n/about/ answered '$r'" -ForegroundColor Red; $bad++ }
    }
}
if ($bad) { throw "$bad check(s) failed (see above)." }
Write-Host ""
Write-Host "Done: $(($hosts) -join ', ') now go to https://$SiteHost/. The certificate renews by itself." -ForegroundColor Green
