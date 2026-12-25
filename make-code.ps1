# For testing, or for cars you set up yourself: makes a registration code without the account site. In PowerShell, in the rallydash-cloud folder:
#   powershell -ExecutionPolicy Bypass -File .\make-code.ps1 -Name "Mini R56"
#   powershell -ExecutionPolicy Bypass -File .\make-code.ps1 -VehicleId veh-...     (a replacement controller)
# Prints a code (single use, 7 days) to type into the controller's setup on the laptop.
param(
    [string]$Name = "",
    [string]$VehicleId = "",
    [string]$AwsProfile = "rallytracker",
    [string]$Region = "eu-west-1",
    [string]$FunctionName = "rallydash-registration"
)
$ErrorActionPreference = "Stop"
if (-not $Name -and -not $VehicleId) { throw "Give -Name ""the car's name"" (or -VehicleId for a replacement controller)" }
$req = @{ action = "issue"; created_by = "make-code.ps1 ($env:USERNAME)" }
if ($Name) { $req.name = $Name }
if ($VehicleId) { $req.vehicle_id = $VehicleId }
$in = Join-Path $env:TEMP "rallydash-code-in.json"
$out = Join-Path $env:TEMP "rallydash-code-out.json"
Set-Content -Encoding ascii -Path $in -Value ($req | ConvertTo-Json)
& aws lambda invoke --function-name $FunctionName --cli-binary-format raw-in-base64-out --payload "file://$in" $out `
    --profile $AwsProfile --region $Region | Out-Null
if ($LASTEXITCODE -ne 0) { throw "Couldn't reach the function ${FunctionName}: has setup-registration.ps1 been run?" }
$r = Get-Content -Raw $out | ConvertFrom-Json
Remove-Item -Force $in, $out
if (-not $r.ok) { throw $r.message }
Write-Host ""
Write-Host "  Registration code for $($r.vehicle_name):  $($r.code)"
Write-Host "  Single use, until $($r.expires)."
Write-Host ""
Write-Host "Type it into the controller's setup (step 1) on the laptop, or Settings > AWS tracker > Settings > Register."
