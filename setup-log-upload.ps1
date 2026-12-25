# Sets up the log upload to S3 for RallyDash, in the rally tracker's AWS account. Run once, in PowerShell:
#   .\setup-log-upload.ps1
# (or with -AwsProfile / -Region / -Thing if yours differ). Then put the values it prints at the end into
# the controller's settings (from the laptop) > Log upload to S3.
#
# It makes:
#   - an S3 bucket for the logs (private);
#   - an IAM role that may only put files under rallydash/ in that bucket;
#   - an IoT role alias for the role, and an IoT policy letting the thing's certificate use it.
# The controller then swaps its certificate for short-lived keys of that role: no keys are stored anywhere.
param(
    [string]$AwsProfile = "rallytracker",
    [string]$Region = "eu-west-1",
    [string]$Thing = "rally_tracker",
    [string]$Name = "rallydash-logs"
)

function Run([string[]]$cmd) {
    $out = & aws @cmd --profile $AwsProfile 2>&1
    if ($LASTEXITCODE -ne 0) { throw "aws $($cmd -join ' ') failed: $out" }
    return $out
}

$acct = Run @("sts", "get-caller-identity", "--query", "Account", "--output", "text")
$bucket = "$Name-$acct"
Write-Host "Account $acct, bucket $bucket, region $Region"

# 1. the bucket (private: new buckets block public access)
Run @("s3api", "create-bucket", "--bucket", $bucket, "--region", $Region,
      "--create-bucket-configuration", "LocationConstraint=$Region") | Out-Null

# 2. the role: only the IoT credentials provider can take it on, and it can only put logs
$tmp = New-Item -ItemType Directory -Force -Path (Join-Path $env:TEMP "rallydash-setup")
@'
{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"credentials.iot.amazonaws.com"},"Action":"sts:AssumeRole"}]}
'@ | Set-Content -Encoding ascii (Join-Path $tmp "trust.json")
@"
{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":"s3:PutObject","Resource":"arn:aws:s3:::$bucket/rallydash/*"}]}
"@ | Set-Content -Encoding ascii (Join-Path $tmp "put.json")
Run @("iam", "create-role", "--role-name", $Name, "--assume-role-policy-document", "file://$($tmp.FullName)/trust.json") | Out-Null
Run @("iam", "put-role-policy", "--role-name", $Name, "--policy-name", "put-logs", "--policy-document", "file://$($tmp.FullName)/put.json") | Out-Null
$roleArn = Run @("iam", "get-role", "--role-name", $Name, "--query", "Role.Arn", "--output", "text")
Start-Sleep -Seconds 10     # a new role takes a few seconds to be usable

# 3. the role alias, and an IoT policy that lets the thing's certificate use it
Run @("iot", "create-role-alias", "--role-alias", $Name, "--role-arn", $roleArn,
      "--credential-duration-seconds", "3600", "--region", $Region) | Out-Null
@"
{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":"iot:AssumeRoleWithCertificate","Resource":"arn:aws:iot:${Region}:${acct}:rolealias/$Name"}]}
"@ | Set-Content -Encoding ascii (Join-Path $tmp "iot.json")
Run @("iot", "create-policy", "--policy-name", $Name, "--policy-document", "file://$($tmp.FullName)/iot.json", "--region", $Region) | Out-Null
$certs = Run @("iot", "list-thing-principals", "--thing-name", $Thing, "--query", "principals", "--output", "text", "--region", $Region)
foreach ($c in ($certs -split "\s+" | Where-Object { $_ })) {
    Run @("iot", "attach-policy", "--policy-name", $Name, "--target", $c, "--region", $Region) | Out-Null
    Write-Host "Policy attached to $c"
}
$cred = Run @("iot", "describe-endpoint", "--endpoint-type", "iot:CredentialProvider", "--query", "endpointAddress",
              "--output", "text", "--region", $Region)

Write-Host ""
Write-Host "Done. In the controller's settings (from the laptop) > Log upload to S3:"
Write-Host "  Bucket:               $bucket"
Write-Host "  Bucket's region:      $Region"
Write-Host "  Credentials endpoint: $cred"
Write-Host "  Role alias:           $Name"
Write-Host "Then tick 'Copy the logs to S3' and Save."
