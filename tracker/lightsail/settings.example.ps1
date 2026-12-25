# Rally Tracker on Lightsail: your settings. Kept OUTSIDE the version folders, as
#   %USERPROFILE%\.rallydash\lightsail-settings.ps1
# so a new version needs nothing copied. deploy.ps1 puts it there the first time (from your old config.ps1 if it
# finds one, otherwise from this example, for you to fill in).

# AWS account guard: the scripts refuse to run unless the profile is signed in to THIS account.
$AccountId    = "000000000000"               # the 12-digit ID of the account the tracker belongs in
$AwsProfile   = "rallytracker"               # a profile used only for this; created the first time you sign in
$Region       = "eu-west-1"                  # Ireland, next to the Lambdas and DynamoDB
$AZ           = "eu-west-1a"
$Instance     = "rallytracker"               # Lightsail instance name
$StaticIpName = "rallytracker-ip"
$KeyName      = "rallytracker-key"           # Lightsail key pair; the private key is saved to $KeyFile
$KeyFile      = "$env:USERPROFILE\.ssh\rallytracker-lightsail.pem"

$SiteHost     = "tracker.yourdomain.co.uk"   # the address people will use
$Email        = "you@yourdomain.co.uk"       # Let's Encrypt sends expiry warnings here

# DNS: if the domain is in Route 53, put its hosted zone ID here and script 1 creates the A record.
# Leave it empty to create the A record yourself at your DNS provider.
$HostedZoneId = ""

# Leave these empty to pick automatically: the $5 Nano (0.5 GB, IPv4) and the newest Ubuntu LTS.
$BundleId     = ""
$BlueprintId  = ""

$WebRoot      = "/var/www/rallytracker"

# ---- more domains, sent on to $SiteHost (used by 5-add-domains.ps1) ----
# Each gets its www. name too, a Route 53 A record, a Let's Encrypt certificate and a permanent redirect.
$RedirectDomains = @("rally-dash.co.uk", "rallydash.co.uk")

# ---- live video (used by 4-add-video.ps1) ----
$CamPaths      = @("cam")                     # one per camera; must match the paths in js/setglobal.js (livecam_streams)
$VideoUser     = "pistream"                   # the Pi publishes with this user
$VideoPassword = ""                           # the Pi's publish password: letters and numbers only, at least 12
