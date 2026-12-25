# Brands the sign-in page (auth.rally-tracker.co.uk) to match RallyDash: dark, amber, with the RallyDash logo on the
# form and as the browser tab's icon. For both sign-in clients (the account site and the Rally Tracker).
#
#   powershell -ExecutionPolicy Bypass -File .\brand-sign-in.ps1        (deploy.ps1 runs it as the "brand" step)
#
# The pictures are accounts\brand\logo.svg (on the form) and accounts\brand\icon.svg (the tab's icon): replace them
# to rebrand (SVG or PNG, under 700 KB each). The colours are below. Cognito keeps any setting not sent here.
param(
    [string]$AwsProfile = "rallytracker",
    [string]$Region = "eu-west-1",
    [string]$ExpectAccount = "781962120734",
    [string]$PoolName = "rallydash-accounts",
    [string[]]$Clients = @("site", "tracker")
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
$tmp = (New-Item -ItemType Directory -Force -Path (Join-Path $env:TEMP "rallydash-brand")).FullName
function JsonFile([string]$file, $obj) {
    $p = Join-Path $tmp $file
    [IO.File]::WriteAllText($p, ($obj | ConvertTo-Json -Depth 30 -Compress), (New-Object Text.UTF8Encoding $false))
    return "file://$p"
}

$acct = (Invoke-AwsCli @("sts", "get-caller-identity") | ConvertFrom-Json).Account
if ($acct -ne $ExpectAccount) { throw "Profile '$AwsProfile' is account $acct, not $ExpectAccount." }
$pools = (Invoke-AwsCli @("cognito-idp", "list-user-pools", "--max-results", "60") | ConvertFrom-Json).UserPools
$poolId = ($pools | Where-Object { $_.Name -eq $PoolName } | Select-Object -First 1).Id
if (-not $poolId) { throw "No user pool '$PoolName': run the site step first." }
$apps = (Invoke-AwsCli @("cognito-idp", "list-user-pool-clients", "--user-pool-id", $poolId, "--max-results", "60") | ConvertFrom-Json).UserPoolClients

# ---------------------------------------------------------------- the pictures
function Asset([string]$file, [string]$category) {
    $p = Join-Path $PSScriptRoot "accounts\brand\$file"
    if (-not (Test-Path $p)) { throw "Missing $p" }
    $bytes = [IO.File]::ReadAllBytes($p)
    if ($bytes.Length -gt 700KB) { throw "$file is over 700 KB: Cognito takes up to about 730 KB a picture." }
    $ext = [IO.Path]::GetExtension($p).TrimStart(".").ToUpper(); if ($ext -eq "JPG") { $ext = "JPEG" }
    return @{ Category = $category; ColorMode = "DARK"; Extension = $ext; Bytes = [Convert]::ToBase64String($bytes) }
}
$assets = @((Asset "logo.svg" "FORM_LOGO"), (Asset "icon.svg" "FAVICON_SVG"))

# ---------------------------------------------------------------- the colours (RRGGBBAA): the account site's
$bg = "0b0906ff"; $panel = "15110aff"; $line = "33270fff"; $ink = "f1e6cfff"; $muted = "a8977aff"
$amber = "ffb21aff"; $amberHi = "ffcf66ff"; $amberLo = "e09a0aff"; $amberInk = "1a1203ff"; $bad = "ff6b5bff"
$settings = @{
    categories = @{
        global = @{ colorSchemeMode = "DARK"; pageHeader = @{ enabled = $false }; pageFooter = @{ enabled = $false }; spacingDensity = "REGULAR" }
        form = @{ displayGraphics = $true; location = @{ horizontal = "CENTER"; vertical = "CENTER" } }
    }
    componentClasses = @{
        buttons = @{ borderRadius = 10.0 }
        divider = @{ darkMode = @{ borderColor = $line } }
        focusState = @{ darkMode = @{ borderColor = $amber } }
        input = @{ borderRadius = 8.0; darkMode = @{ defaults = @{ backgroundColor = $bg; borderColor = $line }; placeholderColor = $muted } }
        inputLabel = @{ darkMode = @{ textColor = $ink } }
        inputDescription = @{ darkMode = @{ textColor = $muted } }
        link = @{ darkMode = @{ defaults = @{ textColor = $amber }; hover = @{ textColor = $amberHi } } }
        optionControls = @{ darkMode = @{ defaults = @{ backgroundColor = $bg; borderColor = $muted }
                                          selected = @{ backgroundColor = $amber; foregroundColor = $amberInk } } }
        dropDown = @{ borderRadius = 8.0; darkMode = @{ defaults = @{ itemBackgroundColor = $panel }
                                                        hover = @{ itemBackgroundColor = $line; itemBorderColor = $muted; itemTextColor = $ink }
                                                        match = @{ itemBackgroundColor = $panel; itemTextColor = $amber } } }
    }
    components = @{
        pageBackground = @{ darkMode = @{ color = $bg }; image = @{ enabled = $false } }
        form = @{ borderRadius = 12.0; backgroundImage = @{ enabled = $false }; darkMode = @{ backgroundColor = $panel; borderColor = $line }
                  logo = @{ enabled = $true; formInclusion = "IN"; location = "CENTER"; position = "TOP" } }
        pageText = @{ darkMode = @{ bodyColor = $ink; descriptionColor = $muted; headingColor = $ink } }
        primaryButton = @{ darkMode = @{ defaults = @{ backgroundColor = $amber; textColor = $amberInk }
                                         hover = @{ backgroundColor = $amberHi; textColor = $amberInk }
                                         active = @{ backgroundColor = $amberLo; textColor = $amberInk }
                                         disabled = @{ backgroundColor = $line; borderColor = $line } } }
        secondaryButton = @{ darkMode = @{ defaults = @{ backgroundColor = $panel; borderColor = $amber; textColor = $amber }
                                           hover = @{ backgroundColor = $line; borderColor = $amberHi; textColor = $amberHi }
                                           active = @{ backgroundColor = $line; borderColor = $amber; textColor = $amber } } }
        alert = @{ borderRadius = 10.0; darkMode = @{ error = @{ backgroundColor = "2a0f0bff"; borderColor = $bad } } }
        favicon = @{ enabledTypes = @("SVG") }
    }
}

# ---------------------------------------------------------------- each sign-in client
foreach ($name in $Clients) {
    $cid = ($apps | Where-Object { $_.ClientName -eq $name } | Select-Object -First 1).ClientId
    if (-not $cid) { Write-Host "No '$name' sign-in client yet: skipped." -ForegroundColor Yellow; continue }
    $b = Try-AwsCli @("cognito-idp", "describe-managed-login-branding-by-client", "--user-pool-id", $poolId, "--client-id", $cid)
    $bid = if ($b) { ($b | ConvertFrom-Json).ManagedLoginBranding.ManagedLoginBrandingId } else { $null }
    if (-not $bid) {
        $bid = (Invoke-AwsCli @("cognito-idp", "create-managed-login-branding", "--user-pool-id", $poolId, "--client-id", $cid,
                                "--use-cognito-provided-values") | ConvertFrom-Json).ManagedLoginBranding.ManagedLoginBrandingId
    }
    $req = @{ UserPoolId = $poolId; ManagedLoginBrandingId = $bid; UseCognitoProvidedValues = $false; Settings = $settings; Assets = $assets }
    Invoke-AwsCli @("cognito-idp", "update-managed-login-branding", "--cli-input-json", (JsonFile "brand-$name.json" $req)) | Out-Null
    Write-Host "Sign-in page branded for the $name client"
}
Remove-Item -Recurse -Force $tmp
Write-Host "Done. It can take a minute to show; open https://auth.rally-tracker.co.uk via the account site's Sign in (a private window shows it fresh)."
