# Step 6 (Rally Tracker 3.37 and later): switch off the old public data addresses.
#
# Up to 3.36 the pages read the cars' data from four Lambda Function URLs with no sign-in: anyone who had an
# address could read every car. From 3.37 the data comes from the RallyDash data service, behind sign-in (and
# public links), so those addresses are no longer used. This removes them.
#
#  - It removes only the Function URLs (the public addresses). The functions themselves stay, unused, so nothing is
#    lost; delete them in the Lambda console later if you like.
#  - Run it only after 3.37 is deployed and you've checked the tracker works signed in.
#  - It lists what it found and asks before removing anything.
#
# Run in PowerShell from this folder:   .\6-remove-public-data-urls.ps1
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
. .\common.ps1
Ensure-AwsLogin

$names = @("get_location", "get_history", "get_sessions", "get_vehicles")
$found = @()
foreach ($n in $names) {
    if (Aws-Ok lambda get-function-url-config --function-name $n) {
        $u = (Aws-Json lambda get-function-url-config --function-name $n)
        $found += [pscustomobject]@{ Function = $n; Address = $u.FunctionUrl; Auth = $u.AuthType }
    }
}
# any other function with a public address (an older copy under another name), so nothing is missed
$all = (Aws-Json lambda list-functions).Functions
foreach ($f in $all) {
    if ($names -contains $f.FunctionName) { continue }
    if ($f.FunctionName -notmatch 'location|history|session|vehicle|rally') { continue }
    if (Aws-Ok lambda get-function-url-config --function-name $f.FunctionName) {
        $u = (Aws-Json lambda get-function-url-config --function-name $f.FunctionName)
        if ($u.AuthType -eq "NONE") { $found += [pscustomobject]@{ Function = $f.FunctionName; Address = $u.FunctionUrl; Auth = $u.AuthType } }
    }
}

if (-not $found) {
    Write-Host "No public data addresses found: nothing to do."
    exit 0
}
Write-Host "Public addresses found:"
$found | Format-Table -AutoSize | Out-String | Write-Host
Write-Host "Before removing them, check the tracker works signed in (Rally Tracker 3.37 deployed, setup-accounts.ps1 run)."
if ((Read-Host "Remove these public addresses? [y/N]") -notmatch '^[Yy]') { Write-Host "Nothing changed."; exit 0 }

foreach ($x in $found) {
    Aws-Json lambda delete-function-url-config --function-name $x.Function | Out-Null
    # the permissions that let anyone call it through the address
    foreach ($sid in @("FunctionURLAllowPublicAccess", "FunctionURLAllowInvokeAction", "url-public", "public-url", "url-invoke")) {
        if (Aws-Ok lambda remove-permission --function-name $x.Function --statement-id $sid) { }
    }
    Write-Host "Removed the public address of $($x.Function)"
}

Write-Host ""
Write-Host "Done. The old addresses now answer 403/404. The tracker's data is only reachable signed in, or by an account's public link."
Write-Host "Also worth a look: an old API Gateway 'test/get_history' (6a4tnzhrte) was the very first replay address. If it still"
Write-Host "exists in API Gateway, it's public too: delete it there."
