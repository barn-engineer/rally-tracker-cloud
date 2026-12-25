# Sets up car registration with codes, in your AWS account. Run once, in PowerShell, in the rallydash-cloud folder:
#   powershell -ExecutionPolicy Bypass -File .\setup-registration.ps1
# Run it again after updating RallyDash, to update the function.
#
# It makes (or updates):
#   - the DynamoDB table RallyRegistrations: the codes (only their SHA-256), each single use, for 7 days;
#   - the Lambda function rallydash-registration (registration\lambda_function.py), and its role;
#   - an HTTP API with one route, POST /register, for controllers (rate-limited);
#   - the IoT policy rallydash-vehicle, if new-vehicle.ps1 hasn't made it already.
#
# Codes are made by the account site (setup-accounts.ps1 runs this script too), which invokes the function
# directly; controllers register through the site's API. See ACCOUNTS.md.
#
# Cars registered this way are like cars from new-vehicle.ps1 (a veh-<guid> thing, the same policy, topic and
# table), except that the controller makes its own private key, so it never exists anywhere else.

param(
    [string]$AwsProfile = "rallytracker",
    [string]$Region = "eu-west-1",
    [string]$CodesTable = "RallyRegistrations",
    [string]$VehiclesTable = "RallyVehicles",
    [string]$FunctionName = "rallydash-registration",
    [switch]$FromAccounts      # run by setup-accounts.ps1: leave out the "how to test on its own" notes
)
$ErrorActionPreference = "Stop"

# aws writes warnings and errors to stderr: let the exit code decide, not PowerShell.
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
$tmp = (New-Item -ItemType Directory -Force -Path (Join-Path $env:TEMP "rallydash-registration")).FullName
function JsonFile([string]$file, [string]$text) {
    $p = Join-Path $tmp $file
    Set-Content -Encoding ascii -Path $p -Value $text
    return "file://$p"
}

$acct = (Invoke-AwsCli @("sts", "get-caller-identity") | ConvertFrom-Json).Account
Write-Host "Account $acct, region $Region"

# ---------------------------------------------------------------- 1. the tables
if (-not (Try-AwsCli @("dynamodb", "describe-table", "--table-name", $CodesTable))) {
    Invoke-AwsCli @("dynamodb", "create-table", "--table-name", $CodesTable, "--billing-mode", "PAY_PER_REQUEST",
          "--attribute-definitions", "AttributeName=code_hash,AttributeType=S",
          "--key-schema", "AttributeName=code_hash,KeyType=HASH") | Out-Null
    & aws dynamodb wait table-exists --table-name $CodesTable --profile $AwsProfile --region $Region
    Invoke-AwsCli @("dynamodb", "update-time-to-live", "--table-name", $CodesTable,
          "--time-to-live-specification", "Enabled=true,AttributeName=ttl") | Out-Null
    Write-Host "Made the table $CodesTable (old codes are removed a month after they expire)"
}
if (-not (Try-AwsCli @("dynamodb", "describe-table", "--table-name", $VehiclesTable))) {
    Invoke-AwsCli @("dynamodb", "create-table", "--table-name", $VehiclesTable, "--billing-mode", "PAY_PER_REQUEST",
          "--attribute-definitions", "AttributeName=vehicle_id,AttributeType=S",
          "--key-schema", "AttributeName=vehicle_id,KeyType=HASH") | Out-Null
    & aws dynamodb wait table-exists --table-name $VehiclesTable --profile $AwsProfile --region $Region
    Write-Host "Made the table $VehiclesTable"
}

# ---------------------------------------------------------------- 2. the cars' IoT policy (as new-vehicle.ps1)
$policyName = "rallydash-vehicle"
# 1.29.0: a car also listens for its owner's requests from the account site (RALLY/CMD/<its thing>, which only it may
# read) and answers on RALLY/REPLY/<its thing>. Connecting stays as it was: a client ID made from its own thing name.
$doc = @'
{"Version":"2012-10-17","Statement":[
 {"Effect":"Allow","Action":"iot:Connect","Resource":"arn:aws:iot:REGION:ACCT:client/${iot:Connection.Thing.ThingName}",
  "Condition":{"Bool":{"iot:Connection.Thing.IsAttached":"true"}}},
 {"Effect":"Allow","Action":"iot:Publish","Resource":["arn:aws:iot:REGION:ACCT:topic/RALLY/LOC/${iot:Connection.Thing.ThingName}",
                                                      "arn:aws:iot:REGION:ACCT:topic/RALLY/REPLY/${iot:Connection.Thing.ThingName}"]},
 {"Effect":"Allow","Action":"iot:Subscribe","Resource":"arn:aws:iot:REGION:ACCT:topicfilter/RALLY/CMD/${iot:Connection.Thing.ThingName}"},
 {"Effect":"Allow","Action":"iot:Receive","Resource":"arn:aws:iot:REGION:ACCT:topic/RALLY/CMD/${iot:Connection.Thing.ThingName}"},
 {"Effect":"Allow","Action":"iot:AssumeRoleWithCertificate","Resource":"arn:aws:iot:REGION:ACCT:rolealias/rallydash-logs"}]}
'@ -replace "REGION", $Region -replace "ACCT", $acct
$have = Try-AwsCli @("iot", "get-policy", "--policy-name", $policyName)
if (-not $have) {
    Invoke-AwsCli @("iot", "create-policy", "--policy-name", $policyName, "--policy-document", (JsonFile "policy.json" $doc)) | Out-Null
    Write-Host "Made the IoT policy $policyName"
} else {
    $now = (($have | ConvertFrom-Json).policyDocument | ConvertFrom-Json | ConvertTo-Json -Depth 10 -Compress)
    $want = ($doc | ConvertFrom-Json | ConvertTo-Json -Depth 10 -Compress)
    if ($now -ne $want) {
        # a policy keeps at most 5 versions: drop the oldest that isn't in use first
        $vers = (Invoke-AwsCli @("iot", "list-policy-versions", "--policy-name", $policyName) | ConvertFrom-Json).policyVersions
        if ($vers.Count -ge 5) {
            $old = $vers | Where-Object { -not $_.isDefaultVersion } | Sort-Object { [int]$_.versionId } | Select-Object -First 1
            Invoke-AwsCli @("iot", "delete-policy-version", "--policy-name", $policyName, "--policy-version-id", $old.versionId) | Out-Null
        }
        Invoke-AwsCli @("iot", "create-policy-version", "--policy-name", $policyName, "--policy-document", (JsonFile "policy.json" $doc),
                        "--set-as-default") | Out-Null
        Write-Host "Updated the IoT policy $policyName (cars can now be managed from the account site)"
    }
}
if (-not (Try-AwsCli @("iot", "get-topic-rule", "--rule-name", "rallydash_vehicles"))) {
    Write-Host "Note: no IoT rule rallydash_vehicles yet, so cars' positions aren't stored. Run new-vehicle.ps1 once (it makes it)."
}

# ---------------------------------------------------------------- 3. the function's role
$roleName = "rallydash-registration"
$role = Try-AwsCli @("iam", "get-role", "--role-name", $roleName)
if (-not $role) {
    $trust = '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"lambda.amazonaws.com"},"Action":"sts:AssumeRole"}]}'
    $role = Invoke-AwsCli @("iam", "create-role", "--role-name", $roleName, "--assume-role-policy-document", (JsonFile "trust.json" $trust))
    Invoke-AwsCli @("iam", "attach-role-policy", "--role-name", $roleName,
          "--policy-arn", "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole") | Out-Null
    Write-Host "Made the role $roleName"
    $newRole = $true
}
$roleArn = ($role | ConvertFrom-Json).Role.Arn
$perms = @'
{"Version":"2012-10-17","Statement":[
 {"Effect":"Allow","Action":["iot:CreateThing","iot:DeleteThing","iot:DescribeThing","iot:CreateCertificateFromCsr","iot:UpdateCertificate",
   "iot:DeleteCertificate","iot:AttachPolicy","iot:DetachPolicy","iot:AttachThingPrincipal","iot:DetachThingPrincipal",
   "iot:ListThingPrincipals","iot:DescribeEndpoint"],"Resource":"*"},
 {"Effect":"Allow","Action":["dynamodb:GetItem","dynamodb:PutItem","dynamodb:UpdateItem","dynamodb:Query"],
  "Resource":["arn:aws:dynamodb:REGION:ACCT:table/CODES","arn:aws:dynamodb:REGION:ACCT:table/CODES/index/*",
              "arn:aws:dynamodb:REGION:ACCT:table/VEHICLES"]},
 {"Effect":"Allow","Action":["s3:GetObject","s3:PutObject"],"Resource":"arn:aws:s3:::rallydash-logs-ACCT/cars/*"}]}
'@ -replace "REGION", $Region -replace "ACCT", $acct -replace "CODES", $CodesTable -replace "VEHICLES", $VehiclesTable
Invoke-AwsCli @("iam", "put-role-policy", "--role-name", $roleName, "--policy-name", "registration",
      "--policy-document", (JsonFile "perms.json" $perms)) | Out-Null
if ($newRole) { Write-Host "Waiting for the new role to be usable..."; Start-Sleep -Seconds 12 }

# ---------------------------------------------------------------- 4. the function
$src = Join-Path $PSScriptRoot "registration"
$pkg = Join-Path $tmp "pkg"
Remove-Item -Recurse -Force $pkg -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Path $pkg | Out-Null
Copy-Item (Join-Path $src "lambda_function.py") $pkg
$ca = (Invoke-WebRequest -UseBasicParsing "https://www.amazontrust.com/repository/AmazonRootCA1.pem").Content
if ($ca -is [byte[]]) { $ca = [Text.Encoding]::ASCII.GetString($ca) }
Set-Content -Encoding ascii -Path (Join-Path $pkg "AmazonRootCA1.pem") -Value $ca.Trim()
$zip = Join-Path $tmp "registration.zip"
Remove-Item -Force $zip -ErrorAction SilentlyContinue
Compress-Archive -Path (Join-Path $pkg "*") -DestinationPath $zip

$bucket = "rallydash-logs-$acct"
$fnEnv = "Variables={CODES_TABLE=$CodesTable,VEHICLES_TABLE=$VehiclesTable,IOT_POLICY=$policyName,LOG_BUCKET=$bucket,ROLE_ALIAS=rallydash-logs}"
$fn = Try-AwsCli @("lambda", "get-function", "--function-name", $FunctionName)
if (-not $fn) {
    $fn = Invoke-AwsCli @("lambda", "create-function", "--function-name", $FunctionName, "--runtime", "python3.12",
          "--handler", "lambda_function.handler", "--role", $roleArn, "--timeout", "20", "--memory-size", "256",
          "--zip-file", "fileb://$zip", "--environment", $fnEnv)
    Write-Host "Made the function $FunctionName"
} else {
    Invoke-AwsCli @("lambda", "update-function-code", "--function-name", $FunctionName, "--zip-file", "fileb://$zip") | Out-Null
    & aws lambda wait function-updated --function-name $FunctionName --profile $AwsProfile --region $Region
    Invoke-AwsCli @("lambda", "update-function-configuration", "--function-name", $FunctionName, "--environment", $fnEnv) | Out-Null
    Write-Host "Updated the function $FunctionName"
}
& aws lambda wait function-active --function-name $FunctionName --profile $AwsProfile --region $Region
$fnArn = (Invoke-AwsCli @("lambda", "get-function", "--function-name", $FunctionName) | ConvertFrom-Json).Configuration.FunctionArn

# ---------------------------------------------------------------- 5. the HTTP API: POST /register only
$apis = (Invoke-AwsCli @("apigatewayv2", "get-apis") | ConvertFrom-Json).Items
$api = $apis | Where-Object { $_.Name -eq $FunctionName } | Select-Object -First 1
if (-not $api) {
    $api = Invoke-AwsCli @("apigatewayv2", "create-api", "--name", $FunctionName, "--protocol-type", "HTTP",
          "--route-key", "POST /register", "--target", $fnArn) | ConvertFrom-Json
    Invoke-AwsCli @("lambda", "add-permission", "--function-name", $FunctionName, "--statement-id", "http-api",
          "--action", "lambda:InvokeFunction", "--principal", "apigateway.amazonaws.com",
          "--source-arn", "arn:aws:execute-api:${Region}:${acct}:$($api.ApiId)/*/*/register") | Out-Null
    Write-Host "Made the HTTP API"
}
# a few registrations a minute is plenty; this stops anyone hammering it
Invoke-AwsCli @("apigatewayv2", "update-stage", "--api-id", $api.ApiId, "--stage-name", '$default',
      "--default-route-settings", "ThrottlingBurstLimit=10,ThrottlingRateLimit=2") | Out-Null
$url = "$($api.ApiEndpoint)/register"

# each car's name, where its controller reads it (later names are written on registering and renaming)
# (no JSON on the command line: Windows PowerShell 5.1 strips its quotes before aws sees it)
$cars = Try-AwsCli @("dynamodb", "scan", "--table-name", $VehiclesTable)
if (-not $cars) { Write-Host "Couldn't read $VehiclesTable for the car names: $(Get-Content -Raw $errFile)" -ForegroundColor Yellow }
$named = 0
if ($cars) {
    foreach ($it in ($cars | ConvertFrom-Json).Items) {
        $vid = $it.vehicle_id.S; $nm = $it.name.S
        if (-not $vid -or -not $nm) { continue }
        $f = Join-Path $tmp "car.json"
        [IO.File]::WriteAllText($f, (@{ name = $nm; updated_ms = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() } | ConvertTo-Json -Compress),
                                (New-Object Text.UTF8Encoding $false))
        # only cars without a file yet: a car's file also holds its services, written by the account site
        if (Try-AwsCli @("s3api", "head-object", "--bucket", $bucket, "--key", "cars/$vid/car.json")) { continue }
        if (Try-AwsCli @("s3api", "put-object", "--bucket", $bucket, "--key", "cars/$vid/car.json", "--body", $f,
                         "--content-type", "application/json")) { $named++ }
    }
}
Write-Host "Car names for the controllers: $named"
Remove-Item -Recurse -Force $tmp

Write-Host ""
Write-Host "Registration: done. Controllers register at $url"
if (-not $FromAccounts) {
    Write-Host ""
    Write-Host "Codes are normally made on the account site (My cars > Add a car). Without the site, a code can be"
    Write-Host "made by hand, giving the name the new car will have:  .\make-code.ps1 -Name ""<car name>"""
    Write-Host "and typed into the controller with its registration address set to the one above."
}
$global:LASTEXITCODE = 0     # a "not there" answer above is not a failure of this script
exit 0
