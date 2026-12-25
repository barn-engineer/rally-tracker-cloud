# Sign-in settings for the RallyDash user pool: the password length, and emails from your own address (which also
# allows two-factor codes by email).
#
#   powershell -ExecutionPolicy Bypass -File .\update-sign-in.ps1                 (6-character passwords, and email)
#   powershell -ExecutionPolicy Bypass -File .\update-sign-in.ps1 -NoEmail        (only the password length)
#
# What it does:
#   1. Saves the user pool's current settings to a file here (user-pool-backup-<date>.json), before changing anything.
#   2. Email: proves rally-tracker.co.uk to Amazon SES (DNS records in Route 53), so Cognito can send from
#      no-reply@rally-tracker.co.uk instead of no-reply@verificationemail.com (and without its 50-a-day limit).
#      If SES is still in its test mode (it then only emails verified addresses), it offers to ask AWS for normal
#      sending, showing you the request first.
#   3. Changes the password minimum and (once the domain is verified) the email sender, keeping every other setting:
#      Cognito's update replaces all of a pool's settings, so this script sends back everything it read.
#   4. Two-factor: optional, with an authenticator app and (once email is set up) codes by email.
#   5. Shows the settings after, to compare.
# Safe to run again: if the domain isn't verified yet, run it again later and it carries on.

param(
    [int]$MinPasswordLength = 6,
    [switch]$NoEmail,
    [string]$MailDomain = "rally-tracker.co.uk",
    [string]$FromAddress = "no-reply@rally-tracker.co.uk",
    [string]$FromName = "RallyDash",
    [string]$AwsProfile = "rallytracker",
    [string]$Region = "eu-west-1",
    [string]$ExpectAccount = "781962120734",
    [string]$PoolName = "rallydash-accounts",
    [string]$ContactEmail = ""
)
$ErrorActionPreference = "Stop"
if ($MinPasswordLength -lt 6 -or $MinPasswordLength -gt 99) { throw "Cognito allows a minimum of 6 to 99 characters." }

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
$tmp = (New-Item -ItemType Directory -Force -Path (Join-Path $env:TEMP "rallydash-sign-in")).FullName
function JsonFile([string]$file, $obj) {
    $p = Join-Path $tmp $file
    $text = if ($obj -is [string]) { $obj } else { $obj | ConvertTo-Json -Depth 30 -Compress }
    [IO.File]::WriteAllText($p, $text, (New-Object Text.UTF8Encoding $false))
    return "file://$p"
}

# ---------------------------------------------------------------- the right account, the pool, a backup
$acct = (Invoke-AwsCli @("sts", "get-caller-identity") | ConvertFrom-Json).Account
if ($acct -ne $ExpectAccount) { throw "Profile '$AwsProfile' is account $acct, not the rally tracker account $ExpectAccount." }
$pools = (Invoke-AwsCli @("cognito-idp", "list-user-pools", "--max-results", "60") | ConvertFrom-Json).UserPools
$poolId = ($pools | Where-Object { $_.Name -eq $PoolName } | Select-Object -First 1).Id
if (-not $poolId) { throw "No user pool '$PoolName': run setup-accounts.ps1 first." }
$raw = Invoke-AwsCli @("cognito-idp", "describe-user-pool", "--user-pool-id", $poolId)
$backup = Join-Path $PSScriptRoot ("user-pool-backup-" + (Get-Date -Format "yyyyMMdd-HHmmss") + ".json")
[IO.File]::WriteAllText($backup, $raw, (New-Object Text.UTF8Encoding $false))
Write-Host "Saved the pool's current settings to $backup"
$pool = ($raw | ConvertFrom-Json).UserPool
$mfaNow = Try-AwsCli @("cognito-idp", "get-user-pool-mfa-config", "--user-pool-id", $poolId)

# ---------------------------------------------------------------- email: the domain in SES
$emailReady = $false
$identityArn = "arn:aws:ses:${Region}:${acct}:identity/$MailDomain"
if (-not $NoEmail) {
    $id = Try-AwsCli @("sesv2", "get-email-identity", "--email-identity", $MailDomain)
    if (-not $id) {
        $id = Invoke-AwsCli @("sesv2", "create-email-identity", "--email-identity", $MailDomain)
        Write-Host "Asked SES to verify $MailDomain"
        $id = Invoke-AwsCli @("sesv2", "get-email-identity", "--email-identity", $MailDomain)
    }
    $idObj = $id | ConvertFrom-Json
    if (-not $idObj.VerifiedForSendingStatus) {
        # DKIM: three CNAME records prove the domain (and sign the mail)
        $zones = (Invoke-AwsCli @("route53", "list-hosted-zones-by-name", "--dns-name", "$MailDomain.") | ConvertFrom-Json).HostedZones
        $zoneId = ($zones | Where-Object { $_.Name -eq "$MailDomain." -and -not $_.Config.PrivateZone } | Select-Object -First 1).Id
        $changes = @()
        foreach ($t in $idObj.DkimAttributes.Tokens) {
            $changes += @{ Action = "UPSERT"; ResourceRecordSet = @{ Name = "$t._domainkey.$MailDomain"; Type = "CNAME"; TTL = 1800
                           ResourceRecords = @(@{ Value = "$t.dkim.amazonses.com" }) } }
        }
        if ($zoneId) {
            Invoke-AwsCli @("route53", "change-resource-record-sets", "--hosted-zone-id", $zoneId, "--change-batch", (JsonFile "dkim.json" @{ Changes = $changes })) | Out-Null
            Write-Host "Added the three DKIM records to Route 53"
            # a DMARC record, only if the domain has none (it helps the mail land in inboxes)
            $sets = (Invoke-AwsCli @("route53", "list-resource-record-sets", "--hosted-zone-id", $zoneId) | ConvertFrom-Json).ResourceRecordSets
            if (-not ($sets | Where-Object { $_.Name -eq "_dmarc.$MailDomain." })) {
                $dm = @{ Changes = @(@{ Action = "CREATE"; ResourceRecordSet = @{ Name = "_dmarc.$MailDomain"; Type = "TXT"; TTL = 3600
                         ResourceRecords = @(@{ Value = '"v=DMARC1; p=none"' }) } }) }
                Invoke-AwsCli @("route53", "change-resource-record-sets", "--hosted-zone-id", $zoneId, "--change-batch", (JsonFile "dmarc.json" $dm)) | Out-Null
                Write-Host "Added a DMARC record (p=none: reports only, blocks nothing)"
            }
        } else {
            Write-Host "Add these three DNS records where $MailDomain's DNS is managed:" -ForegroundColor Yellow
            foreach ($t in $idObj.DkimAttributes.Tokens) { Write-Host "  CNAME  $t._domainkey.$MailDomain  ->  $t.dkim.amazonses.com" -ForegroundColor Yellow }
        }
        Write-Host "Waiting for SES to see them (usually a few minutes; this waits up to 10)..."
        $until = (Get-Date).AddMinutes(10)
        do {
            Start-Sleep -Seconds 30
            $idObj = Invoke-AwsCli @("sesv2", "get-email-identity", "--email-identity", $MailDomain) | ConvertFrom-Json
            Write-Host "  ${MailDomain}: $($idObj.DkimAttributes.Status)"
        } while (-not $idObj.VerifiedForSendingStatus -and (Get-Date) -lt $until)
    }
    $emailReady = [bool]$idObj.VerifiedForSendingStatus
    if (-not $emailReady) {
        Write-Host "SES hasn't verified $MailDomain yet. The password change goes ahead now; run this again later for email." -ForegroundColor Yellow
    }

    # SES's test mode: only verified addresses get mail until AWS lets the account send normally
    $acc = Invoke-AwsCli @("sesv2", "get-account") | ConvertFrom-Json
    if (-not $acc.ProductionAccessEnabled) {
        $review = $acc.Details.ReviewDetails.Status
        if ($review -eq "PENDING") {
            Write-Host "SES: AWS is still reviewing the request for normal sending. Until then, emails only reach verified addresses." -ForegroundColor Yellow
        } else {
            $use = "RallyDash (rally-tracker.co.uk) is a tracking system for rally cars. Amazon Cognito sends its account emails " +
                   "through SES from no-reply@rally-tracker.co.uk: sign-up confirmation codes, password resets and two-factor " +
                   "sign-in codes, only to people who signed up themselves or were invited by the admin. Transactional only: " +
                   "no marketing or bulk mail. Expected volume: under 100 a day. Bounces and complaints are handled by the SES " +
                   "account-level suppression list."
            if (-not $ContactEmail) {
                $ContactEmail = Read-Host "Your email, for AWS to reply to about the request"
            }
            Write-Host ""
            Write-Host "SES is in its test mode: it only emails verified addresses. The request to AWS for normal sending would say:"
            Write-Host "  Type:     transactional"
            Write-Host "  Website:  https://account.$MailDomain"
            Write-Host "  Contact:  $ContactEmail"
            Write-Host "  Use:      $use"
            if ((Read-Host "Send this request to AWS now? [y/N]") -match '^[Yy]') {
                Invoke-AwsCli @("sesv2", "put-account-details", "--mail-type", "TRANSACTIONAL", "--website-url", "https://account.$MailDomain",
                      "--contact-language", "EN", "--use-case-description", $use, "--additional-contact-email-addresses", $ContactEmail,
                      "--production-access-enabled") | Out-Null
                Write-Host "Sent. AWS usually replies by email within a day."
            } else {
                Write-Host "Not sent. You can ask in the SES console: Account dashboard > Request production access."
            }
        }
    } else {
        Write-Host "SES: normal sending is on."
    }
}

# ---------------------------------------------------------------- the pool: everything it had, with the changes
$keep = @("Policies", "DeletionProtection", "LambdaConfig", "AutoVerifiedAttributes", "SmsVerificationMessage", "EmailVerificationMessage",
          "EmailVerificationSubject", "VerificationMessageTemplate", "SmsAuthenticationMessage", "UserAttributeUpdateSettings",
          "DeviceConfiguration", "EmailConfiguration", "SmsConfiguration", "UserPoolTags", "AdminCreateUserConfig", "UserPoolAddOns",
          "AccountRecoverySetting", "UserPoolTier")
$upd = [ordered]@{ UserPoolId = $poolId; PoolName = $pool.Name }
foreach ($k in $keep) { if ($null -ne $pool.$k) { $upd[$k] = $pool.$k } }
if ($upd.AdminCreateUserConfig -and $upd.AdminCreateUserConfig.PSObject.Properties["UnusedAccountValidityDays"]) {
    $upd.AdminCreateUserConfig.PSObject.Properties.Remove("UnusedAccountValidityDays")     # old; the update refuses it
}
$upd.Policies.PasswordPolicy.MinimumLength = $MinPasswordLength
if ($emailReady) {
    $upd.EmailConfiguration = @{ EmailSendingAccount = "DEVELOPER"; SourceArn = $identityArn; From = "$FromName <$FromAddress>" }
    # Cognito won't send two-factor codes to the address that also gets "forgot password" codes, so it wants a
    # second way to recover besides email. Phone is that second way: nobody here has a phone number, so in practice
    # forgotten passwords still go by email, except for someone using email codes, whose password the admin resets.
    $upd.AccountRecoverySetting = @{ RecoveryMechanisms = @(@{ Name = "verified_email"; Priority = 1 },
                                                            @{ Name = "verified_phone_number"; Priority = 2 }) }
}
# (two-factor is left out here: the update would want SMS set up for it; it's set just after, without SMS)
Invoke-AwsCli @("cognito-idp", "update-user-pool", "--cli-input-json", (JsonFile "pool.json" $upd)) | Out-Null
Write-Host "Updated the user pool"

# ---------------------------------------------------------------- two-factor: the app, and email codes when they can be sent
$mfa = @{ UserPoolId = $poolId; MfaConfiguration = "OPTIONAL"; SoftwareTokenMfaConfiguration = @{ Enabled = $true } }
if ($emailReady) {
    $mfa.EmailMfaConfiguration = @{ Subject = "Your RallyDash sign-in code"; Message = "Your RallyDash sign-in code is {####}" }
}
Invoke-AwsCli @("cognito-idp", "set-user-pool-mfa-config", "--cli-input-json", (JsonFile "mfa.json" $mfa)) | Out-Null
Write-Host ("Two-factor: optional, authenticator app" + $(if ($emailReady) { " and codes by email" } else { "" }))

# ---------------------------------------------------------------- after
$after = (Invoke-AwsCli @("cognito-idp", "describe-user-pool", "--user-pool-id", $poolId) | ConvertFrom-Json).UserPool
$mfaAfter = Invoke-AwsCli @("cognito-idp", "get-user-pool-mfa-config", "--user-pool-id", $poolId) | ConvertFrom-Json
Remove-Item -Recurse -Force $tmp
Write-Host ""
Write-Host "Now:"
Write-Host "  Passwords:          at least $($after.Policies.PasswordPolicy.MinimumLength) characters (upper case $($after.Policies.PasswordPolicy.RequireUppercase), lower case $($after.Policies.PasswordPolicy.RequireLowercase), number $($after.Policies.PasswordPolicy.RequireNumbers))"
Write-Host "  Emails from:        $(if ($after.EmailConfiguration.EmailSendingAccount -eq 'DEVELOPER') { $after.EmailConfiguration.From } else { 'no-reply@verificationemail.com (Cognito''s own)' })"
Write-Host "  Two-factor:         $($mfaAfter.MfaConfiguration); app $([bool]$mfaAfter.SoftwareTokenMfaConfiguration.Enabled); email $([bool]$mfaAfter.EmailMfaConfiguration)"
Write-Host "  Password resets:    $(($after.AccountRecoverySetting.RecoveryMechanisms | Sort-Object Priority | ForEach-Object { $_.Name }) -join ', then ')"
Write-Host "  New-account trigger: $(if ($after.LambdaConfig.PostConfirmation) { 'kept' } else { 'MISSING' })"
Write-Host "  Deletion protection: $($after.DeletionProtection);  plan: $($after.UserPoolTier)"
if (-not $after.LambdaConfig.PostConfirmation) {
    Write-Host "The new-account trigger is missing: the backup file has the old settings. Tell Claude." -ForegroundColor Red
}
