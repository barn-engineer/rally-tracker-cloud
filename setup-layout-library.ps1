# Lets RallyDash cars use the shared dashboard layout library and event (stage list) library in S3, and back up
# their own setup there (so a replacement phone can take a car's setup over). Run once, in PowerShell, after setup-log-upload.ps1:
#   powershell -ExecutionPolicy Bypass -File .\setup-layout-library.ps1
# (or with -AwsProfile / -Region / -Name if yours differ).
#
# It adds one inline policy, "layouts", to the rallydash-logs role (the role every car's certificate swaps for
# short-lived keys). Cars may then list, read, add and remove files under layouts/ and events/ in the log bucket, and read and
# write their own folder backups/<their thing name>/ (AWS fills in the thing name from the car's certificate, so
# no car can touch another's backup), and read their own name as set on the account site, cars/<their thing name>/
# (read only: the account site writes it), except cars/<their thing name>/controller.json, where the controller
# says its address on the car's Wi-Fi (shown to the owner on the account site). They may read the apps in the APK
# bucket (apks/, which the account site's Admin page uploads), to pass them to the car's tablets and camera.
# They still can't read anyone's logs.
param(
    [string]$AwsProfile = "rallytracker",
    [string]$Region = "eu-west-1",
    [string]$Name = "rallydash-logs"
)
$ErrorActionPreference = "Continue"

function Invoke-AwsCli([string[]]$cmd) {
    $err = [System.IO.Path]::GetTempFileName()
    $out = & aws.exe @cmd --profile $AwsProfile 2> $err
    $code = $LASTEXITCODE
    $msg = Get-Content $err -Raw
    Remove-Item $err -ErrorAction SilentlyContinue
    if ($code -ne 0) { throw "aws $($cmd -join ' ') failed: $msg" }
    return $out
}

$acct = Invoke-AwsCli @("sts", "get-caller-identity", "--query", "Account", "--output", "text")
$bucket = "$Name-$acct"
$apkBucket = "rallydash-apks-$acct"
Write-Host "Account $acct, bucket $bucket, role $Name"

$tmp = New-Item -ItemType Directory -Force -Path (Join-Path $env:TEMP "rallydash-setup")
# single quotes: ${credentials-iot:ThingName} is for AWS to fill in, not PowerShell
$policy = @'
{"Version":"2012-10-17","Statement":[
 {"Effect":"Allow","Action":["s3:GetObject","s3:PutObject","s3:DeleteObject"],"Resource":"arn:aws:s3:::BUCKET/layouts/*"},
 {"Effect":"Allow","Action":["s3:GetObject","s3:PutObject","s3:DeleteObject"],"Resource":"arn:aws:s3:::BUCKET/events/*"},
 {"Effect":"Allow","Action":["s3:GetObject","s3:PutObject"],"Resource":"arn:aws:s3:::BUCKET/backups/${credentials-iot:ThingName}/*"},
 {"Effect":"Allow","Action":"s3:GetObject","Resource":"arn:aws:s3:::BUCKET/cars/${credentials-iot:ThingName}/*"},
 {"Effect":"Allow","Action":"s3:PutObject","Resource":"arn:aws:s3:::BUCKET/cars/${credentials-iot:ThingName}/controller.json"},
 {"Effect":"Allow","Action":"s3:GetObject","Resource":"arn:aws:s3:::APKBUCKET/apks/*"},
 {"Effect":"Allow","Action":"s3:ListBucket","Resource":"arn:aws:s3:::BUCKET","Condition":{"StringLike":{"s3:prefix":["layouts/*","events/*","backups/${credentials-iot:ThingName}/*"]}}}
]}
'@
$policy = $policy.Replace("APKBUCKET", $apkBucket).Replace("BUCKET", $bucket)
$file = Join-Path $tmp "layouts.json"
$policy | Set-Content -Encoding ascii $file
Invoke-AwsCli @("iam", "put-role-policy", "--role-name", $Name, "--policy-name", "layouts",
                "--policy-document", "file://$file") | Out-Null
Remove-Item $file -ErrorAction SilentlyContinue

Write-Host ""
Write-Host "Done. The layout library is s3://$bucket/layouts/ and the cars' backups s3://$bucket/backups/."
