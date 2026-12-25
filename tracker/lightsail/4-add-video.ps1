# Step 4 (optional): add the live video relay (MediaMTX) to the same Lightsail server.
#  - installs MediaMTX as a service, with a 1 GB swap file as a safety net on the small plan
#  - the browser's video set-up goes through nginx on https (https://<site>/cam/whep), so no extra certificate
#  - the video itself goes direct on UDP 8189 (TCP 8189 as a fallback for networks that block UDP)
#  - the Pi publishes over RTSP on TCP 8554, with a username and password
#  - one stream per car (RallyDash Cloud 1.34.0): each car's camera publishes to car/<car> (RTSP on TCP 8554, or SRT
#    on UDP 8890) with its own password, and MediaMTX asks the account function about every connection
#    (POST https://account.<site>/api/video/auth): a car may send only with the Camera service, and a browser may
#    watch only with a viewing pass for that car (its owner, or its public link), at https://<site>/car/<car>/whep
#  - optional: the original single stream "cam" (car "1", the Pi) with user pistream and $VideoPassword
# Needs the account side deployed first (deploy.ps1 -Steps site: it makes the video secrets). Safe to run again.
# Run in PowerShell from this folder:   .\4-add-video.ps1
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
. .\common.ps1

# Work with an older config.ps1 that has no video settings: use the defaults, and add the firewall helper.
if (-not (Get-Variable CamPaths -ErrorAction SilentlyContinue) -or -not $CamPaths) { $CamPaths = @("cam") }
if (-not (Get-Variable VideoUser -ErrorAction SilentlyContinue) -or -not $VideoUser) { $VideoUser = "pistream" }
if (-not (Get-Variable VideoPassword -ErrorAction SilentlyContinue)) { $VideoPassword = "" }
if (-not (Get-Command Open-Port -ErrorAction SilentlyContinue)) {
    function Open-Port([int]$Port, [string]$Proto) {
        $f = Join-Path $env:TEMP "rallytracker-port.json"
        Write-LF $f ("{""fromPort"":$Port,""toPort"":$Port,""protocol"":""$Proto""}")
        Aws-Json lightsail open-instance-public-ports --instance-name $Instance --port-info "file://$f" | Out-Null
        Remove-Item $f -ErrorAction SilentlyContinue
    }
}

# $VideoPassword: only for the original single stream (the Pi, car "1"); empty leaves it off
if ($VideoPassword -and $VideoPassword -notmatch '^[A-Za-z0-9]{12,}$') {
    throw "`$VideoPassword in your Lightsail settings must be letters and numbers only, at least 12 (or empty: no Pi stream)."
}

Ensure-AwsLogin
$ip = Get-StaticIp
# the key the relay asks the account function with (made by deploy.ps1 -Steps site)
$vf = Join-Path $env:TEMP "rt-vkey.json"
Write-LF $vf '{"key":{"S":"video"}}'
$vs = Aws-Json dynamodb get-item --table-name RallySettings --key "file://$vf"
if (-not $vs -or -not $vs.Item) { throw "The live video secrets aren't there yet: run deploy.ps1 -Steps site first (RallyDash Cloud 1.34.0 or later)." }
$video = $vs.Item.value.S | ConvertFrom-Json
# the Pi's password, for the account function to check (only its fingerprint is kept)
$legacy = if ($VideoPassword) {
    -join ([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($VideoPassword)) | ForEach-Object { $_.ToString("x2") })
} else { $null }
if ($legacy -ne $video.legacy) {
    $nv = [ordered]@{ key = $video.key; hook = $video.hook }
    if ($legacy) { $nv.legacy = $legacy }
    Write-LF $vf (@{ key = @{ S = "video" }; value = @{ S = ($nv | ConvertTo-Json -Compress) } } | ConvertTo-Json -Compress -Depth 5)
    Aws-Json dynamodb put-item --table-name RallySettings --item "file://$vf" | Out-Null
}
Remove-Item $vf -ErrorAction SilentlyContinue
$authUrl = "https://account.$SiteHost/api/video/auth?key=$($video.hook)"

# --- the MediaMTX settings ---------------------------------------------------
$mtxYml = @"
# Written by 4-add-video.ps1. Settings not listed here keep MediaMTX's defaults.
# The full example file from the download is kept as mediamtx.yml.dist.
logLevel: info

# Off: the protocols this setup does not use
rtmp: no
hls: no
# Cars can also publish over SRT (copes with a poor mobile signal better)
srt: yes
srtAddress: :8890
api: no
metrics: no
pprof: no
playback: no

# The Pi publishes here (RTSP over TCP)
rtsp: yes
rtspAddress: :8554

# Viewers: set-up requests arrive from nginx on this machine only; the video goes direct on 8189
webrtc: yes
webrtcAddress: 127.0.0.1:8889
webrtcLocalUDPAddress: :8189
webrtcLocalTCPAddress: :8189
webrtcAdditionalHosts: [$ip]

# Who may publish or watch: the RallyDash account function is asked about every connection
authMethod: http
authHTTPAddress: $authUrl
authHTTPExclude: []
paths:
  # car/<car> (each car's own stream) and cam (the original one), as the account function allows
  all_others:
"@

# --- nginx: pass /cam/... (and the other camera paths) to MediaMTX -----------
$nginxSnippet = @"
# Written by 4-add-video.ps1: live video set-up (WebRTC/WHEP) goes to MediaMTX on this machine.
location ~ ^/(car/[A-Za-z0-9_-]+|cam)/ {
    proxy_pass http://127.0.0.1:8889;
    proxy_http_version 1.1;
    proxy_set_header Host `$host;
    proxy_set_header X-Forwarded-For `$proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto `$scheme;
    proxy_buffering off;
    client_max_body_size 1m;
}
"@

$unit = @"
[Unit]
Description=MediaMTX
After=network.target

[Service]
ExecStart=/opt/mediamtx/mediamtx /opt/mediamtx/mediamtx.yml
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
"@

$tmp = $env:TEMP
Write-LF "$tmp\rt-mediamtx.yml" $mtxYml
Write-LF "$tmp\rt-video.conf" $nginxSnippet
Write-LF "$tmp\rt-mediamtx.service" $unit
Write-LF "$tmp\rt-video.sh" @'
set -e
cd /tmp

# 1 GB swap file, so a busy moment cannot run the small plan out of memory
if ! swapon --show | grep -q /swapfile; then
  echo 'Adding a 1 GB swap file ...'
  sudo fallocate -l 1G /swapfile
  sudo chmod 600 /swapfile
  sudo mkswap /swapfile >/dev/null
  sudo swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
fi

# MediaMTX itself (the latest release), unless it is already installed
if [ ! -x /opt/mediamtx/mediamtx ]; then
  case "$(uname -m)" in x86_64) ARCH=amd64 ;; aarch64) ARCH=arm64 ;; *) echo "Unexpected CPU $(uname -m)"; exit 1 ;; esac
  V=$(curl -fsSL https://api.github.com/repos/bluenviron/mediamtx/releases/latest | grep -m1 '"tag_name"' | cut -d '"' -f4)
  [ -n "$V" ] || { echo 'Could not find the latest MediaMTX version (GitHub may be rate-limiting); run this again in a few minutes.'; exit 1; }
  echo "Installing MediaMTX $V ..."
  curl -fsSL -o mediamtx.tgz "https://github.com/bluenviron/mediamtx/releases/download/$V/mediamtx_${V}_linux_${ARCH}.tar.gz"
  sudo mkdir -p /opt/mediamtx
  sudo tar -xzf mediamtx.tgz -C /opt/mediamtx
  rm -f mediamtx.tgz
  [ -f /opt/mediamtx/mediamtx.yml.dist ] || sudo mv /opt/mediamtx/mediamtx.yml /opt/mediamtx/mediamtx.yml.dist
fi

sudo install -m 600 /tmp/rt-mediamtx.yml /opt/mediamtx/mediamtx.yml
sudo install -m 644 /tmp/rt-mediamtx.service /etc/systemd/system/mediamtx.service
sudo systemctl daemon-reload
sudo systemctl enable mediamtx >/dev/null 2>&1
sudo systemctl restart mediamtx
sleep 3
if ! systemctl is-active --quiet mediamtx; then
  echo 'MediaMTX did not start. Its messages:'
  sudo journalctl -u mediamtx --no-pager -n 25
  exit 1
fi
echo "MediaMTX is running: $(/opt/mediamtx/mediamtx --version 2>/dev/null || true)"

# nginx: pass the camera paths through to MediaMTX
sudo install -m 644 /tmp/rt-video.conf /etc/nginx/snippets/rallytracker-video.conf
F=/etc/nginx/sites-available/rallytracker
if ! grep -q 'rallytracker-video.conf' "$F"; then
  # into every server block that serves the app (the https one after certbot)
  sudo sed -i -E '/^[[:space:]]*index index\.html;/a\    include snippets/rallytracker-video.conf;' "$F"
fi
sudo nginx -t
sudo systemctl reload nginx

rm -f /tmp/rt-video.sh /tmp/rt-mediamtx.yml /tmp/rt-video.conf /tmp/rt-mediamtx.service
echo 'Video relay set up.'
'@

Write-Host "Setting up the video relay on $ip ..."
& scp @SshOpts "$tmp\rt-video.sh" "$tmp\rt-mediamtx.yml" "$tmp\rt-video.conf" "$tmp\rt-mediamtx.service" "ubuntu@${ip}:/tmp/"
if ($LASTEXITCODE -ne 0) { throw "Copying to the server failed." }
& ssh @SshOpts "ubuntu@$ip" "bash /tmp/rt-video.sh"
$code = $LASTEXITCODE
Remove-Item "$tmp\rt-video.sh", "$tmp\rt-mediamtx.yml", "$tmp\rt-video.conf", "$tmp\rt-mediamtx.service" -ErrorAction SilentlyContinue
if ($code -ne 0) { throw "Setting up the video relay failed; the messages above say why." }

# --- firewall: the Pi in (8554), the video out (8189 UDP, TCP fallback) --------
Open-Port 8554 tcp; Open-Port 8890 udp; Open-Port 8189 udp; Open-Port 8189 tcp
Write-Host "Firewall: TCP 8554, UDP 8890, UDP 8189, TCP 8189 open (8889 stays closed: it goes through nginx)"

Write-Host ""
Write-Host "Video relay ready: one stream per car." -ForegroundColor Green
Write-Host "Each car with the Camera service gets its address by itself (its controller passes it to the camera phone)."
Write-Host "Who may watch: the car's owner, or holders of its public link (the Rally Tracker's live video button)."
if ($VideoPassword) {
    Write-Host ""
    Write-Host "The original single stream (car ""1"", the Pi) publishes to:"
    Write-Host "    rtsp://pistream:$VideoPassword@${SiteHost}:8554/cam"
}
