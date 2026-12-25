# Gives a car that has NO owner to an account: only for cars made before accounts existed (car "1", the original
# tracker, or ones from new-vehicle.ps1). A car that already has an owner is refused: its tracking belongs to that
# owner, and moving it would hand someone else its history. Customers' cars can't be moved by anyone.
#
#   powershell -ExecutionPolicy Bypass -File .\claim-unowned-car.ps1 -VehicleId 1 -Email you@example.com
param(
    [Parameter(Mandatory = $true)][string]$VehicleId,
    [Parameter(Mandatory = $true)][string]$Email,
    [string]$AwsProfile = "rallytracker",
    [string]$Region = "eu-west-1",
    [string]$ExpectAccount = "781962120734",
    [string]$PoolName = "rallydash-accounts",
    [string]$VehiclesTable = "RallyVehicles",
    [string]$AccountsTable = "RallyAccounts"
)
$ErrorActionPreference = "Stop"
$errFile = Join-Path $env:TEMP "rallydash-aws-err.txt"
function Invoke-AwsCli([string[]]$a) {
    $ErrorActionPreference = "Continue"
    $out = & aws @a --profile $AwsProfile --region $Region --output json 2> $errFile
    if ($LASTEXITCODE -ne 0) { throw "aws $($a -join ' ') failed: $(Get-Content -Raw $errFile)" }
    return ($out -join "`n")
}
function JsonFile([string]$name, $obj) {
    $p = Join-Path $env:TEMP $name
    [IO.File]::WriteAllText($p, ($obj | ConvertTo-Json -Depth 10 -Compress), (New-Object Text.UTF8Encoding $false))
    return "file://$p"
}

$acct = (Invoke-AwsCli @("sts", "get-caller-identity") | ConvertFrom-Json).Account
if ($acct -ne $ExpectAccount) { throw "Profile '$AwsProfile' is account $acct, not $ExpectAccount." }

$car = (Invoke-AwsCli @("dynamodb", "get-item", "--table-name", $VehiclesTable, "--key", (JsonFile "k.json" @{ vehicle_id = @{ S = $VehicleId } })) | ConvertFrom-Json).Item
if (-not $car) { throw "No car '$VehicleId'." }
if ($car.owner.S) { throw "'$($car.name.S)' already has an owner. A car with an owner can't be moved: its tracking is theirs." }

# the account, by email
$pools = (Invoke-AwsCli @("cognito-idp", "list-user-pools", "--max-results", "60") | ConvertFrom-Json).UserPools
$poolId = ($pools | Where-Object { $_.Name -eq $PoolName } | Select-Object -First 1).Id
$u = Invoke-AwsCli @("cognito-idp", "admin-get-user", "--user-pool-id", $poolId, "--username", $Email) | ConvertFrom-Json
$sub = ($u.UserAttributes | Where-Object { $_.Name -eq "sub" }).Value
$a = (Invoke-AwsCli @("dynamodb", "get-item", "--table-name", $AccountsTable, "--key", (JsonFile "k.json" @{ sub = @{ S = $sub } })) | ConvertFrom-Json).Item
if (-not $a -or $a.status.S -ne "approved") { throw "$Email isn't an approved account yet: approve it on the Admin page first." }
$groups = (Invoke-AwsCli @("cognito-idp", "admin-list-groups-for-user", "--user-pool-id", $poolId, "--username", $Email) | ConvertFrom-Json).Groups
if ($groups | Where-Object { $_.GroupName -eq "admins" }) { throw "$Email is the company admin account: give the car to an ordinary account." }

Write-Host "Give '$($car.name.S)' ($VehicleId), which has no owner, to $Email? Its tracking history goes with it."
if ((Read-Host "[y/N]") -notmatch '^[Yy]') { Write-Host "Nothing changed."; exit 0 }
Invoke-AwsCli @("dynamodb", "update-item", "--table-name", $VehiclesTable, "--key", (JsonFile "k.json" @{ vehicle_id = @{ S = $VehicleId } }),
      "--update-expression", "SET #o = :o, claimed = :t", "--condition-expression", "attribute_not_exists(#o)",
      "--expression-attribute-names", (JsonFile "n.json" @{ "#o" = "owner" }),
      "--expression-attribute-values", (JsonFile "v.json" @{ ":o" = @{ S = $sub }; ":t" = @{ S = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ") } })) | Out-Null
Write-Host "Done: '$($car.name.S)' belongs to $Email." -ForegroundColor Green
