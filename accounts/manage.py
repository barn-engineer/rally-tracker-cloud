"""Managing a car's controller from the website (1.29.0), from anywhere, within seconds.

The owner, signed in, asks for one of the controller's own web requests (its status, its settings page, a change
of settings, the trip meter's stage list...). This sends it to the car on AWS IoT (RALLY/CMD/<thing>: only that
car may listen), and waits for the answer, which the car sends on RALLY/REPLY/<thing>; an IoT rule writes it,
in parts, to the RallyManage table (kept 5 minutes). Another rule keeps RallyPresence: when each controller last
connected or disconnected, for "online" and "last seen".

  POST /api/manage/status   {vehicle_id}                                  -> online, since / last seen
  POST /api/manage/saved    {vehicle_id}                                  -> the settings last saved to AWS (1.46.0)
  POST /api/manage/request  {vehicle_id, port, method, path, query, body} -> {status, ctype, b64, data}

The controller runs the request as if it came from its own screen (no admin PIN: the account owner owns the car).
1.45.1: when the owner is also RallyDash's admin (two-factor on), the request says so ("admin": true), and the
controller adds its AWS and video server addresses to its answers, for diagnostics. Nobody else is sent them.
Only the car's owner can ask, only for a car registered to a controller, and only GET or POST to a path on it.
"""
import json
import os
import re
import time
import uuid

import boto3
from botocore.config import Config

import api as A

MANAGE = os.environ.get("MANAGE_TABLE", "RallyManage")
PRESENCE = os.environ.get("PRESENCE_TABLE", "RallyPresence")
IOT_ENDPOINT = os.environ.get("IOT_ENDPOINT", "")
WAIT_S = float(os.environ.get("MANAGE_WAIT_S", "10"))
POLL_S = 0.2
# 1.46.0: a question lost on the way (the car was reconnecting) is asked once more after this long. Only a question:
# a change isn't sent twice.
AGAIN_S = float(os.environ.get("MANAGE_AGAIN_S", "4"))
MAX_BODY = 60000
PATH_OK = re.compile(r"^/[A-Za-z0-9_\-./]{0,200}$")

_iot = None


def iot():
    global _iot
    if _iot is None:
        kw = {"region_name": A.REGION, "config": Config(retries={"max_attempts": 2})}
        if IOT_ENDPOINT:
            kw["endpoint_url"] = "https://" + IOT_ENDPOINT
        _iot = boto3.client("iot-data", **kw)
    return _iot


def _car(who, body):
    A.must_be_approved(who)
    vid = str(body.get("vehicle_id") or "")
    v = A.own_car(who, vid)
    return vid, v


def presence(vid):
    """{online, at, reason} from the controller's last connect or disconnect (None if never seen)."""
    it = A.ddb.get_item(TableName=PRESENCE, Key={"client": {"S": vid}}).get("Item")
    if not it:
        return None
    at_ms = int(A.s(it, "at_ms", "0") or 0)
    return {"online": A.s(it, "event") == "connected",
            "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(at_ms / 1000)) if at_ms else None,
            "reason": A.s(it, "reason")}


def status(who, body):
    vid, v = _car(who, body)
    p = presence(vid)
    return {"vehicle_id": vid, "name": A.s(v, "name", ""), "registered": bool(A.s(v, "registered")),
            "disabled": A.s(v, "status", "active") == "disabled",
            "online": bool(p and p["online"]), "since" if p and p["online"] else "last_seen": p["at"] if p else None,
            "controller": A.controller_of(vid)}


def is_admin(who):
    """RallyDash's admin, by the same test as the admin pages. Any doubt: no."""
    try:
        A.must_be_admin(who)
        return True
    except Exception:
        return False


def request(who, body):
    vid, v = _car(who, body)
    if not A.s(v, "registered"):
        raise A.Refused(409, "This car's controller isn't set up yet: My cars \u203a Set up the controller")
    if A.s(v, "status", "active") == "disabled":
        raise A.Refused(409, "This car is switched off by RallyDash")
    port = str(body.get("port") or "dash")
    method = str(body.get("method") or "GET").upper()
    path = str(body.get("path") or "/")
    query = str(body.get("query") or "")
    if port not in ("dash", "trip"):
        raise A.Refused(400, "port is dash or trip")
    if method not in ("GET", "POST"):
        raise A.Refused(400, "GET or POST")
    if not PATH_OK.match(path) or ".." in path:
        raise A.Refused(400, "Bad path")
    if len(query) > 500:
        raise A.Refused(400, "Query too long")
    payload = body.get("body")
    if payload is not None and not isinstance(payload, str):
        payload = json.dumps(payload)
    if payload is not None and len(payload) > MAX_BODY:
        raise A.Refused(413, "Too big to send to the controller")
    msg = {"port": port, "method": method, "path": path, "query": query}
    if is_admin(who):           # from who is signed in, never from what the page sent
        msg["admin"] = True
    if payload is not None:
        msg["body"] = payload

    def send():
        rid = uuid.uuid4().hex
        iot().publish(topic="RALLY/CMD/%s" % vid, qos=1, payload=json.dumps(dict(msg, id=rid, ts=round(time.time(), 3))).encode())
        return rid
    end = time.time() + WAIT_S
    rids = [send()]
    got = wait(rids, vid, min(AGAIN_S, WAIT_S) if method == "GET" else WAIT_S)
    if got is None and method == "GET" and end > time.time():
        rids.append(send())             # either answer will do: the first may only be slow
        got = wait(rids, vid, end - time.time())
    if got is None:
        p = presence(vid)
        raise A.Refused(504, "The controller didn't answer" + (
            ": it's offline (last seen %s)" % p["at"].replace("T", " ").replace("Z", " UTC") if p and not p["online"] and p["at"]
            else ": it may be switched off, out of signal, or older than RallyDash Controller 2.8.0"))
    return got


def wait(rids, vid, wait_s=None, sleep=time.sleep, clock=time.time):
    """Collects the answer's parts as the IoT rule writes them; None if none of these requests' come whole in time."""
    end = clock() + (WAIT_S if wait_s is None else wait_s)
    while True:
        for rid in rids:
            got = collect(rid, vid)
            if got is not None:
                return got
        if clock() >= end:
            return None
        sleep(POLL_S)


def collect(rid, vid):
    """One request's answer, if all of it is here."""
    items = A.query_all(TableName=MANAGE, KeyConditionExpression="id = :i", ConsistentRead=True,
                        ExpressionAttributeValues={":i": {"S": rid}})
    items = [it for it in items if A.s(it, "thing") == vid]        # from this car only
    if items:
        parts = int(A.s(items[0], "parts", "1") or 1)
        have = {int(A.s(it, "part", "0")): it for it in items}
        if len(have) >= parts and all(i in have for i in range(parts)):
            first = have[0]
            out = {"status": int(A.s(first, "status", "200") or 200), "ctype": A.s(first, "ctype", "text/plain"),
                   "b64": bool(first.get("b64", {}).get("BOOL", False)),
                   "data": "".join(A.s(have[i], "data", "") for i in range(parts))}
            for i in range(parts):
                try:
                    A.ddb.delete_item(TableName=MANAGE, Key={"id": {"S": rid}, "part": {"N": str(i)}})
                except Exception:
                    pass
            return out
    return None


# not for the page: secrets, and what only means something to the controller or to RallyDash
PRIVATE = re.compile(r"password|pin|recovery|secret|^aws_|^s3_|^cred_|^role_|^register_|^thing_|^client_|^topic$|^motion_cal$")


def saved(who, body):
    """The car's settings as last saved to AWS (its controller does that after each change), to look at while it's off."""
    vid, v = _car(who, body)
    try:
        raw = A.s3.get_object(Bucket=A.LOG_BUCKET, Key="backups/%s/latest.json" % vid)["Body"].read(2000000)
        b = json.loads(raw)
        settings = {k: x for k, x in b["settings"].items() if not PRIVATE.search(k)}
    except Exception as e:                  # none yet, or it can't be read: the page says there's none
        print("saved settings: %s: %s" % (vid, type(e).__name__))
        return {"vehicle_id": vid, "saved_ms": None}
    for k in ("video_url", "video_url_2"):
        if settings.get(k):
            settings[k] = "set"             # it may hold a password
    return {"vehicle_id": vid, "saved_ms": b.get("saved_ms"), "app": b.get("app"), "settings": settings,
            "stages": b.get("stages") or [], "layouts": len(b.get("layouts") or [])}


ROUTES = {
    "POST /api/manage/status": status,
    "POST /api/manage/request": request,
    "POST /api/manage/saved": saved,
}
