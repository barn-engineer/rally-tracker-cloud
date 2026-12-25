"""Live video, one stream per car (1.34.0).

Each car with the Camera service publishes to the video relay (MediaMTX on the Lightsail server) on its own path,
car/<car>, as user <car> with a password made from a secret only RallyDash knows (so nothing to store or hand out by
hand). The car learns its address from its car file (cars/<car>/car.json, which only it can read); the controller
passes it to the camera phone, unless an address of its own is set on the controller.

MediaMTX asks this function about every connection (its HTTP authentication, authHTTPAddress, with this hook's key):

  POST /api/video/auth?key=<hook key>   {"user", "password", "token", "ip", "action", "path", "protocol", "id", "query"}
    publish car/<car>: user <car>, its password, and the car has the Camera service (paid up, or in its grace days)
    read    car/<car>: a viewing pass for that car in the query (t=...), from the tracker's data service, which gives
            them only to the car's owner or holders of its public link (the same as seeing it on the map), for 6 hours
    publish/read cam:  the original single stream (car "1"): user pistream with the password 4-add-video.ps1 set, and
            a viewing pass for car "1"
    anything else: refused

The secrets live in RallySettings "video": {"key": ..., "hook": ...[, "legacy": sha256 of the pistream password]}.
"""
import hashlib
import hmac
import json
import os
import secrets
import time
from urllib.parse import parse_qs

import api as A
import billing as B

VIDEO_HOST = os.environ.get("VIDEO_HOST", "")


def settings(create=True):
    """{"key", "hook"[, "legacy"]}: made the first time it's needed."""
    v = B.setting("video", None)
    if v and v.get("key") and v.get("hook"):
        return v
    if not create:
        return None
    v = {"key": secrets.token_hex(32), "hook": secrets.token_hex(24)}
    try:
        A.ddb.put_item(TableName=B.SETTINGS, Item={"key": {"S": "video"}, "value": {"S": json.dumps(v)}},
                       ConditionExpression="attribute_not_exists(#k)", ExpressionAttributeNames={"#k": "key"})
    except A.ClientError:
        pass                    # made at the same moment elsewhere: use that one
    return B.setting("video", v)


def _mac(key, what):
    return hmac.new(bytes.fromhex(key), what.encode(), hashlib.sha256).hexdigest()


def password(vid, key=None):
    """The car's publishing password: the same every time, known only to RallyDash and the car."""
    return _mac(key or settings()["key"], "publish:" + vid)[:24]


def host():
    if VIDEO_HOST:
        return VIDEO_HOST
    h = A.SITE.split("://", 1)[-1].split("/", 1)[0]
    return h[len("account."):] if h.startswith("account.") else h


def camera_on(vid):
    """The car may send video: its Camera service is paid up or in its grace days, or its account is free."""
    v = A.ddb.get_item(TableName=A.VEHICLES, Key={"vehicle_id": {"S": vid}}).get("Item")
    if not v:
        return False
    if A.s(v, "owner") and B.is_free(A.s(v, "owner")):
        return True
    it = A.ddb.get_item(TableName=B.SUBS, Key={"vehicle_id": {"S": vid}, "service": {"S": "camera"}}).get("Item")
    return bool(it) and B.sub_state(it, int(time.time())) in ("active", "cancelled", "grace")


def car_video(vid):
    """What goes in the car's file: its addresses (RTSP over TCP; SRT copes with a poor signal better)."""
    pw, h = password(vid), host()
    # 1.35.0: two cameras per car, both with the Camera service: car/<car> and car/<car>/2 (same password)
    doc = {}
    for n, sfx in ((1, ""), (2, "/2")):
        path = "car/%s%s" % (vid, sfx)
        k = "" if n == 1 else "2"
        doc["url" + k] = "rtsp://%s:%s@%s:8554/%s" % (vid, pw, h, path)
        doc["srt" + k] = "srt://%s:8890?streamid=publish:%s:%s:%s" % (h, path, vid, pw)
        doc["path" + k] = path
    return doc


def ticket_ok(key, vid, ticket, now=None):
    """A viewing pass: <car>.<expires s>.<mac>, made by the tracker's data service with the same key."""
    try:
        t_vid, exp, sig = ticket.rsplit(".", 2)
    except (AttributeError, ValueError):
        return False
    if t_vid != vid or not exp.isdigit() or int(exp) < (now or time.time()):
        return False
    return hmac.compare_digest(sig, _mac(key, "view:%s:%s" % (vid, exp))[:32])


def allowed(req, v, now=None):
    """Whether MediaMTX may let this connection in."""
    action, path = str(req.get("action") or ""), str(req.get("path") or "").strip("/")
    user, pw = str(req.get("user") or ""), str(req.get("password") or "")
    if path == "cam":                               # the original single stream (car "1")
        if action == "publish":
            return bool(v.get("legacy")) and user == "pistream" and \
                hmac.compare_digest(hashlib.sha256(pw.encode()).hexdigest(), v["legacy"])
        vid = "1"
    elif path.startswith("car/") and path[4:] and "/" not in (path[4:-2] if path.endswith("/2") else path[4:]):
        vid = path[4:-2] if path.endswith("/2") else path[4:]          # car/<car>, or its second camera car/<car>/2
        if not vid:
            return False
        if action == "publish":
            return user == vid and hmac.compare_digest(pw, password(vid, v["key"])) and camera_on(vid)
    else:
        return False
    if action in ("read", "playback"):
        q = parse_qs(str(req.get("query") or ""))
        t = (q.get("t") or [""])[0] or str(req.get("token") or "")
        return ticket_ok(v["key"], vid, t, now)
    return False


def auth_hook(event):
    """POST /api/video/auth?key=...: MediaMTX's question. 200 yes, 401 no (and nothing else said)."""
    v = settings(create=False)
    key = (event.get("queryStringParameters") or {}).get("key", "")
    if not v or not hmac.compare_digest(str(key), v["hook"]):
        return {"statusCode": 403, "body": ""}
    try:
        raw = event.get("body") or "{}"
        if event.get("isBase64Encoded"):
            import base64
            raw = base64.b64decode(raw).decode()
        req = json.loads(raw)
    except (ValueError, TypeError):
        return {"statusCode": 400, "body": ""}
    try:
        ok = allowed(req if isinstance(req, dict) else {}, v)
    except Exception as e:      # noqa: BLE001 - never let a video connection in by mistake
        print("video auth failed:", repr(e))
        ok = False
    if not ok and str(req.get("action")) == "publish":
        print("video: publish refused", req.get("path"), req.get("ip"))
    return {"statusCode": 200 if ok else 401, "body": ""}
