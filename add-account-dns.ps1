# Points account.rally-tracker.co.uk at the account site's CloudFront, in Route 53. Only needed when the domain's
# hosted zone is in another AWS account (setup-accounts.ps1 does it itself when it's in the same one).
#   powershell -ExecutionPolicy Bypass -File .\add-account-dns.ps1 -ZoneProfile <profile of the zone's account>
param(
    [string]$ZoneProfile = "rallytracker",
    [string]$SiteProfile = "rallytracker",
    [string]$Domain = "account.rally-tracker.co.uk",
    [string]$Zone = "rally-tracker.co.uk"
)
$ErrorActionPreference = "Stop"

$dists = (aws cloudfront list-distributions --profile $SiteProfile --output json | ConvertFrom-Json).DistributionList.Items
$cf = ($dists | Where-Object { $_.Comment -eq "rallydash-account" } | Select-Object -First 1).DomainName
if (-not $cf) { throw "No 'rallydash-account' CloudFront distribution in profile ${SiteProfile}: has setup-accounts.ps1 got that far?" }
Write-Host "CloudFront: $cf"

$zones = (aws route53 list-hosted-zones-by-name --dns-name "$Zone." --profile $ZoneProfile --output json | ConvertFrom-Json).HostedZones
$zoneId = ($zones | Where-Object { $_.Name -eq "$Zone." -and -not $_.Config.PrivateZone } | Select-Object -First 1).Id
if (-not $zoneId) { throw "No public hosted zone $Zone in profile ${ZoneProfile}" }

# A and AAAA aliases to CloudFront (Z2FDTNDATAQYW2 is CloudFront's fixed zone ID)
$changes = foreach ($type in "A", "AAAA") {
    @{ Action = "UPSERT"; ResourceRecordSet = @{ Name = $Domain; Type = $type
        AliasTarget = @{ HostedZoneId = "Z2FDTNDATAQYW2"; DNSName = $cf; EvaluateTargetHealth = $false } } }
}
$file = Join-Path $env:TEMP "account-dns.json"
[IO.File]::WriteAllText($file, (@{ Changes = @($changes) } | ConvertTo-Json -Depth 10), (New-Object Text.UTF8Encoding $false))
aws route53 change-resource-record-sets --hosted-zone-id $zoneId --change-batch "file://$file" --profile $ZoneProfile --output json
if ($LASTEXITCODE -ne 0) { throw "Route 53 refused the change" }
Remove-Item $file
Write-Host "Done: $Domain -> $cf (live within a minute or two)"
