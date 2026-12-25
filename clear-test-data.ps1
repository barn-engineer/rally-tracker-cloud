# Clears the test data from RallyDash while it's still being developed: every car except the ones kept (car "1",
# the original tracker, by default) with everything belonging to them, and all registration codes, shares,
# subscriptions and payments.
#
#   powershell -ExecutionPolicy Bypass -File .\clear-test-data.ps1              (a dry run: shows what would go, changes nothing)
#   powershell -ExecutionPolicy Bypass -File .\clear-test-data.ps1 -Apply       (does it, after you type CLEAR)
#   ... -Keep "1","veh-..."      keep more cars        ... -Accounts      also remove every customer account (not admins)
#
# For each car that goes: its record, its controller's identity (AWS IoT thing and certificates: a phone registered
# as it must be cleared and registered again), its tracking points, and its logs, backups and name/services file.
# Kept: the cars kept and all their data (car "1"'s history, for a demo), the accounts (unless -Accounts; their
# saved card details and test switches are cleared), the layout library, prices and the uploaded apps.
# IoT things are only touched if named veh-... (the cars'): nothing else in the account (other projects) is.
# Before deleting, the records are saved to %USERPROFILE%\.rallydash\cleardown-<date>\.
param(
    [switch]$Apply,
    [string[]]$Keep = @("1"),
    [switch]$Accounts,
    [switch]$FindOrphans,        # also look through ALL tracking points for cars with no record (slow on a big table)
    [string]$AwsProfile = "rallytracker",
    [string]$Region = "eu-west-1",
    [string]$ExpectAccount = "781962120734",
    [string]$PoolName = "rallydash-accounts",
    [string]$PositionsTable = "rally_tracker"
)
$ErrorActionPreference = "Stop"
$errFile = Join-Path $env:TEMP "rallydash-aws-err.txt"
function Invoke-AwsCli([string[]]$a) {
    $ErrorActionPreference = "Continue"
    $out = & aws @a --profile $AwsProfile --region $Region --output json 2> $errFile
    if ($LASTEXITCODE -ne 0) { throw "aws $($a -join ' ') failed: $(Get-Content -Raw $errFile)" }
    return ($out -join "`n")
}
function Try-AwsCli([string[]]$a) {
    $ErrorActionPreference = "Continue"
    $out = & aws @a --profile $AwsProfile --region $Region --output json 2> $errFile
    if ($LASTEXITCODE -ne 0) { return $null }
    return ($out -join "`n")
}
$tmp = (New-Item -ItemType Directory -Force -Path (Join-Path $env:TEMP "rallydash-clear")).FullName
function JsonFile([string]$file, $obj) {
    $p = Join-Path $tmp $file
    [IO.File]::WriteAllText($p, ($obj | ConvertTo-Json -Depth 30 -Compress), (New-Object Text.UTF8Encoding $false))
    return "file://$p"
}
function Scan([string]$table, [string]$projection, $names) {
    $a = @("dynamodb", "scan", "--table-name", $table)
    if ($projection) { $a += @("--projection-expression", $projection) }
    if ($names) { $a += @("--expression-attribute-names", (JsonFile "names.json" $names)) }
    $r = Try-AwsCli $a
    if (-not $r) { return @() }
    return @(($r | ConvertFrom-Json).Items)
}
function Str($item, [string]$k) { if ($item.$k) { return [string]$item.$k.S } else { return "" } }

# ---------------------------------------------------------------- the right account
$acct = (Invoke-AwsCli @("sts", "get-caller-identity") | ConvertFrom-Json).Account
if ($acct -ne $ExpectAccount) { throw "Profile '$AwsProfile' is account $acct, not $ExpectAccount. Nothing changed." }
$bucket = "rallydash-logs-$acct"

# ---------------------------------------------------------------- what would go
Write-Host "Looking (account $acct; keeping car$(if ($Keep.Count -ne 1) { 's' }) $($Keep -join ', '))..."
Write-Host "  cars..."
$cars = Scan "RallyVehicles"
$goneCars = @($cars | Where-Object { $Keep -notcontains (Str $_ "vehicle_id") })
$goneIds = @($goneCars | ForEach-Object { Str $_ "vehicle_id" })

Write-Host "  controller identities..."
$things = @()
$tl = Try-AwsCli @("iot", "list-things")
if ($tl) {
    $things = @(($tl | ConvertFrom-Json).things | ForEach-Object { $_.thingName } |
                Where-Object { $_ -like "veh-*" -and $Keep -notcontains $_ })
}

# tracking points: asked for car by car (never the whole table: car "1"'s history may be big)
function CarPoints([string]$car, [switch]$Count) {
    $a = @("dynamodb", "query", "--table-name", $PositionsTable, "--key-condition-expression", "#c = :c",
           "--expression-attribute-names", (JsonFile "pn.json" @{ "#c" = "car_id" }),
           "--expression-attribute-values", (JsonFile "pv.json" @{ ":c" = @{ S = $car } }))
    if ($Count) { $a += @("--select", "COUNT") } else { $a += @("--projection-expression", "#c, gps_time") }
    $r = Try-AwsCli $a
    if (-not $r) { return $(if ($Count) { 0 } else { @() }) }
    $j = $r | ConvertFrom-Json
    if ($Count) { return [int]$j.Count } else { return @($j.Items) }
}
$pointCars = @($goneIds + $things | Where-Object { $_ } | Sort-Object -Unique)
if ($FindOrphans) {
    Write-Host "Looking through every tracking point for cars with no record (this can take a while)..."
    $seen = @(Scan $PositionsTable "#c" @{ "#c" = "car_id" } | ForEach-Object { Str $_ "car_id" } | Sort-Object -Unique)
    $pointCars = @($pointCars + ($seen | Where-Object { $Keep -notcontains $_ }) | Sort-Object -Unique)
}
Write-Host "  tracking points..."
$pointCounts = @{}
foreach ($c in $pointCars) { $pointCounts[$c] = CarPoints $c -Count }
$pointTotal = ($pointCounts.Values | Measure-Object -Sum).Sum

Write-Host "  codes, shares, subscriptions, payments..."
$codes = Scan "RallyRegistrations"
$shares = @(Scan "RallyShares" | Where-Object { $Keep -notcontains (Str $_ "vehicle_id") })
$subs = @(Scan "RallySubscriptions" | Where-Object { $Keep -notcontains (Str $_ "vehicle_id") })
$pays = Scan "RallyPayments"

Write-Host "  files..."
$s3count = @{}
foreach ($v in $goneIds) {
    $n = 0
    foreach ($pre in @("rallydash/$v/", "video/$v/", "backups/$v/", "cars/$v/")) {
        $r = Try-AwsCli @("s3api", "list-objects-v2", "--bucket", $bucket, "--prefix", $pre, "--query", 'length(Contents || `[]`)')
        if ($r -and $r.Trim() -match '^\d+$') { $n += [int]$r.Trim() }
    }
    $s3count[$v] = $n
}

$accts = @(Scan "RallyAccounts")
$goneUsers = @()
if ($Accounts) {
    $pools = (Invoke-AwsCli @("cognito-idp", "list-user-pools", "--max-results", "60") | ConvertFrom-Json).UserPools
    $poolId = ($pools | Where-Object { $_.Name -eq $PoolName } | Select-Object -First 1).Id
    if (-not $poolId) { throw "No user pool '$PoolName' in this account: nothing changed." }
    $admins = @((Invoke-AwsCli @("cognito-idp", "list-users-in-group", "--user-pool-id", $poolId, "--group-name", "admins") | ConvertFrom-Json).Users |
                ForEach-Object { $_.Username })
    $goneUsers = @((Invoke-AwsCli @("cognito-idp", "list-users", "--user-pool-id", $poolId) | ConvertFrom-Json).Users |
                   Where-Object { $admins -notcontains $_.Username })
}

Write-Host ""
Write-Host "Would go:" -ForegroundColor Cyan
Write-Host ("  Cars:                {0}" -f $goneCars.Count)
foreach ($c in $goneCars) {
    $v = Str $c "vehicle_id"
    Write-Host ("    {0,-24} {1,-40} {2,6} points, {3} files" -f (Str $c "name"), $v, [int]$pointCounts[$v], $s3count[$v])
}
foreach ($o in @($pointCars | Where-Object { $goneIds -notcontains $_ })) {
    Write-Host ("    (no car record)         {0,-40} {1,6} points" -f $o, [int]$pointCounts[$o])
}
Write-Host ("  Controller identities (IoT things veh-...): {0}" -f $things.Count)
Write-Host ("  Tracking points:     {0}{1}" -f [int]$pointTotal, $(if (-not $FindOrphans) { "   (of the cars above; -FindOrphans also finds points of cars with no record)" }))
Write-Host ("  Registration codes:  {0}" -f @($codes).Count)
Write-Host ("  Shares:              {0}" -f $shares.Count)
Write-Host ("  Subscriptions:       {0}" -f $subs.Count)
Write-Host ("  Payments:            {0}" -f @($pays).Count)
if ($Accounts) { Write-Host ("  Customer accounts:   {0} ({1})" -f $goneUsers.Count, (($goneUsers | ForEach-Object { ($_.Attributes | Where-Object { $_.Name -eq "email" }).Value }) -join ", ")) }
else { Write-Host  "  Customer accounts:   kept (their saved card details and test switches cleared)" }
Write-Host "Kept: car$(if ($Keep.Count -ne 1) { 's' }) $($Keep -join ', ') with all their data, the layout library, prices, uploaded apps." -ForegroundColor Green

if (-not $Apply) {
    Remove-Item -Recurse -Force $tmp
    Write-Host ""
    Write-Host "Nothing changed (a dry run). To clear it:  .\clear-test-data.ps1 -Apply" -ForegroundColor Yellow
    return
}
Write-Host ""
if ((Read-Host "This can't be undone. Type CLEAR to delete the above") -cne "CLEAR") { Write-Host "Nothing changed."; Remove-Item -Recurse -Force $tmp; return }

# ---------------------------------------------------------------- a copy of the records first
$save = Join-Path $env:USERPROFILE (".rallydash\cleardown-" + (Get-Date -Format "yyyyMMdd-HHmmss"))
New-Item -ItemType Directory -Force -Path $save | Out-Null
@{ cars = $goneCars; things = $things; codes = $codes; shares = $shares; subscriptions = $subs; payments = $pays; accounts = $accts
   users = $goneUsers; points_per_car = $pointCounts } |
    ConvertTo-Json -Depth 30 | Set-Content -Encoding utf8 (Join-Path $save "records.json")
Write-Host "Saved the records to $save"

# ---------------------------------------------------------------- controller identities
foreach ($t in $things) {
    $pr = Try-AwsCli @("iot", "list-thing-principals", "--thing-name", $t)
    foreach ($arn in @(if ($pr) { ($pr | ConvertFrom-Json).principals })) {
        $certId = $arn.Split("/")[-1]
        Invoke-AwsCli @("iot", "detach-thing-principal", "--thing-name", $t, "--principal", $arn) | Out-Null
        $pol = Try-AwsCli @("iot", "list-attached-policies", "--target", $arn)
        foreach ($p in @(if ($pol) { ($pol | ConvertFrom-Json).policies })) {
            Invoke-AwsCli @("iot", "detach-policy", "--policy-name", $p.policyName, "--target", $arn) | Out-Null
        }
        Invoke-AwsCli @("iot", "update-certificate", "--certificate-id", $certId, "--new-status", "INACTIVE") | Out-Null
        Invoke-AwsCli @("iot", "delete-certificate", "--certificate-id", $certId, "--force-delete") | Out-Null
    }
    Invoke-AwsCli @("iot", "delete-thing", "--thing-name", $t) | Out-Null
}
Write-Host "Controller identities removed: $($things.Count)"

# ---------------------------------------------------------------- files
foreach ($v in $goneIds) {
    foreach ($pre in @("rallydash/$v/", "video/$v/", "backups/$v/", "cars/$v/")) {
        $null = Try-AwsCli @("s3", "rm", "s3://$bucket/$pre", "--recursive")
    }
}
Write-Host "Files removed for $($goneIds.Count) cars"

# ---------------------------------------------------------------- rows, 25 at a time
function Remove-Rows([string]$table, $keys) {
    $keys = @($keys | Where-Object { $_ })              # nothing to remove: nothing to do
    for ($i = 0; $i -lt $keys.Count; $i += 25) {
        $batch = @{ $table = @($keys[$i..([Math]::Min($i + 24, $keys.Count - 1))] | ForEach-Object { @{ DeleteRequest = @{ Key = $_ } } }) }
        for ($try = 0; $try -lt 8; $try++) {
            $r = Invoke-AwsCli @("dynamodb", "batch-write-item", "--request-items", (JsonFile "batch.json" $batch)) | ConvertFrom-Json
            $left = $r.UnprocessedItems.$table
            if (-not $left) { break }
            $batch = @{ $table = @($left) }
            Start-Sleep -Milliseconds (200 * ($try + 1))
        }
        if ($keys.Count -gt 500 -and ($i / 25) % 40 -eq 0) { Write-Host ("  {0}: {1} of {2}" -f $table, [Math]::Min($i + 25, $keys.Count), $keys.Count) }
    }
}
$removed = 0
foreach ($c in $pointCars) {
    if (-not $pointCounts[$c]) { continue }
    Write-Host "  tracking points of ${c}: $($pointCounts[$c])"
    $keys = @(CarPoints $c | ForEach-Object { @{ car_id = $_.car_id; gps_time = $_.gps_time } })
    Remove-Rows $PositionsTable $keys
    $removed += $keys.Count
}
Write-Host "Tracking points removed: $removed"
Remove-Rows "RallyRegistrations" (@($codes) | ForEach-Object { @{ code_hash = $_.code_hash } })
Remove-Rows "RallyShares" ($shares | ForEach-Object { @{ viewer = $_.viewer; vehicle_id = $_.vehicle_id } })
Remove-Rows "RallySubscriptions" ($subs | ForEach-Object { @{ vehicle_id = $_.vehicle_id; service = $_.service } })
Remove-Rows "RallyPayments" (@($pays) | ForEach-Object { @{ owner = $_.owner; payment_id = $_.payment_id } })
Remove-Rows "RallyVehicles" ($goneCars | ForEach-Object { @{ vehicle_id = $_.vehicle_id } })
Write-Host "Codes, shares, subscriptions, payments and car records removed"

# ---------------------------------------------------------------- accounts
if ($Accounts) {
    foreach ($u in $goneUsers) {
        $sub = ($u.Attributes | Where-Object { $_.Name -eq "sub" }).Value
        Invoke-AwsCli @("cognito-idp", "admin-delete-user", "--user-pool-id", $poolId, "--username", $u.Username) | Out-Null
        if ($sub) { Remove-Rows "RallyAccounts" @(@{ sub = @{ S = $sub } }) }
    }
    Write-Host "Customer accounts removed: $($goneUsers.Count)"
}
foreach ($a in $accts) {
    if ($Accounts -and ($goneUsers | Where-Object { ($_.Attributes | Where-Object { $_.Name -eq "sub" }).Value -eq (Str $a "sub") })) { continue }
    $null = Try-AwsCli @("dynamodb", "update-item", "--table-name", "RallyAccounts", "--key", (JsonFile "akey.json" @{ sub = $a.sub }),
                         "--update-expression", "REMOVE card, billing_fail")
}
Remove-Item -Recurse -Force $tmp
Write-Host ""
Write-Host "Done. Phones registered as the removed cars: Settings > Apps > RallyDash Controller > Storage > Clear storage, then" -ForegroundColor Green
Write-Host "add the car on the account site, choose its services and register it with its new code." -ForegroundColor Green
