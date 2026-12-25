# Sets up the RallyDash account site: https://account.rally-tracker.co.uk
#   sign-up (approved by you), sign-in with optional two-factor, "My cars", registration codes, and an admin page.
#
# Run in PowerShell, in the rallydash-cloud folder. The first time, give the admin's email (yours):
#   powershell -ExecutionPolicy Bypass -File .\setup-accounts.ps1 -AdminEmail you@example.com
# Run it again (without -AdminEmail) after updating RallyDash: it updates the functions and the pages.
#
# It makes, in the rally tracker account (it checks it's that account before changing anything):
#   - the registration function and codes (by running setup-registration.ps1), with account owners added;
#   - DynamoDB: RallyAccounts; indexes for owners on RallyVehicles and RallyRegistrations;
#   - Cognito: the user pool "rallydash-accounts" (email sign-in, 12+ character passwords, optional authenticator-app
#     two-factor), its client for the site, the "admins" group, and you as the first admin;
#   - the function rallydash-accounts (the site's API, and the "new account" email to you, by SNS);
#   - an HTTP API: /api/... behind Cognito sign-in, and POST /api/car/register (controllers, no sign-in);
#   - the shared sign-in page auth.rally-tracker.co.uk (Cognito managed login, with its own certificate and DNS),
#     used by the account site and the Rally Tracker: one sign-in for both;
#   - the tracker data service rallydash-track (/api/track/... signed in, /api/public/<link>/... for public links),
#     sharing with team-mates (RallyShares) and an account's public link;
#   - a private S3 bucket for the pages, CloudFront in front (https only, strict security headers), a certificate
#     for the address (us-east-1, as CloudFront needs), and the DNS records (automatic if rally-tracker.co.uk's DNS
#     is in Route 53 in this account; otherwise it prints them for you to add, and waits).
#
# Nothing here stores AWS keys anywhere: the site's pages sign in with Cognito, and the API runs with its own role.

param(
    [string]$AdminEmail = "",
    [string]$AlertEmail = "",
    [string]$ContactEmail = "",              # 1.42.0: where the Contact us form's messages go (AlertEmail if empty)
    [string]$Domain = "account.rally-tracker.co.uk",
    [string]$AuthDomain = "auth.rally-tracker.co.uk",
    [string]$TrackerUrl = "https://rally-tracker.co.uk",
    [string]$TrackerFolder = "",
    [string]$AwsProfile = "rallytracker",
    [string]$Region = "eu-west-1",
    [string]$ExpectAccount = "781962120734",
    [string]$PoolName = "rallydash-accounts",
    [string]$FunctionName = "rallydash-accounts",
    [string]$RegistrationFunction = "rallydash-registration",
    [string]$TrackFunction = "rallydash-track"
)
# this version's Rally Tracker (tracker\app) gets the sign-in client ID unless told otherwise
if (-not $TrackerFolder -and (Test-Path (Join-Path $PSScriptRoot "tracker\app\js\setglobal.js"))) {
    $TrackerFolder = Join-Path $PSScriptRoot "tracker\app"
}
$ErrorActionPreference = "Stop"

$errFile = Join-Path $env:TEMP "rallydash-aws-err.txt"
function Invoke-AwsCli([string[]]$a, [string]$reg = $Region) {
    $ErrorActionPreference = "Continue"
    $out = & aws @a --profile $AwsProfile --region $reg --output json 2> $errFile
    if ($LASTEXITCODE -ne 0) { throw "aws $($a -join ' ') failed: $(Get-Content -Raw $errFile)" }
    return ($out -join "`n")
}
function Try-AwsCli([string[]]$a, [string]$reg = $Region) {
    $ErrorActionPreference = "Continue"
    $out = & aws @a --profile $AwsProfile --region $reg --output json 2> $errFile
    if ($LASTEXITCODE -ne 0) { return $null }
    return ($out -join "`n")
}
$tmp = (New-Item -ItemType Directory -Force -Path (Join-Path $env:TEMP "rallydash-accounts")).FullName
function JsonFile([string]$file, $obj) {
    $p = Join-Path $tmp $file
    $text = if ($obj -is [string]) { $obj } else { $obj | ConvertTo-Json -Depth 20 -Compress }
    [IO.File]::WriteAllText($p, $text, (New-Object Text.UTF8Encoding $false))
    return "file://$p"
}

# ---------------------------------------------------------------- 0. the right account
$acct = (Invoke-AwsCli @("sts", "get-caller-identity") | ConvertFrom-Json).Account
if ($acct -ne $ExpectAccount) {
    throw "Profile '$AwsProfile' is AWS account $acct, not the rally tracker account $ExpectAccount. Sign in to the right one (aws login --profile $AwsProfile), or pass -ExpectAccount."
}
Write-Host "Account $acct, region $Region, site https://$Domain"
$parent = ($Domain -split "\.", 2)[1]

# ---------------------------------------------------------------- 1. the registration function (with owners)
$global:LASTEXITCODE = 0
& (Join-Path $PSScriptRoot "setup-registration.ps1") -AwsProfile $AwsProfile -Region $Region -FunctionName $RegistrationFunction -FromAccounts
if ($LASTEXITCODE -and $LASTEXITCODE -ne 0) { throw "setup-registration.ps1 failed (exit code $LASTEXITCODE)" }
$regArn = (Invoke-AwsCli @("lambda", "get-function", "--function-name", $RegistrationFunction) | ConvertFrom-Json).Configuration.FunctionArn

# ---------------------------------------------------------------- 2. tables and indexes
if (-not (Try-AwsCli @("dynamodb", "describe-table", "--table-name", "RallyAccounts"))) {
    Invoke-AwsCli @("dynamodb", "create-table", "--table-name", "RallyAccounts", "--billing-mode", "PAY_PER_REQUEST",
          "--attribute-definitions", "AttributeName=sub,AttributeType=S", "--key-schema", "AttributeName=sub,KeyType=HASH") | Out-Null
    & aws dynamodb wait table-exists --table-name RallyAccounts --profile $AwsProfile --region $Region
    Write-Host "Made the table RallyAccounts"
}
function Ensure-Index([string]$table, [string]$index, [string]$attr) {
    $t = (Invoke-AwsCli @("dynamodb", "describe-table", "--table-name", $table) | ConvertFrom-Json).Table
    if ($t.GlobalSecondaryIndexes | Where-Object { $_.IndexName -eq $index }) { return }
    $upd = @(@{ Create = @{ IndexName = $index; KeySchema = @(@{ AttributeName = $attr; KeyType = "HASH" }); Projection = @{ ProjectionType = "ALL" } } })
    Invoke-AwsCli @("dynamodb", "update-table", "--table-name", $table,
          "--attribute-definitions", "AttributeName=$attr,AttributeType=S",
          "--global-secondary-index-updates", (JsonFile "gsi.json" (ConvertTo-Json -InputObject $upd -Depth 10 -Compress))) | Out-Null
    Write-Host "Adding the index $index to $table (a few minutes)..."
    do {
        Start-Sleep -Seconds 15
        $t = (Invoke-AwsCli @("dynamodb", "describe-table", "--table-name", $table) | ConvertFrom-Json).Table
        $st = ($t.GlobalSecondaryIndexes | Where-Object { $_.IndexName -eq $index }).IndexStatus
    } while ($st -ne "ACTIVE")
}
if (-not (Try-AwsCli @("dynamodb", "describe-table", "--table-name", "RallyShares"))) {
    $def = @{ TableName = "RallyShares"; BillingMode = "PAY_PER_REQUEST"
        AttributeDefinitions = @(@{ AttributeName = "viewer"; AttributeType = "S" }, @{ AttributeName = "vehicle_id"; AttributeType = "S" })
        KeySchema = @(@{ AttributeName = "viewer"; KeyType = "HASH" }, @{ AttributeName = "vehicle_id"; KeyType = "RANGE" })
        GlobalSecondaryIndexes = @(@{ IndexName = "vehicle_id-index"; KeySchema = @(@{ AttributeName = "vehicle_id"; KeyType = "HASH" })
                                      Projection = @{ ProjectionType = "ALL" } }) }
    Invoke-AwsCli @("dynamodb", "create-table", "--cli-input-json", (JsonFile "shares.json" $def)) | Out-Null
    & aws dynamodb wait table-exists --table-name RallyShares --profile $AwsProfile --region $Region
    Write-Host "Made the table RallyShares (cars shared with other accounts)"
}
# services: subscriptions (per car), payments (simulated), settings (prices, uploaded apps)
function Ensure-Table([string]$name, $def, [string]$what) {
    if (Try-AwsCli @("dynamodb", "describe-table", "--table-name", $name)) { return }
    Invoke-AwsCli @("dynamodb", "create-table", "--cli-input-json", (JsonFile "$name.json" $def)) | Out-Null
    & aws dynamodb wait table-exists --table-name $name --profile $AwsProfile --region $Region
    Write-Host "Made the table $name ($what)"
}
Ensure-Table "RallySubscriptions" @{ TableName = "RallySubscriptions"; BillingMode = "PAY_PER_REQUEST"
    AttributeDefinitions = @(@{ AttributeName = "vehicle_id"; AttributeType = "S" }, @{ AttributeName = "service"; AttributeType = "S" },
                             @{ AttributeName = "owner"; AttributeType = "S" })
    KeySchema = @(@{ AttributeName = "vehicle_id"; KeyType = "HASH" }, @{ AttributeName = "service"; KeyType = "RANGE" })
    GlobalSecondaryIndexes = @(@{ IndexName = "owner-index"; KeySchema = @(@{ AttributeName = "owner"; KeyType = "HASH" })
                                  Projection = @{ ProjectionType = "ALL" } }) } "each car's services"
Ensure-Table "RallyPayments" @{ TableName = "RallyPayments"; BillingMode = "PAY_PER_REQUEST"
    AttributeDefinitions = @(@{ AttributeName = "owner"; AttributeType = "S" }, @{ AttributeName = "payment_id"; AttributeType = "S" })
    KeySchema = @(@{ AttributeName = "owner"; KeyType = "HASH" }, @{ AttributeName = "payment_id"; KeyType = "RANGE" }) } "payments (simulated)"
Ensure-Table "RallySettings" @{ TableName = "RallySettings"; BillingMode = "PAY_PER_REQUEST"
    AttributeDefinitions = @(@{ AttributeName = "key"; AttributeType = "S" }); KeySchema = @(@{ AttributeName = "key"; KeyType = "HASH" }) } "prices and apps"

# ---------------------------------------------------------------- managing controllers from the site (1.29.0)
# The site sends a car's controller a request on RALLY/CMD/<thing>; its answer comes back on RALLY/REPLY/<thing>,
# which an IoT rule writes here (kept 5 minutes) for the site to collect. Another rule notes when each car's
# controller connects and disconnects (AWS's presence events), for "online" and "last seen".
Ensure-Table "RallyManage" @{ TableName = "RallyManage"; BillingMode = "PAY_PER_REQUEST"
    AttributeDefinitions = @(@{ AttributeName = "id"; AttributeType = "S" }, @{ AttributeName = "part"; AttributeType = "N" })
    KeySchema = @(@{ AttributeName = "id"; KeyType = "HASH" }, @{ AttributeName = "part"; KeyType = "RANGE" }) } "controllers' answers to the site"
$ttl = (Invoke-AwsCli @("dynamodb", "describe-time-to-live", "--table-name", "RallyManage") | ConvertFrom-Json).TimeToLiveDescription
if ($ttl.TimeToLiveStatus -ne "ENABLED" -and $ttl.TimeToLiveStatus -ne "ENABLING") {
    Invoke-AwsCli @("dynamodb", "update-time-to-live", "--table-name", "RallyManage",
                    "--time-to-live-specification", "Enabled=true,AttributeName=expires") | Out-Null
}
Ensure-Table "RallyPresence" @{ TableName = "RallyPresence"; BillingMode = "PAY_PER_REQUEST"
    AttributeDefinitions = @(@{ AttributeName = "client"; AttributeType = "S" }); KeySchema = @(@{ AttributeName = "client"; KeyType = "HASH" }) } "controllers online"
$iotRuleRole = "rallydash-manage-rules"
$rr = Try-AwsCli @("iam", "get-role", "--role-name", $iotRuleRole)
if (-not $rr) {
    $trust = '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"iot.amazonaws.com"},"Action":"sts:AssumeRole"}]}'
    $rr = Invoke-AwsCli @("iam", "create-role", "--role-name", $iotRuleRole, "--assume-role-policy-document", (JsonFile "trust-iot.json" $trust))
    Write-Host "Waiting for the new role to be usable..."; Start-Sleep -Seconds 12
}
$iotRuleRoleArn = ($rr | ConvertFrom-Json).Role.Arn
$rulePerms = @{ Version = "2012-10-17"; Statement = @(@{ Effect = "Allow"; Action = "dynamodb:PutItem"
    Resource = @("arn:aws:dynamodb:${Region}:${acct}:table/RallyManage", "arn:aws:dynamodb:${Region}:${acct}:table/RallyPresence") }) }
Invoke-AwsCli @("iam", "put-role-policy", "--role-name", $iotRuleRole, "--policy-name", "manage", "--policy-document", (JsonFile "rperms.json" $rulePerms)) | Out-Null
function Ensure-IotRule([string]$name, [string]$sql, [string]$table, [string]$what) {
    $rule = @{ sql = $sql; awsIotSqlVersion = "2016-03-23"; ruleDisabled = $false
               actions = @(@{ dynamoDBv2 = @{ roleArn = $iotRuleRoleArn; putItem = @{ tableName = $table } } }) }
    $f = JsonFile "$name.json" ($rule | ConvertTo-Json -Depth 8)
    if (Try-AwsCli @("iot", "get-topic-rule", "--rule-name", $name)) {
        Invoke-AwsCli @("iot", "replace-topic-rule", "--rule-name", $name, "--topic-rule-payload", $f) | Out-Null
    } else {
        Invoke-AwsCli @("iot", "create-topic-rule", "--rule-name", $name, "--topic-rule-payload", $f) | Out-Null
        Write-Host "Made the IoT rule $name ($what)"
    }
}
Ensure-IotRule "rallydash_manage_replies" ("SELECT id, part, parts, status, ctype, b64, data, topic(3) AS thing, " +
    "floor(timestamp() / 1000) + 300 AS expires FROM 'RALLY/REPLY/+'") "RallyManage" "controllers' answers"
Ensure-IotRule "rallydash_presence" ("SELECT clientId AS client, eventType AS event, timestamp AS at_ms, disconnectReason AS reason " +
    "FROM '`$aws/events/presence/+/+'") "RallyPresence" "controllers online"
$iotEndpoint = (Invoke-AwsCli @("iot", "describe-endpoint", "--endpoint-type", "iot:Data-ATS") | ConvertFrom-Json).endpointAddress
# live video, one stream per car (1.34.0): the secret its passwords and viewing passes are made from, and the key the
# video relay uses to ask the account function about each connection. Made once; 4-add-video.ps1 reads the hook key.
$vs = Try-AwsCli @("dynamodb", "get-item", "--table-name", "RallySettings", "--key", (JsonFile "vkey.json" '{"key":{"S":"video"}}'))
if (-not $vs -or -not (($vs | ConvertFrom-Json).Item)) {
    $rnd = [byte[]]::new(56); [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($rnd)
    $hex = -join ($rnd | ForEach-Object { $_.ToString("x2") })
    $val = @{ key = $hex.Substring(0, 64); hook = $hex.Substring(64, 48) } | ConvertTo-Json -Compress
    $item = @{ key = @{ S = "video" }; value = @{ S = $val } } | ConvertTo-Json -Compress
    Invoke-AwsCli @("dynamodb", "put-item", "--table-name", "RallySettings", "--item", (JsonFile "vitem.json" $item),
                    "--condition-expression", "attribute_not_exists(#k)", "--expression-attribute-names", (JsonFile "vnames.json" '{"#k":"key"}')) | Out-Null
    Write-Host "Made the live video secrets (one stream per car)"
}

# the apps to download (APKs): a private bucket; the admin page uploads straight into it, customers get short links
$apkBucket = "rallydash-apks-$acct"
if (-not (Try-AwsCli @("s3api", "head-bucket", "--bucket", $apkBucket))) {
    Invoke-AwsCli @("s3api", "create-bucket", "--bucket", $apkBucket, "--create-bucket-configuration", "LocationConstraint=$Region") | Out-Null
    Write-Host "Made the bucket $apkBucket (the apps to download)"
}
Invoke-AwsCli @("s3api", "put-public-access-block", "--bucket", $apkBucket, "--public-access-block-configuration",
      "BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true") | Out-Null
$apkCors = @{ CORSRules = @(@{ AllowedOrigins = @("https://$Domain"); AllowedMethods = @("PUT"); AllowedHeaders = @("Content-Type"); MaxAgeSeconds = 600 }) }
Invoke-AwsCli @("s3api", "put-bucket-cors", "--bucket", $apkBucket, "--cors-configuration", (JsonFile "apkcors.json" $apkCors)) | Out-Null

# the cameras' recordings (1.45.0): after 90 days they move to Glacier Instant Retrieval, which costs less to keep and
# still plays at once. Nothing is deleted. Setting a bucket's rules replaces them all, so any others there are kept;
# and if they can't be read, for any reason but there being none, this stops rather than lose them.
$logBucket = "rallydash-logs-$acct"
$ruleId = "recordings-to-glacier"
$text = Try-AwsCli @("s3api", "get-bucket-lifecycle-configuration", "--bucket", $logBucket)
if (-not $text) {
    $why = "$(Get-Content -Raw $errFile)"
    if ($why -notmatch "NoSuchLifecycleConfiguration") { throw "Couldn't read the storage rules of ${logBucket}: $why" }
}
$others = @(if ($text) { ($text | ConvertFrom-Json).Rules | Where-Object { $_.ID -ne $ruleId } })
$rule = @{ ID = $ruleId; Status = "Enabled"; Filter = @{ Prefix = "video/" }; Transitions = @(@{ Days = 90; StorageClass = "GLACIER_IR" }) }
$rules = @{ Rules = @($others + $rule) }
Invoke-AwsCli @("s3api", "put-bucket-lifecycle-configuration", "--bucket", $logBucket, "--lifecycle-configuration", (JsonFile "lifecycle.json" $rules)) | Out-Null
Write-Host "Recordings move to Glacier Instant Retrieval after 90 days ($($others.Count) other storage rules kept)"

Ensure-Index "RallyAccounts" "link_hash-index" "link_hash"
Ensure-Index "RallyVehicles" "owner-index" "owner"
Ensure-Index "RallyRegistrations" "owner-index" "owner"
Ensure-Index "RallyRegistrations" "code_id-index" "code_id"

# ---------------------------------------------------------------- 3. "a new account to approve" emails
$topicArn = (Invoke-AwsCli @("sns", "create-topic", "--name", "rallydash-admin") | ConvertFrom-Json).TopicArn
if (-not $AlertEmail) { $AlertEmail = $AdminEmail }
if ($AlertEmail) {
    $subs = (Invoke-AwsCli @("sns", "list-subscriptions-by-topic", "--topic-arn", $topicArn) | ConvertFrom-Json).Subscriptions
    if (-not ($subs | Where-Object { $_.Endpoint -eq $AlertEmail })) {
        Invoke-AwsCli @("sns", "subscribe", "--topic-arn", $topicArn, "--protocol", "email", "--notification-endpoint", $AlertEmail) | Out-Null
        Write-Host "AWS has emailed $AlertEmail to confirm the 'new account' alerts: open it and confirm."
    }
}

# 1.42.0: the Contact us form's messages, to ContactEmail (or the alerts' address). A new address is added; an old one
# keeps getting them until it unsubscribes (the link at the bottom of each email).
$contactArn = (Invoke-AwsCli @("sns", "create-topic", "--name", "rallydash-contact") | ConvertFrom-Json).TopicArn
$contactTo = if ($ContactEmail) { $ContactEmail } else { $AlertEmail }
if ($contactTo) {
    $subs = (Invoke-AwsCli @("sns", "list-subscriptions-by-topic", "--topic-arn", $contactArn) | ConvertFrom-Json).Subscriptions
    if (-not ($subs | Where-Object { $_.Endpoint -eq $contactTo })) {
        Invoke-AwsCli @("sns", "subscribe", "--topic-arn", $contactArn, "--protocol", "email", "--notification-endpoint", $contactTo) | Out-Null
        Write-Host "AWS has emailed $contactTo to confirm the Contact us messages: open it and confirm." -ForegroundColor Yellow
    }
}

# ---------------------------------------------------------------- 4. the API function and its role
$roleName = "rallydash-accounts"
$role = Try-AwsCli @("iam", "get-role", "--role-name", $roleName)
if (-not $role) {
    $trust = '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"lambda.amazonaws.com"},"Action":"sts:AssumeRole"}]}'
    $role = Invoke-AwsCli @("iam", "create-role", "--role-name", $roleName, "--assume-role-policy-document", (JsonFile "trust.json" $trust))
    Invoke-AwsCli @("iam", "attach-role-policy", "--role-name", $roleName,
          "--policy-arn", "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole") | Out-Null
    $newRole = $true
}
$roleArn = ($role | ConvertFrom-Json).Role.Arn
$tables = "arn:aws:dynamodb:${Region}:${acct}:table"
$perms = @{
    Version = "2012-10-17"
    Statement = @(
        @{ Effect = "Allow"; Action = @("dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem", "dynamodb:DeleteItem", "dynamodb:Query", "dynamodb:Scan")
           Resource = @("$tables/RallyAccounts", "$tables/RallyAccounts/index/*", "$tables/RallyVehicles", "$tables/RallyVehicles/index/*",
                        "$tables/RallyRegistrations", "$tables/RallyRegistrations/index/*", "$tables/RallyShares", "$tables/RallyShares/index/*",
                        "$tables/RallySubscriptions", "$tables/RallySubscriptions/index/*", "$tables/RallyPayments", "$tables/RallySettings",
                        "$tables/RallyManage", "$tables/RallyPresence") },
        # managing a customer's controller: the request goes to its own topic only (the function checks the car is theirs)
        @{ Effect = "Allow"; Action = "iot:Publish"; Resource = "arn:aws:iot:${Region}:${acct}:topic/RALLY/CMD/*" },
        @{ Effect = "Allow"; Action = @("cognito-idp:AdminGetUser", "cognito-idp:AdminDisableUser", "cognito-idp:AdminEnableUser",
                                         "cognito-idp:AdminUserGlobalSignOut", "cognito-idp:AdminResetUserPassword",
                                         "cognito-idp:AdminSetUserMFAPreference", "cognito-idp:AdminCreateUser")
           Resource = "arn:aws:cognito-idp:${Region}:${acct}:userpool/*" },
        @{ Effect = "Allow"; Action = "lambda:InvokeFunction"; Resource = $regArn },
        @{ Effect = "Allow"; Action = @("iot:ListThingPrincipals", "iot:UpdateCertificate"); Resource = "*" },
        @{ Effect = "Allow"; Action = "sns:Publish"; Resource = @($topicArn, $contactArn) },
        # each customer's storage on the admin page: file sizes only (list, never read)
        @{ Effect = "Allow"; Action = "s3:ListBucket"; Resource = "arn:aws:s3:::rallydash-logs-$acct"
           Condition = @{ StringLike = @{ "s3:prefix" = @("rallydash/*", "video/*", "backups/*", "cars/*") } } },
        # each car's name and services, for its controller
        @{ Effect = "Allow"; Action = @("s3:GetObject", "s3:PutObject"); Resource = "arn:aws:s3:::rallydash-logs-$acct/cars/*" },
        # each car's saved settings (1.46.0): for its owner to look at while the car is off. Read only
        @{ Effect = "Allow"; Action = "s3:GetObject"; Resource = "arn:aws:s3:::rallydash-logs-$acct/backups/*" },
        # the cameras' recordings (1.45.0): short links to send one, play one or download one, and the owner's delete
        @{ Effect = "Allow"; Action = @("s3:GetObject", "s3:PutObject", "s3:DeleteObject"); Resource = "arn:aws:s3:::rallydash-logs-$acct/video/*" },
        # the apps: uploads from the admin page, short download links for subscribers
        @{ Effect = "Allow"; Action = @("s3:GetObject", "s3:PutObject"); Resource = "arn:aws:s3:::$apkBucket/apks/*" }
    )
}
Invoke-AwsCli @("iam", "put-role-policy", "--role-name", $roleName, "--policy-name", "accounts", "--policy-document", (JsonFile "perms.json" $perms)) | Out-Null
if ($newRole) { Write-Host "Waiting for the new role to be usable..."; Start-Sleep -Seconds 12 }

$zip = Join-Path $tmp "accounts.zip"
Remove-Item -Force $zip -ErrorAction SilentlyContinue
Compress-Archive -Path (Join-Path $PSScriptRoot "accounts\api.py"), (Join-Path $PSScriptRoot "accounts\billing.py"),
                      (Join-Path $PSScriptRoot "accounts\manage.py"), (Join-Path $PSScriptRoot "accounts\video.py"),
                      (Join-Path $PSScriptRoot "accounts\contact.py"), (Join-Path $PSScriptRoot "accounts\recordings.py") -DestinationPath $zip
$fn = Try-AwsCli @("lambda", "get-function", "--function-name", $FunctionName)
if (-not $fn) {
    Invoke-AwsCli @("lambda", "create-function", "--function-name", $FunctionName, "--runtime", "python3.12",
          "--handler", "api.handler", "--role", $roleArn, "--timeout", "15", "--memory-size", "256", "--zip-file", "fileb://$zip") | Out-Null
    Write-Host "Made the function $FunctionName"
} else {
    Invoke-AwsCli @("lambda", "update-function-code", "--function-name", $FunctionName, "--zip-file", "fileb://$zip") | Out-Null
    Write-Host "Updated the function $FunctionName"
}
& aws lambda wait function-active --function-name $FunctionName --profile $AwsProfile --region $Region
& aws lambda wait function-updated --function-name $FunctionName --profile $AwsProfile --region $Region
$fnArn = (Invoke-AwsCli @("lambda", "get-function", "--function-name", $FunctionName) | ConvertFrom-Json).Configuration.FunctionArn

# ---------------------------------------------------------------- 4b. the tracker data service and its role (read only)
$trackRole = "rallydash-track"
$tr = Try-AwsCli @("iam", "get-role", "--role-name", $trackRole)
if (-not $tr) {
    $trust = '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"lambda.amazonaws.com"},"Action":"sts:AssumeRole"}]}'
    $tr = Invoke-AwsCli @("iam", "create-role", "--role-name", $trackRole, "--assume-role-policy-document", (JsonFile "trust.json" $trust))
    Invoke-AwsCli @("iam", "attach-role-policy", "--role-name", $trackRole,
          "--policy-arn", "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole") | Out-Null
    Write-Host "Waiting for the new role to be usable..."; Start-Sleep -Seconds 12
}
$trackRoleArn = ($tr | ConvertFrom-Json).Role.Arn
$trackPerms = @{ Version = "2012-10-17"; Statement = @(
    @{ Effect = "Allow"; Action = @("dynamodb:GetItem", "dynamodb:Query", "dynamodb:Scan")
       Resource = @("$tables/rally_tracker", "$tables/RallyVehicles", "$tables/RallyVehicles/index/*", "$tables/RallyAccounts",
                    "$tables/RallyAccounts/index/*", "$tables/RallyShares", "$tables/RallyShares/index/*",
                    "$tables/RallySubscriptions", "$tables/RallySettings") }) }
Invoke-AwsCli @("iam", "put-role-policy", "--role-name", $trackRole, "--policy-name", "track", "--policy-document", (JsonFile "tperms.json" $trackPerms)) | Out-Null
$tzip = Join-Path $tmp "track.zip"
Remove-Item -Force $tzip -ErrorAction SilentlyContinue
Compress-Archive -Path (Join-Path $PSScriptRoot "track\track.py") -DestinationPath $tzip
if (-not (Try-AwsCli @("lambda", "get-function", "--function-name", $TrackFunction))) {
    Invoke-AwsCli @("lambda", "create-function", "--function-name", $TrackFunction, "--runtime", "python3.12",
          "--handler", "track.handler", "--role", $trackRoleArn, "--timeout", "29", "--memory-size", "512", "--zip-file", "fileb://$tzip") | Out-Null
    Write-Host "Made the function $TrackFunction"
} else {
    Invoke-AwsCli @("lambda", "update-function-code", "--function-name", $TrackFunction, "--zip-file", "fileb://$tzip") | Out-Null
    Write-Host "Updated the function $TrackFunction"
}
& aws lambda wait function-active --function-name $TrackFunction --profile $AwsProfile --region $Region
& aws lambda wait function-updated --function-name $TrackFunction --profile $AwsProfile --region $Region
$trackArn = (Invoke-AwsCli @("lambda", "get-function", "--function-name", $TrackFunction) | ConvertFrom-Json).Configuration.FunctionArn

# ---------------------------------------------------------------- 5. Cognito
$pools = (Invoke-AwsCli @("cognito-idp", "list-user-pools", "--max-results", "60") | ConvertFrom-Json).UserPools
$poolId = ($pools | Where-Object { $_.Name -eq $PoolName } | Select-Object -First 1).Id
if (-not $poolId) {
    # allow Cognito to call the function when an account confirms its email
    Try-AwsCli @("lambda", "add-permission", "--function-name", $FunctionName, "--statement-id", "cognito-post-confirmation",
        "--action", "lambda:InvokeFunction", "--principal", "cognito-idp.amazonaws.com",
        "--source-arn", "arn:aws:cognito-idp:${Region}:${acct}:userpool/*") | Out-Null
    $poolDef = @{
        PoolName = $PoolName
        UsernameAttributes = @("email")
        AutoVerifiedAttributes = @("email")
        # two-factor is switched on just after (authenticator apps only): Cognito won't make a pool with it on
        # unless SMS is set up too
        DeletionProtection = "ACTIVE"
        Policies = @{ PasswordPolicy = @{ MinimumLength = 6; RequireUppercase = $true; RequireLowercase = $true; RequireNumbers = $true
                                          RequireSymbols = $false; TemporaryPasswordValidityDays = 7 } }
        AccountRecoverySetting = @{ RecoveryMechanisms = @(@{ Priority = 1; Name = "verified_email" }) }
        AdminCreateUserConfig = @{ AllowAdminCreateUserOnly = $false
            InviteMessageTemplate = @{ EmailSubject = "Your RallyDash account"
                EmailMessage = "Your RallyDash account is ready. Sign in at https://$Domain with {username} and this temporary password: {####}" } }
        VerificationMessageTemplate = @{ DefaultEmailOption = "CONFIRM_WITH_CODE"; EmailSubject = "Your RallyDash code"
            EmailMessage = "Your RallyDash code is {####}" }
        UsernameConfiguration = @{ CaseSensitive = $false }
        LambdaConfig = @{ PostConfirmation = $fnArn }
    }
    $poolId = (Invoke-AwsCli @("cognito-idp", "create-user-pool", "--cli-input-json", (JsonFile "pool.json" $poolDef)) | ConvertFrom-Json).UserPool.Id
    Invoke-AwsCli @("cognito-idp", "set-user-pool-mfa-config", "--user-pool-id", $poolId,
          "--software-token-mfa-configuration", "Enabled=true", "--mfa-configuration", "OPTIONAL") | Out-Null
    Invoke-AwsCli @("cognito-idp", "create-group", "--user-pool-id", $poolId, "--group-name", "admins",
          "--description", "RallyDash admins: the admin page (two-factor sign-in required)") | Out-Null
    Write-Host "Made the Cognito user pool $poolId"
}
# the two sign-in clients: the account site and the Rally Tracker, both through the shared sign-in page (OAuth code + PKCE)
$clients = (Invoke-AwsCli @("cognito-idp", "list-user-pool-clients", "--user-pool-id", $poolId, "--max-results", "60") | ConvertFrom-Json).UserPoolClients
function Ensure-Client([string]$name, [string[]]$callbacks, [string]$logout, [int]$refreshHours) {
    $def = @{
        UserPoolId = $poolId; ClientName = $name
        ExplicitAuthFlows = @("ALLOW_REFRESH_TOKEN_AUTH")
        PreventUserExistenceErrors = "ENABLED"; EnableTokenRevocation = $true
        AccessTokenValidity = 60; IdTokenValidity = 60; RefreshTokenValidity = $refreshHours
        TokenValidityUnits = @{ AccessToken = "minutes"; IdToken = "minutes"; RefreshToken = "hours" }
        ReadAttributes = @("email", "email_verified"); WriteAttributes = @("email")
        AllowedOAuthFlowsUserPoolClient = $true; AllowedOAuthFlows = @("code")
        AllowedOAuthScopes = @("openid", "email", "aws.cognito.signin.user.admin")
        CallbackURLs = $callbacks; LogoutURLs = @($logout); SupportedIdentityProviders = @("COGNITO")
    }
    $id = ($clients | Where-Object { $_.ClientName -eq $name } | Select-Object -First 1).ClientId
    if ($id) {
        $def.ClientId = $id        # an update replaces every setting, so all of them are given
        Invoke-AwsCli @("cognito-idp", "update-user-pool-client", "--cli-input-json", (JsonFile "client.json" $def)) | Out-Null
        return $id
    }
    $def.GenerateSecret = $false
    $id = (Invoke-AwsCli @("cognito-idp", "create-user-pool-client", "--cli-input-json", (JsonFile "client.json" $def)) | ConvertFrom-Json).UserPoolClient.ClientId
    Write-Host "Made the sign-in client '$name'"
    return $id
}
$clientId = Ensure-Client "site" @("https://$Domain/") "https://$Domain/" 12
$trackerClientId = Ensure-Client "tracker" @("$TrackerUrl/") "$TrackerUrl/" 24
$fnEnv = @{ Variables = @{ USER_POOL_ID = $poolId; REGISTRATION_FUNCTION = $RegistrationFunction; ADMIN_TOPIC = $topicArn; CONTACT_TOPIC = $contactArn
                            SITE_URL = "https://$Domain"; TRACKER_URL = "$TrackerUrl/"; LOG_BUCKET = "rallydash-logs-$acct"
                            APK_BUCKET = $apkBucket; IOT_ENDPOINT = $iotEndpoint } }
# 20 s: a request to a controller waits up to about 10 s for its answer
Invoke-AwsCli @("lambda", "update-function-configuration", "--function-name", $FunctionName, "--environment", (JsonFile "env.json" $fnEnv),
                "--timeout", "20") | Out-Null
& aws lambda wait function-updated --function-name $FunctionName --profile $AwsProfile --region $Region

# the monthly renewals: once a day, the function charges what's due (simulated)
$rule = Invoke-AwsCli @("events", "put-rule", "--name", "rallydash-renewals", "--schedule-expression", "cron(17 3 * * ? *)",
              "--description", "RallyDash: renew subscriptions that are due (simulated payments)") | ConvertFrom-Json
Invoke-AwsCli @("events", "put-targets", "--rule", "rallydash-renewals", "--targets", "Id=accounts,Arn=$fnArn") | Out-Null
$null = Try-AwsCli @("lambda", "add-permission", "--function-name", $FunctionName, "--statement-id", "daily-renewals",
                     "--action", "lambda:InvokeFunction", "--principal", "events.amazonaws.com", "--source-arn", $rule.RuleArn)

$adminMade = $false
# the first admin: Cognito emails them a temporary password; they choose their own at first sign-in
if ($AdminEmail) {
    $u = Try-AwsCli @("cognito-idp", "admin-get-user", "--user-pool-id", $poolId, "--username", $AdminEmail)
    if (-not $u) {
        Invoke-AwsCli @("cognito-idp", "admin-create-user", "--user-pool-id", $poolId, "--username", $AdminEmail,
              "--user-attributes", "Name=email,Value=$AdminEmail", "Name=email_verified,Value=true", "--desired-delivery-mediums", "EMAIL") | Out-Null
        Write-Host "Made the admin ${AdminEmail}: Cognito has emailed a temporary password."
        $adminMade = $true
        $u = Invoke-AwsCli @("cognito-idp", "admin-get-user", "--user-pool-id", $poolId, "--username", $AdminEmail)
    }
    Invoke-AwsCli @("cognito-idp", "admin-add-user-to-group", "--user-pool-id", $poolId, "--username", $AdminEmail, "--group-name", "admins") | Out-Null
    $sub = (($u | ConvertFrom-Json).UserAttributes | Where-Object { $_.Name -eq "sub" }).Value
    $item = @{ sub = @{ S = $sub }; email = @{ S = $AdminEmail }; status = @{ S = "approved" }; approved = @{ S = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ") } }
    Invoke-AwsCli @("dynamodb", "put-item", "--table-name", "RallyAccounts", "--item", (JsonFile "admin.json" $item)) | Out-Null
}

# ---------------------------------------------------------------- 6. the HTTP API
$apiName = "rallydash-accounts"
$api = (Invoke-AwsCli @("apigatewayv2", "get-apis") | ConvertFrom-Json).Items | Where-Object { $_.Name -eq $apiName } | Select-Object -First 1
if (-not $api) {
    $api = Invoke-AwsCli @("apigatewayv2", "create-api", "--name", $apiName, "--protocol-type", "HTTP") | ConvertFrom-Json
    Invoke-AwsCli @("apigatewayv2", "create-stage", "--api-id", $api.ApiId, "--stage-name", '$default', "--auto-deploy",
          "--default-route-settings", "ThrottlingBurstLimit=20,ThrottlingRateLimit=10") | Out-Null
    Write-Host "Made the HTTP API"
}
$apiId = $api.ApiId
$integrations = (Invoke-AwsCli @("apigatewayv2", "get-integrations", "--api-id", $apiId) | ConvertFrom-Json).Items
function Integration([string]$arn) {
    $i = $integrations | Where-Object { $_.IntegrationUri -eq $arn } | Select-Object -First 1
    if ($i) { return $i.IntegrationId }
    return (Invoke-AwsCli @("apigatewayv2", "create-integration", "--api-id", $apiId, "--integration-type", "AWS_PROXY",
              "--integration-uri", $arn, "--payload-format-version", "2.0") | ConvertFrom-Json).IntegrationId
}
$accInt = Integration $fnArn
$regInt = Integration $regArn
$trackInt = Integration $trackArn
$auths = (Invoke-AwsCli @("apigatewayv2", "get-authorizers", "--api-id", $apiId) | ConvertFrom-Json).Items
$authId = ($auths | Where-Object { $_.Name -eq "cognito" } | Select-Object -First 1).AuthorizerId
$jwt = @{ Audience = @($clientId, $trackerClientId); Issuer = "https://cognito-idp.$Region.amazonaws.com/$poolId" }
if (-not $authId) {
    $authId = (Invoke-AwsCli @("apigatewayv2", "create-authorizer", "--api-id", $apiId, "--name", "cognito", "--authorizer-type", "JWT",
                 "--identity-source", '$request.header.Authorization', "--jwt-configuration", (JsonFile "jwt.json" $jwt)) | ConvertFrom-Json).AuthorizerId
} else {
    Invoke-AwsCli @("apigatewayv2", "update-authorizer", "--api-id", $apiId, "--authorizer-id", $authId, "--jwt-configuration", (JsonFile "jwt.json" $jwt)) | Out-Null
}
$routes = (Invoke-AwsCli @("apigatewayv2", "get-routes", "--api-id", $apiId) | ConvertFrom-Json).Items
$signedIn = @("GET /api/me", "GET /api/cars", "GET /api/codes", "POST /api/cars/code", "POST /api/cars/rename", "POST /api/codes/cancel",
              "GET /api/admin/accounts", "POST /api/admin/accounts/approve", "POST /api/admin/accounts/suspend", "GET /api/admin/cars",
              "POST /api/admin/cars/disable", "POST /api/admin/cars/enable", "GET /api/admin/codes",
              "POST /api/admin/codes/cancel", "GET /api/admin/customers", "POST /api/admin/customer",
              "POST /api/admin/customer/reset-password", "POST /api/admin/customer/reset-mfa", "POST /api/admin/customer/sign-out",
              "POST /api/admin/cars/replace", "GET /api/link",
              "POST /api/link/new", "POST /api/link/off", "POST /api/manage/request", "POST /api/manage/status", "POST /api/manage/saved",
              "GET /api/shop", "POST /api/cars/new", "POST /api/checkout", "POST /api/subscriptions/cancel", "POST /api/subscriptions/resume",
              "GET /api/payments", "POST /api/download", "GET /api/admin/prices", "POST /api/admin/prices", "GET /api/admin/apks",
              "POST /api/admin/apks/upload", "POST /api/admin/apks/done", "POST /api/admin/billing/fail", "POST /api/admin/billing/renew",
              "POST /api/admin/billing/free", "POST /api/recordings", "POST /api/recordings/link", "POST /api/recordings/delete", "GET /api/install-link", "POST /api/install-link")
foreach ($rk in $signedIn) {
    if (-not ($routes | Where-Object { $_.RouteKey -eq $rk })) {
        Invoke-AwsCli @("apigatewayv2", "create-route", "--api-id", $apiId, "--route-key", $rk, "--target", "integrations/$accInt",
              "--authorization-type", "JWT", "--authorizer-id", $authId) | Out-Null
    }
}
# public routes, no sign-in: the old install links (now a page saying they are replaced) and each car's set-up page
foreach ($rk in @("GET /api/install/{token}", "GET /api/setup/{code}", "GET /api/setup/{code}/app", "POST /api/video/auth", "POST /api/video/upload", "POST /api/contact")) {
    # no sign-in: the old install links (which now say they're replaced), and each car's controller set-up page, whose
    # registration code in the address is checked by the function
    if (-not ($routes | Where-Object { $_.RouteKey -eq $rk })) {
        Invoke-AwsCli @("apigatewayv2", "create-route", "--api-id", $apiId, "--route-key", $rk, "--target", "integrations/$accInt") | Out-Null
    }
}
# taken away: moving cars between accounts (it would hand a car's tracking to someone else), and sharing a car with
# another account (1.15.0: a public link shows a car to anyone instead)
foreach ($old in @("POST /api/admin/cars/assign", "POST /api/cars/share", "POST /api/cars/unshare")) {
    $r = $routes | Where-Object { $_.RouteKey -eq $old }
    if ($r) { Invoke-AwsCli @("apigatewayv2", "delete-route", "--api-id", $apiId, "--route-id", $r.RouteId) | Out-Null; Write-Host "Removed the route $old" }
}
# the tracker's data: signed in, or through a public link (no sign-in: the link's token is checked by the function)
foreach ($what in @("vehicles", "location", "history", "sessions", "video")) {
    if (-not ($routes | Where-Object { $_.RouteKey -eq "GET /api/track/$what" })) {
        Invoke-AwsCli @("apigatewayv2", "create-route", "--api-id", $apiId, "--route-key", "GET /api/track/$what", "--target", "integrations/$trackInt",
              "--authorization-type", "JWT", "--authorizer-id", $authId) | Out-Null
    }
    if (-not ($routes | Where-Object { $_.RouteKey -eq "GET /api/public/{token}/$what" })) {
        Invoke-AwsCli @("apigatewayv2", "create-route", "--api-id", $apiId, "--route-key", "GET /api/public/{token}/$what", "--target", "integrations/$trackInt") | Out-Null
    }
}
# the Rally Tracker calls this API from its own address: allow that one, and nothing else
$cors = @{ AllowOrigins = @($TrackerUrl); AllowMethods = @("GET", "POST", "OPTIONS"); AllowHeaders = @("authorization", "content-type"); MaxAge = 600 }
Invoke-AwsCli @("apigatewayv2", "update-api", "--api-id", $apiId, "--cors-configuration", (JsonFile "cors.json" $cors)) | Out-Null
# live tracking polls once a second per viewer
Invoke-AwsCli @("apigatewayv2", "update-stage", "--api-id", $apiId, "--stage-name", '$default',
      "--default-route-settings", "ThrottlingBurstLimit=200,ThrottlingRateLimit=100") | Out-Null
if (-not ($routes | Where-Object { $_.RouteKey -eq "POST /api/car/register" })) {
    Invoke-AwsCli @("apigatewayv2", "create-route", "--api-id", $apiId, "--route-key", "POST /api/car/register", "--target", "integrations/$regInt") | Out-Null
}
foreach ($pair in @(@($FunctionName, "accounts-api"), @($RegistrationFunction, "accounts-api-register"), @($TrackFunction, "accounts-api-track"))) {
    Try-AwsCli @("lambda", "add-permission", "--function-name", $pair[0], "--statement-id", $pair[1], "--action", "lambda:InvokeFunction",
        "--principal", "apigateway.amazonaws.com", "--source-arn", "arn:aws:execute-api:${Region}:${acct}:$apiId/*/*") | Out-Null
}
$apiHost = "$apiId.execute-api.$Region.amazonaws.com"

# ---------------------------------------------------------------- 7. the certificate (us-east-1, for CloudFront) and DNS
$zones = (Invoke-AwsCli @("route53", "list-hosted-zones-by-name", "--dns-name", "$parent.") | ConvertFrom-Json).HostedZones
$zoneId = ($zones | Where-Object { $_.Name -eq "$parent." -and -not $_.Config.PrivateZone } | Select-Object -First 1).Id
function Dns([string]$name, [string]$type, [string]$value, $alias) {
    if ($zoneId) {
        $rr = @{ Name = $name; Type = $type }
        if ($alias) { $rr.AliasTarget = $alias } else { $rr.TTL = 300; $rr.ResourceRecords = @(@{ Value = $value }) }
        $chg = @{ Changes = @(@{ Action = "UPSERT"; ResourceRecordSet = $rr }) }
        Invoke-AwsCli @("route53", "change-resource-record-sets", "--hosted-zone-id", $zoneId, "--change-batch", (JsonFile "dns.json" $chg)) | Out-Null
        Write-Host "  DNS (Route 53): $name $type"
        return $true
    }
    Write-Host ""
    Write-Host "  Add this DNS record where $parent's DNS is managed:" -ForegroundColor Yellow
    Write-Host "    Name:  $name" -ForegroundColor Yellow
    Write-Host "    Type:  $type" -ForegroundColor Yellow
    Write-Host "    Value: $value" -ForegroundColor Yellow
    return $false
}
function Ensure-Cert([string]$name) {
    $certs = (Invoke-AwsCli @("acm", "list-certificates") "us-east-1" | ConvertFrom-Json).CertificateSummaryList
    $arn = ($certs | Where-Object { $_.DomainName -eq $name -and $_.Status -in @("ISSUED", "PENDING_VALIDATION") } | Select-Object -First 1).CertificateArn
    if (-not $arn) {
        $arn = (Invoke-AwsCli @("acm", "request-certificate", "--domain-name", $name, "--validation-method", "DNS") "us-east-1" | ConvertFrom-Json).CertificateArn
        Write-Host "Asked for a certificate for $name"
        Start-Sleep -Seconds 8
    }
    $cert = (Invoke-AwsCli @("acm", "describe-certificate", "--certificate-arn", $arn) "us-east-1" | ConvertFrom-Json).Certificate
    if ($cert.Status -ne "ISSUED") {
        $v = $cert.DomainValidationOptions[0].ResourceRecord
        while (-not $v) { Start-Sleep -Seconds 5; $v = ((Invoke-AwsCli @("acm", "describe-certificate", "--certificate-arn", $arn) "us-east-1" | ConvertFrom-Json).Certificate.DomainValidationOptions[0].ResourceRecord) }
        Write-Host "The certificate needs a DNS record to prove $name is yours:"
        Dns $v.Name $v.Type $v.Value $null | Out-Null
        Write-Host "Waiting for AWS to see it (usually a few minutes; up to 30)..."
        $until = (Get-Date).AddMinutes(30)
        do {
            Start-Sleep -Seconds 30
            $st = (Invoke-AwsCli @("acm", "describe-certificate", "--certificate-arn", $arn) "us-east-1" | ConvertFrom-Json).Certificate.Status
            Write-Host "  certificate for ${name}: $st"
        } while ($st -ne "ISSUED" -and (Get-Date) -lt $until)
        if ($st -ne "ISSUED") { throw "The certificate for $name isn't issued yet. Check the DNS record, then run this script again: it carries on from here." }
    }
    return $arn
}
$certArn = Ensure-Cert $Domain

# ---------------------------------------------------------------- 7b. the shared sign-in page: auth.rally-tracker.co.uk
$aliasZone = "Z2FDTNDATAQYW2"     # CloudFront's fixed zone (Cognito's sign-in domain is served by CloudFront too)
$poolInfo = (Invoke-AwsCli @("cognito-idp", "describe-user-pool", "--user-pool-id", $poolId) | ConvertFrom-Json).UserPool
# managed login (version 2) needs the Essentials plan or above; the Lite plan gets the classic sign-in page
$loginVersion = if ($poolInfo.UserPoolTier -eq "LITE") { 1 } else { 2 }
if (-not $poolInfo.CustomDomain) {
    $authCert = Ensure-Cert $AuthDomain
    $d = Invoke-AwsCli @("cognito-idp", "create-user-pool-domain", "--user-pool-id", $poolId, "--domain", $AuthDomain,
          "--managed-login-version", "$loginVersion", "--custom-domain-config", "CertificateArn=$authCert") | ConvertFrom-Json
    $authCf = $d.CloudFrontDomain
    Write-Host "Made the sign-in page $AuthDomain (it takes up to 15 minutes to work everywhere)"
} else {
    $authCf = (Invoke-AwsCli @("cognito-idp", "describe-user-pool-domain", "--domain", $AuthDomain) | ConvertFrom-Json).DomainDescription.CloudFrontDistribution
}
Write-Host "Pointing $AuthDomain at the sign-in page:"
if (-not (Dns $AuthDomain "A" $authCf @{ HostedZoneId = $aliasZone; DNSName = $authCf; EvaluateTargetHealth = $false })) {
    Write-Host "  (as a CNAME: Type CNAME, Value $authCf)" -ForegroundColor Yellow
}
if ($loginVersion -eq 2) {
    # each app's sign-in page needs a style; Cognito's own look
    foreach ($cid in @($clientId, $trackerClientId)) {
        if (-not (Try-AwsCli @("cognito-idp", "describe-managed-login-branding-by-client", "--user-pool-id", $poolId, "--client-id", $cid))) {
            Invoke-AwsCli @("cognito-idp", "create-managed-login-branding", "--user-pool-id", $poolId, "--client-id", $cid,
                  "--use-cognito-provided-values") | Out-Null
        }
    }
}

# ---------------------------------------------------------------- 8. the pages' bucket, and CloudFront
$bucket = "rallydash-account-site-$acct"
if (-not (Try-AwsCli @("s3api", "head-bucket", "--bucket", $bucket))) {
    Invoke-AwsCli @("s3api", "create-bucket", "--bucket", $bucket, "--create-bucket-configuration", "LocationConstraint=$Region") | Out-Null
    Invoke-AwsCli @("s3api", "put-public-access-block", "--bucket", $bucket, "--public-access-block-configuration",
          "BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true") | Out-Null
    Write-Host "Made the private bucket $bucket"
}
$oacs = (Invoke-AwsCli @("cloudfront", "list-origin-access-controls") | ConvertFrom-Json).OriginAccessControlList.Items
$oacId = ($oacs | Where-Object { $_.Name -eq "rallydash-account-site" } | Select-Object -First 1).Id
if (-not $oacId) {
    $oac = @{ Name = "rallydash-account-site"; Description = "RallyDash account site pages"; SigningProtocol = "sigv4"; SigningBehavior = "always"; OriginAccessControlOriginType = "s3" }
    $oacId = (Invoke-AwsCli @("cloudfront", "create-origin-access-control", "--origin-access-control-config", (JsonFile "oac.json" $oac)) | ConvertFrom-Json).OriginAccessControl.Id
}
$hps = (Invoke-AwsCli @("cloudfront", "list-response-headers-policies", "--type", "custom") | ConvertFrom-Json).ResponseHeadersPolicyList.Items
$hpId = ($hps | Where-Object { $_.ResponseHeadersPolicy.ResponseHeadersPolicyConfig.Name -eq "rallydash-account-headers" } | Select-Object -First 1).ResponseHeadersPolicy.Id
$csp = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; media-src https://rallydash-logs-$acct.s3.$Region.amazonaws.com; connect-src 'self' https://cognito-idp.$Region.amazonaws.com https://$AuthDomain https://$apkBucket.s3.$Region.amazonaws.com; " +
       "frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'; upgrade-insecure-requests"
$hp = @{
    Name = "rallydash-account-headers"; Comment = "RallyDash account site"
    SecurityHeadersConfig = @{
        ContentSecurityPolicy = @{ ContentSecurityPolicy = $csp; Override = $true }
        StrictTransportSecurity = @{ AccessControlMaxAgeSec = 63072000; IncludeSubdomains = $false; Preload = $false; Override = $true }
        FrameOptions = @{ FrameOption = "DENY"; Override = $true }
        ContentTypeOptions = @{ Override = $true }
        ReferrerPolicy = @{ ReferrerPolicy = "no-referrer"; Override = $true }
    }
    CustomHeadersConfig = @{ Quantity = 1; Items = @(@{ Header = "Permissions-Policy"; Value = "camera=(), microphone=(), geolocation=(), payment=()"; Override = $true }) }
}
if (-not $hpId) {
    $hpId = (Invoke-AwsCli @("cloudfront", "create-response-headers-policy", "--response-headers-policy-config", (JsonFile "hp.json" $hp)) | ConvertFrom-Json).ResponseHeadersPolicy.Id
} else {
    # kept up to date (the sign-in page's address was added in 1.1.0)
    $etag = (Invoke-AwsCli @("cloudfront", "get-response-headers-policy", "--id", $hpId) | ConvertFrom-Json).ETag
    Invoke-AwsCli @("cloudfront", "update-response-headers-policy", "--id", $hpId, "--if-match", $etag,
          "--response-headers-policy-config", (JsonFile "hp.json" $hp)) | Out-Null
}

$dists = (Invoke-AwsCli @("cloudfront", "list-distributions") | ConvertFrom-Json).DistributionList.Items
$dist = $dists | Where-Object { $_.Comment -eq "rallydash-account" } | Select-Object -First 1
if (-not $dist) {
    $ref = "rallydash-account-" + [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    $cfg = @{
        CallerReference = $ref; Comment = "rallydash-account"; Enabled = $true; DefaultRootObject = "index.html"
        Aliases = @{ Quantity = 1; Items = @($Domain) }
        HttpVersion = "http2and3"; PriceClass = "PriceClass_100"; IsIPV6Enabled = $true
        ViewerCertificate = @{ ACMCertificateArn = $certArn; SSLSupportMethod = "sni-only"; MinimumProtocolVersion = "TLSv1.2_2021" }
        Origins = @{ Quantity = 2; Items = @(
            @{ Id = "pages"; DomainName = "$bucket.s3.$Region.amazonaws.com"; OriginAccessControlId = $oacId; S3OriginConfig = @{ OriginAccessIdentity = "" } },
            @{ Id = "api"; DomainName = $apiHost; CustomOriginConfig = @{ HTTPPort = 80; HTTPSPort = 443; OriginProtocolPolicy = "https-only"
                OriginSslProtocols = @{ Quantity = 1; Items = @("TLSv1.2") } } }) }
        DefaultCacheBehavior = @{ TargetOriginId = "pages"; ViewerProtocolPolicy = "redirect-to-https"; Compress = $true
            CachePolicyId = "658327ea-f89d-4fab-a63d-7e88639e58f6"; ResponseHeadersPolicyId = $hpId
            AllowedMethods = @{ Quantity = 2; Items = @("GET", "HEAD"); CachedMethods = @{ Quantity = 2; Items = @("GET", "HEAD") } } }
        CacheBehaviors = @{ Quantity = 1; Items = @(@{ PathPattern = "/api/*"; TargetOriginId = "api"; ViewerProtocolPolicy = "https-only"; Compress = $true
            CachePolicyId = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad"; OriginRequestPolicyId = "b689b0a8-53d0-40ab-baf2-68738e2966ac"
            ResponseHeadersPolicyId = $hpId
            AllowedMethods = @{ Quantity = 7; Items = @("GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"); CachedMethods = @{ Quantity = 2; Items = @("GET", "HEAD") } } }) }
    }
    $dist = (Invoke-AwsCli @("cloudfront", "create-distribution", "--distribution-config", (JsonFile "dist.json" $cfg)) | ConvertFrom-Json).Distribution
    Write-Host "Made the CloudFront distribution (it takes 5 to 15 minutes to be ready everywhere)"
}
$distId = $dist.Id
$distDomain = $dist.DomainName
$policy = @{ Version = "2012-10-17"; Statement = @(@{ Sid = "CloudFrontOnly"; Effect = "Allow"; Principal = @{ Service = "cloudfront.amazonaws.com" }
    Action = "s3:GetObject"; Resource = "arn:aws:s3:::$bucket/*"
    Condition = @{ StringEquals = @{ "AWS:SourceArn" = "arn:aws:cloudfront::${acct}:distribution/$distId" } } }) }
Invoke-AwsCli @("s3api", "put-bucket-policy", "--bucket", $bucket, "--policy", (JsonFile "bucket.json" $policy)) | Out-Null

# ---------------------------------------------------------------- 9. the pages
$site = Join-Path $PSScriptRoot "accounts\site"
$cfgJs = "// Made by setup-accounts.ps1. Not secret: a Cognito app client ID is public.`nwindow.RD_CONFIG = { region: `"$Region`", clientId: `"$clientId`", authDomain: `"$AuthDomain`", api: `"/api`" };`n"
[IO.File]::WriteAllText((Join-Path $site "config.js"), $cfgJs, (New-Object Text.UTF8Encoding $false))
Invoke-AwsCli @("s3", "sync", $site, "s3://$bucket/", "--delete", "--cache-control", "no-cache") | Out-Null
# Each file's type set here, not guessed: on Windows the CLI takes types from the registry, which often calls .js
# "text/plain", and the site forbids browsers from running a script labelled so (a blank page).
$types = @{ ".html" = "text/html; charset=utf-8"; ".js" = "text/javascript; charset=utf-8"; ".css" = "text/css; charset=utf-8"
            ".svg" = "image/svg+xml"; ".png" = "image/png"; ".ico" = "image/x-icon"; ".json" = "application/json"; ".txt" = "text/plain; charset=utf-8" }
foreach ($f in Get-ChildItem -Path $site -Recurse -File) {
    $key = $f.FullName.Substring($site.Length).TrimStart("\", "/").Replace("\", "/")
    $t = $types[$f.Extension.ToLower()]
    if (-not $t) { continue }
    Invoke-AwsCli @("s3", "cp", "s3://$bucket/$key", "s3://$bucket/$key", "--metadata-directive", "REPLACE",
                    "--content-type", $t, "--cache-control", "no-cache") | Out-Null
}
Invoke-AwsCli @("cloudfront", "create-invalidation", "--distribution-id", $distId, "--paths", "/*") | Out-Null
Write-Host "Uploaded the pages"

# ---------------------------------------------------------------- 10. the address
Write-Host "Pointing $Domain at CloudFront:"
$aliasTarget = @{ HostedZoneId = "Z2FDTNDATAQYW2"; DNSName = $distDomain; EvaluateTargetHealth = $false }   # CloudFront's fixed zone
if (-not (Dns $Domain "A" $distDomain $aliasTarget)) {
    Write-Host "  (or, if your DNS can't do that name as a CNAME, ask it for an ALIAS/ANAME to $distDomain)" -ForegroundColor Yellow
    Write-Host "  For a CNAME, use Type CNAME and Value $distDomain" -ForegroundColor Yellow
} else {
    Dns $Domain "AAAA" $distDomain $aliasTarget | Out-Null
}
# ---------------------------------------------------------------- 11. the Rally Tracker's sign-in client, in its settings
if ($TrackerFolder) {
    $sg = Join-Path $TrackerFolder "js\setglobal.js"
    if (-not (Test-Path $sg)) { throw "No js\setglobal.js in $TrackerFolder" }
    $text = [IO.File]::ReadAllText($sg)
    if ($text -notmatch 'var rd_client_id = "[^"]*";') { throw "$sg has no rd_client_id line: is it Rally Tracker 3.37 or later?" }
    $text = $text -replace 'var rd_client_id = "[^"]*";', "var rd_client_id = `"$trackerClientId`";"
    [IO.File]::WriteAllText($sg, $text, (New-Object Text.UTF8Encoding $false))
    Write-Host "Wrote the tracker's sign-in client ID into $sg"
}
# every car's file again, so each has what this version adds (1.34.0: its live video address, with the Camera service)
$carsOut = Join-Path $tmp "cars-out.json"
$cin = Join-Path $tmp "cars-in.json"
[IO.File]::WriteAllText($cin, '{"rallydash":"cars"}', (New-Object Text.UTF8Encoding $false))
& { $ErrorActionPreference = "Continue"; & aws lambda invoke --function-name $FunctionName --payload "fileb://$cin" $carsOut --profile $AwsProfile --region $Region --output json | Out-Null }
if ($LASTEXITCODE -eq 0 -and (Test-Path $carsOut)) { Write-Host ("Cars' files brought up to date: " + ((Get-Content $carsOut -Raw | ConvertFrom-Json).written)) }
else { Write-Warning "Couldn't bring the cars' files up to date (each updates at its next change)" }
Remove-Item -Recurse -Force $tmp

Write-Host ""
Write-Host "Done."
Write-Host "  Site:                https://$Domain   (until DNS is in place: https://$distDomain)"
Write-Host "  Controllers register: https://$Domain/api/car/register   (RallyDash 2.4.0's default)"
Write-Host "  Cognito user pool:   $poolId"
Write-Host "  Sign-in page:        https://$AuthDomain   (shared by this site and the Rally Tracker)"
Write-Host "  Tracker data:        https://$Domain/api/track/...   and   /api/public/<link>/..."
Write-Host "  Tracker sign-in client ID: $trackerClientId" -ForegroundColor Cyan
if (-not $TrackerFolder) {
    Write-Host "    Put it in the Rally Tracker's js\setglobal.js (var rd_client_id), or run this again with -TrackerFolder <its folder>."
}
if ($AdminEmail -and $adminMade) {
    Write-Host ""
    Write-Host "Next: sign in at https://$Domain as $AdminEmail with the temporary password Cognito emailed,"
    Write-Host "choose your password, then Account > Two-factor sign-in (needed for the admin page)."
}
$emailCfg = (Invoke-AwsCli @("cognito-idp", "describe-user-pool", "--user-pool-id", $poolId) | ConvertFrom-Json).UserPool.EmailConfiguration
if ($emailCfg.EmailSendingAccount -ne "DEVELOPER") {
    Write-Host "Cognito sends its emails from no-reply@verificationemail.com, up to 50 a day: the signin step (update-sign-in.ps1) changes that."
}
