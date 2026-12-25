# Step 1: create the Lightsail instance with nginx, a static IP, the firewall and (optionally) DNS.
# Run in PowerShell from this folder:   .\1-create-lightsail.ps1
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
. .\common.ps1
Ensure-AwsLogin

# --- pick plan and image ---------------------------------------------------
if (-not $BundleId) {
    $BundleId = ((Aws-Json lightsail get-bundles).bundles |
        Where-Object { $_.isActive -and $_.ramSizeInGb -eq 0.5 -and
                       $_.supportedPlatforms -contains 'LINUX_UNIX' -and $_.bundleId -notmatch 'ipv6' } |
        Select-Object -First 1).bundleId
}
if (-not $BlueprintId) {
    $BlueprintId = ((Aws-Json lightsail get-blueprints).blueprints |
        Where-Object { $_.isActive -and $_.type -eq 'os' -and $_.blueprintId -match '^ubuntu_\d+_04$' } |
        Sort-Object blueprintId | Select-Object -Last 1).blueprintId
}
if (-not $BundleId)    { throw "Could not find the Nano plan; set `$BundleId in your Lightsail settings (%USERPROFILE%\.rallydash\lightsail-settings.ps1)." }
if (-not $BlueprintId) { throw "Could not find an Ubuntu LTS image; set `$BlueprintId in your Lightsail settings (%USERPROFILE%\.rallydash\lightsail-settings.ps1)." }
Write-Host "Plan: $BundleId   Image: $BlueprintId   Region: $Region"

# --- SSH key pair ----------------------------------------------------------
if (-not (Aws-Ok lightsail get-key-pair --key-pair-name $KeyName)) {
    Write-Host "Creating key pair $KeyName -> $KeyFile"
    New-Item -ItemType Directory -Force -Path (Split-Path $KeyFile) | Out-Null
    $key = (Aws-Json lightsail create-key-pair --key-pair-name $KeyName).privateKeyBase64
    Write-LF $KeyFile (($key.TrimEnd()) + "`n")
    # Windows ssh refuses a key file that other users can read
    icacls $KeyFile /inheritance:r /grant:r "$($env:USERNAME):(R)" | Out-Null
} elseif (-not (Test-Path $KeyFile)) {
    throw "Key pair $KeyName exists in Lightsail but $KeyFile is not on this PC. Copy it here, or change `$KeyName to make a new one."
}

# --- first-boot script: nginx + certbot + the site config (defined in your Lightsail settings (%USERPROFILE%\.rallydash\lightsail-settings.ps1)) ---
$userData = Get-ServerSetup
$udFile = Join-Path $env:TEMP "rallytracker-userdata.sh"
Write-LF $udFile $userData

# --- instance --------------------------------------------------------------
if (Aws-Ok lightsail get-instance --instance-name $Instance) {
    Write-Host "Instance $Instance already exists, leaving it as it is."
} else {
    Write-Host "Creating instance $Instance ..."
    Aws-Json lightsail create-instances --instance-names $Instance --availability-zone $AZ `
        --blueprint-id $BlueprintId --bundle-id $BundleId --key-pair-name $KeyName `
        --user-data "file://$udFile" | Out-Null
}
Remove-Item $udFile -ErrorAction SilentlyContinue

Write-Host -NoNewline "Waiting for it to start"
$state = ''
for ($n = 0; $n -lt 60; $n++) {
    $state = (Aws-Json lightsail get-instance-state --instance-name $Instance).state.name
    if ($state -eq 'running') { break }
    Write-Host -NoNewline "."; Start-Sleep 5
}
Write-Host " $state"
if ($state -ne 'running') { throw "The instance did not start in 5 minutes; check the Lightsail console." }

# --- static IP -------------------------------------------------------------
if (-not (Aws-Ok lightsail get-static-ip --static-ip-name $StaticIpName)) {
    Aws-Json lightsail allocate-static-ip --static-ip-name $StaticIpName | Out-Null
}
$sip = (Aws-Json lightsail get-static-ip --static-ip-name $StaticIpName).staticIp
if ($sip.attachedTo -ne $Instance) {
    Aws-Json lightsail attach-static-ip --static-ip-name $StaticIpName --instance-name $Instance | Out-Null
}
$ip = Get-StaticIp
Write-Host "Static IP: $ip"

# --- firewall: SSH, HTTP (needed for certificate renewal), HTTPS -----------
Open-Port 22 tcp; Open-Port 80 tcp; Open-Port 443 tcp     # adds to what is open; never closes the video ports
Write-Host "Firewall: TCP 22, 80, 443 open"

# --- DNS -------------------------------------------------------------------
if ($HostedZoneId) {
    $dnsFile = Join-Path $env:TEMP "rallytracker-dns.json"
    Write-LF $dnsFile (@{ Changes = @(@{ Action = 'UPSERT'; ResourceRecordSet = @{
        Name = $SiteHost; Type = 'A'; TTL = 300; ResourceRecords = @(@{ Value = $ip }) } }) } | ConvertTo-Json -Depth 6)
    Aws-Json route53 change-resource-record-sets --hosted-zone-id $HostedZoneId --change-batch "file://$dnsFile" | Out-Null
    Remove-Item $dnsFile -ErrorAction SilentlyContinue
    Write-Host "Route 53: $SiteHost -> $ip"
} else {
    Write-Host ""
    Write-Host ">>> Now create this DNS record at your DNS provider:   $SiteHost   A   $ip" -ForegroundColor Yellow
}

Write-Host ""
Write-Host "Done. nginx finishes installing over the next few minutes."
Write-Host "Next:  .\2-deploy-app.ps1 C:\path\to\rallytracker"
