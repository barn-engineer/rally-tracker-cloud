# Sets up a new car in AWS for RallyDash, and writes its Secrets.h. Run once per car, in PowerShell:
#   powershell -ExecutionPolicy Bypass -File .\new-vehicle.ps1 -Name "Micra K11"
#
# Each car gets its own AWS IoT thing, named with a GUID (veh-<guid>), and its own certificate. The car's
# controller publishes to RALLY/LOC/<its thing name>, and AWS takes the vehicle ID from the certificate it
# checked, so one car can never write as another, whatever is in its messages.
#
# It makes (or reuses, after the first car):
#   - the IoT thing and certificate for this car;
#   - the IoT policy rallydash-vehicle: a certificate may connect only as its own thing and publish only to its
#     own topic (and fetch log-upload keys, if setup-log-upload.ps1 was run);
#   - the IoT rule rallydash_vehicles: copies RALLY/LOC/<car> into the same DynamoDB table as the existing
#     RALLY/LOC rule, with the car's thing name as the partition key and the GPS time as the sort key;
#   - the DynamoDB table RallyVehicles (vehicle_id -> name), with the car added, and vehicle "1" (the ESP32 and
#     the Pi, still writing through the old rule) named "Original tracker".
#
# Then import the Secrets-....h it writes on the car's controller (from the laptop: setup step 1, or settings > AWS
# tracker > Settings > Choose File), and delete it. (From 2.3.0, a registration code is the easier way: see
# REGISTRATION.md.)
param(
    [Parameter(Mandatory = $true)][string]$Name,
    [string]$AwsProfile = "rallytracker",
    [string]$Region = "eu-west-1",
    [string]$OldTopic = "RALLY/LOC",
    [string]$VehiclesTable = "RallyVehicles",
    [string]$OutDir = "."
)
$ErrorActionPreference = "Stop"

# aws writes warnings and errors to stderr: let the exit code decide, not PowerShell.
# (Not named "aws": PowerShell would call the function instead of the AWS CLI.)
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
$tmp = (New-Item -ItemType Directory -Force -Path (Join-Path $env:TEMP "rallydash-vehicle")).FullName
function JsonFile([string]$file, [string]$text) {
    $p = Join-Path $tmp $file
    Set-Content -Encoding ascii -Path $p -Value $text
    return "file://$p"
}

$acct = (Invoke-AwsCli @("sts", "get-caller-identity") | ConvertFrom-Json).Account
Write-Host "Account $acct, region $Region"

# ---------------------------------------------------------------- 1. the existing rule: where positions go
$ruleList = (Invoke-AwsCli @("iot", "list-topic-rules", "--topic", $OldTopic) | ConvertFrom-Json).rules
if (-not $ruleList) { throw "No IoT rule found for the topic ${OldTopic}: is -OldTopic right?" }
$oldRule = (Invoke-AwsCli @("iot", "get-topic-rule", "--rule-name", $ruleList[0].ruleName) | ConvertFrom-Json).rule
$ddb = $oldRule.actions | Where-Object { $_.dynamoDB } | Select-Object -First 1
$ddb2 = $oldRule.actions | Where-Object { $_.dynamoDBv2 } | Select-Object -First 1
if (-not $ddb -and -not $ddb2) { throw "The rule $($oldRule.ruleName) has no DynamoDB action: set the new rule up by hand." }
$tableName = if ($ddb) { $ddb.dynamoDB.tableName } else { $ddb2.dynamoDBv2.putItem.tableName }
$table = (Invoke-AwsCli @("dynamodb", "describe-table", "--table-name", $tableName) | ConvertFrom-Json).Table
$hashName = ($table.KeySchema | Where-Object { $_.KeyType -eq "HASH" }).AttributeName
$rangeName = ($table.KeySchema | Where-Object { $_.KeyType -eq "RANGE" }).AttributeName
$hashType = ($table.AttributeDefinitions | Where-Object { $_.AttributeName -eq $hashName }).AttributeType
Write-Host "Positions go to table $tableName (partition key $hashName, sort key $rangeName) via rule $($oldRule.ruleName)"
if ($hashType -ne "S") {
    throw "The partition key $hashName is a number, so it can't hold a vehicle GUID. Nothing has been changed. " +
          "The table needs a text partition key for per-car IDs; ask in the chat how to move to one."
}

# ---------------------------------------------------------------- 2. the car's thing and certificate
$guid = [guid]::NewGuid().ToString()
$thing = "veh-$guid"
Invoke-AwsCli @("iot", "create-thing", "--thing-name", $thing) | Out-Null
$keys = Invoke-AwsCli @("iot", "create-keys-and-certificate", "--set-as-active") | ConvertFrom-Json
Invoke-AwsCli @("iot", "attach-thing-principal", "--thing-name", $thing, "--principal", $keys.certificateArn) | Out-Null
Write-Host "Thing $thing with certificate $($keys.certificateId)"

# ---------------------------------------------------------------- 3. the shared policy (made once)
$policyName = "rallydash-vehicle"
if (-not (Try-AwsCli @("iot", "get-policy", "--policy-name", $policyName))) {
    $doc = @'
{"Version":"2012-10-17","Statement":[
 {"Effect":"Allow","Action":"iot:Connect","Resource":"arn:aws:iot:REGION:ACCT:client/${iot:Connection.Thing.ThingName}",
  "Condition":{"Bool":{"iot:Connection.Thing.IsAttached":"true"}}},
 {"Effect":"Allow","Action":"iot:Publish","Resource":"arn:aws:iot:REGION:ACCT:topic/RALLY/LOC/${iot:Connection.Thing.ThingName}"},
 {"Effect":"Allow","Action":"iot:AssumeRoleWithCertificate","Resource":"arn:aws:iot:REGION:ACCT:rolealias/rallydash-logs"}]}
'@ -replace "REGION", $Region -replace "ACCT", $acct
    Invoke-AwsCli @("iot", "create-policy", "--policy-name", $policyName, "--policy-document", (JsonFile "policy.json" $doc)) | Out-Null
    Write-Host "Made the IoT policy $policyName"
}
Invoke-AwsCli @("iot", "attach-policy", "--policy-name", $policyName, "--target", $keys.certificateArn) | Out-Null

# ---------------------------------------------------------------- 4. the rule for RALLY/LOC/<car> (made once)
$ruleName = "rallydash_vehicles"
if (-not (Try-AwsCli @("iot", "get-topic-rule", "--rule-name", $ruleName))) {
    # the vehicle ID is the topic's third part: the thing name AWS verified. Sort key: the GPS time, gps_ms,
    # which RallyDash always sends on a per-car topic. (Action templates can't take a CASE expression.)
    $sortExpr = 'gps_ms'
    if ($ddb) {
        $a = $ddb.dynamoDB
        $action = [ordered]@{ dynamoDB = [ordered]@{
            tableName = $a.tableName; roleArn = $a.roleArn
            hashKeyField = $a.hashKeyField; hashKeyType = "STRING"; hashKeyValue = '${topic(3)}'
        } }
        if ($a.rangeKeyField) {
            $action.dynamoDB.rangeKeyField = $a.rangeKeyField
            if ($a.rangeKeyType) { $action.dynamoDB.rangeKeyType = $a.rangeKeyType }
            $action.dynamoDB.rangeKeyValue = '${' + $sortExpr + '}'
        }
        if ($a.payloadField) { $action.dynamoDB.payloadField = $a.payloadField }
        $sql = "SELECT *, topic(3) AS vehicle_id FROM 'RALLY/LOC/+'"
    } else {
        $action = [ordered]@{ dynamoDBv2 = [ordered]@{ roleArn = $ddb2.dynamoDBv2.roleArn; putItem = @{ tableName = $tableName } } }
        $sql = "SELECT *, topic(3) AS vehicle_id, topic(3) AS $hashName" + $(if ($rangeName) { ", $sortExpr AS $rangeName" } else { "" }) + " FROM 'RALLY/LOC/+'"
    }
    $payload = [ordered]@{ sql = $sql; awsIotSqlVersion = "2016-03-23"; ruleDisabled = $false; actions = @($action) }
    Invoke-AwsCli @("iot", "create-topic-rule", "--rule-name", $ruleName, "--topic-rule-payload",
          (JsonFile "rule.json" ($payload | ConvertTo-Json -Depth 10))) | Out-Null
    Write-Host "Made the IoT rule $ruleName"
}

# ---------------------------------------------------------------- 5. the vehicles table
if (-not (Try-AwsCli @("dynamodb", "describe-table", "--table-name", $VehiclesTable))) {
    Invoke-AwsCli @("dynamodb", "create-table", "--table-name", $VehiclesTable, "--billing-mode", "PAY_PER_REQUEST",
          "--attribute-definitions", "AttributeName=vehicle_id,AttributeType=S",
          "--key-schema", "AttributeName=vehicle_id,KeyType=HASH") | Out-Null
    & aws dynamodb wait table-exists --table-name $VehiclesTable --profile $AwsProfile --region $Region
    $legacy = '{"vehicle_id":{"S":"1"},"name":{"S":"Original tracker"},"team":{"S":"default"},"note":{"S":"ESP32 and Pi on RALLY/LOC"}}'
    Try-AwsCli @("dynamodb", "put-item", "--table-name", $VehiclesTable, "--item", (JsonFile "legacy.json" $legacy),
             "--condition-expression", "attribute_not_exists(vehicle_id)") | Out-Null
    Write-Host "Made the table $VehiclesTable"
}
$now = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
$item = [ordered]@{ vehicle_id = @{ S = $thing }; name = @{ S = $Name }; team = @{ S = "default" }; created = @{ S = $now } }
Invoke-AwsCli @("dynamodb", "put-item", "--table-name", $VehiclesTable, "--item", (JsonFile "vehicle.json" ($item | ConvertTo-Json -Depth 5))) | Out-Null

# ---------------------------------------------------------------- 6. the car's Secrets.h
$endpoint = (Invoke-AwsCli @("iot", "describe-endpoint", "--endpoint-type", "iot:Data-ATS") | ConvertFrom-Json).endpointAddress
$ca = (Invoke-WebRequest -UseBasicParsing "https://www.amazontrust.com/repository/AmazonRootCA1.pem").Content
if ($ca -is [byte[]]) { $ca = [Text.Encoding]::ASCII.GetString($ca) }
$credHost = (Invoke-AwsCli @("iot", "describe-endpoint", "--endpoint-type", "iot:CredentialProvider") | ConvertFrom-Json).endpointAddress
$bucket = "rallydash-logs-$acct"
if ($null -eq (Try-AwsCli @("s3api", "head-bucket", "--bucket", $bucket))) {
    Write-Host "Note: no log bucket $bucket yet (setup-log-upload.ps1 makes it); the file names it anyway."
}
$safe = ($Name -replace '[^A-Za-z0-9]+', '-').Trim('-')
$file = Join-Path (Resolve-Path $OutDir) "Secrets-$safe.h"
$h = @"
// RallyDash / ESP32 secrets for "$Name". Contains the private key: import it, then delete it.
#define THINGNAME "$thing"
const char VEHICLE_NAME[] = "$Name";
const char CLIENT_ID[] = "$thing";
const char AWS_IOT_ENDPOINT[] = "$endpoint";
const char AWS_IOT_PUBLISH_TOPIC[] = "RALLY/LOC/$thing";
// RallyDash: log upload, the layout library and this car's settings backup
const char RALLYDASH_S3_BUCKET[] = "$bucket";
const char RALLYDASH_CRED_HOST[] = "$credHost";
const char RALLYDASH_ROLE_ALIAS[] = "rallydash-logs";
const char RALLYDASH_REGION[] = "$Region";

static const char AWS_CERT_CA[] PROGMEM = R"EOF(
$($ca.Trim())
)EOF";

static const char AWS_CERT_CRT[] PROGMEM = R"KEY(
$($keys.certificatePem.Trim())
)KEY";

static const char AWS_CERT_PRIVATE[] PROGMEM = R"KEY(
$($keys.keyPair.PrivateKey.Trim())
)KEY";
"@
Set-Content -Encoding ascii -Path $file -Value $h
Remove-Item -Recurse -Force $tmp

Write-Host ""
Write-Host "Done: $Name is vehicle $thing"
Write-Host "  Secrets file: $file"
Write-Host "Import it on the car's controller from the laptop (setup step 1, or settings > AWS tracker > Settings > Choose File), then delete it."
Write-Host "It sets the thing name, client ID, topic and vehicle name; the AWS tracker card should show Connected."
