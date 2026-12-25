"""RallyDash tracker data: the Rally Tracker web app's positions, history and sessions, for the cars you may see.

Replaces the four public Lambda Function URLs (get_vehicles, get_location, get_history, get_sessions) with the same
replies, behind sign-in. Routes (HTTP API, payload format 2.0):

  Signed in (API Gateway has checked the Cognito ID token before this runs):
    GET /api/track/vehicles   [?latest=0] [?full=1] [?dash=1] [?events_since=<unix ms>]
    GET /api/track/location   ?c=<vehicle_id>
    GET /api/track/history    ?c=<vehicle_id>&s=<from, unix s>&f=<to, unix s>
    GET /api/track/sessions   ?c=<vehicle_id>&s=<from, unix s>&f=<to, unix s>[&gap=120]

  A public link (no sign-in; the token is the link's secret):
    GET /api/public/{token}/vehicles | location | history | sessions     (the same parameters)

Which cars:
  - an admin: every car;
  - a signed-in, approved account: its own cars;
  - a public link: the cars of the account that made it (while that account is approved and the link is on).
Asking for any other car is answered 404, the same as a car that doesn't exist. Crew text messages
(crew_msg code "text") are left out of public replies, as the map page never shows them.

The replies are those of the old functions, so the pages need no change beyond the addresses and the sign-in:
  vehicles  {"vehicles": [{vehicle_id, name, team, colour, access, latest, dash?}], "events"?: [...]}
  location  the newest reading that has a position: {"car_id", "gps_time", "payload": {...}}; 404 when none
  history   {"Count", "Items": [DynamoDB typed items, oldest first], "Truncated"}; 404 (empty) when none; at most 6 hours
  sessions  {"blocks": [{"start", "end", "count"}], "scannedFrom", "truncated"}
"""
import hashlib
import hmac
import json
import os
import time
from concurrent.futures import ThreadPoolExecutor

import boto3
from botocore.exceptions import ClientError

REGION = os.environ.get("AWS_REGION", "eu-west-1")
POSITIONS = os.environ.get("POSITIONS_TABLE", "rally_tracker")
VEHICLES = os.environ.get("VEHICLES_TABLE", "RallyVehicles")
ACCOUNTS = os.environ.get("ACCOUNTS_TABLE", "RallyAccounts")
SHARES = os.environ.get("SHARES_TABLE", "RallyShares")
SUBS = os.environ.get("SUBS_TABLE", "RallySubscriptions")
SETTINGS = os.environ.get("SETTINGS_TABLE", "RallySettings")
VIDEO_PASS_S = 6 * 3600
GRACE_DAYS = 7
CAR_KEY, TIME_KEY = "car_id", "gps_time"
MAX_VEHICLES = 200
EVENTS_MAX_BACK_MS = 2 * 3600 * 1000
DASH_MAX_BACK_MS = 15 * 60 * 1000
EVENTS_MAX_PER_CAR = 500
HISTORY_MAX_S = 6 * 3600
HISTORY_MAX_BYTES = int(5.8 * 1024 * 1024)
SESSIONS_BUDGET_S = 20
# what a car's entry may show: never its owner or how it was registered
CAR_FIELDS = ("vehicle_id", "name", "number", "team", "colour", "status")

ddb = boto3.client("dynamodb", region_name=REGION)


class Refused(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status, self.message = status, message


def reply(status, body=None, raw=None):
    h = {"Content-Type": "application/json", "Cache-Control": "no-store"}
    if raw is not None:
        return {"statusCode": status, "headers": h, "body": raw}
    return {"statusCode": status, "headers": h, "body": "" if body is None else json.dumps(body, default=str)}


def plain(v):
    """DynamoDB typed value -> plain Python value."""
    if not isinstance(v, dict) or len(v) != 1:
        return v
    (k, x), = v.items()
    if k == "S":
        return x
    if k == "N":
        f = float(x)
        return int(f) if f.is_integer() and "e" not in x.lower() and "." not in x else f
    if k == "BOOL":
        return x
    if k == "NULL":
        return None
    if k == "M":
        return {kk: plain(vv) for kk, vv in x.items()}
    if k == "L":
        return [plain(i) for i in x]
    if k in ("SS", "NS"):
        return list(x)
    return x


def num(s):
    try:
        return float(s)
    except (TypeError, ValueError):
        return None


def query_all(**kw):
    items, start = [], None
    while True:
        if start:
            kw["ExclusiveStartKey"] = start
        r = ddb.query(**kw)
        items += r.get("Items", [])
        start = r.get("LastEvaluatedKey")
        if not start:
            return items


# ------------------------------------------------------------------ who may see which cars
def viewer(event):
    """{'kind': 'admin'|'account'|'public', 'sub': owner or viewer}, or Refused."""
    rc = event.get("requestContext") or {}
    token = (event.get("pathParameters") or {}).get("token")
    if token is not None:
        h = hashlib.sha256(str(token).encode()).hexdigest()
        q = ddb.query(TableName=ACCOUNTS, IndexName="link_hash-index", KeyConditionExpression="link_hash = :h",
                      ExpressionAttributeValues={":h": {"S": h}}).get("Items", [])
        if not q or q[0].get("status", {}).get("S") == "suspended":
            raise Refused(404, "This link isn't working: ask for a new one")
        return {"kind": "public", "sub": q[0]["sub"]["S"], "free": q[0].get("free", {}).get("BOOL", False)}
    c = (rc.get("authorizer") or {}).get("jwt", {}).get("claims") or {}
    if not c.get("sub"):
        raise Refused(401, "Sign in first")
    groups = c.get("cognito:groups") or []
    if isinstance(groups, str):
        groups = groups.strip("[]").replace(",", " ").split()
    if "admins" in groups:
        return {"kind": "admin", "sub": c["sub"]}
    a = ddb.get_item(TableName=ACCOUNTS, Key={"sub": {"S": c["sub"]}}).get("Item") or {}
    if a.get("status", {}).get("S") == "suspended":         # 1.21.0: accounts don't wait for approval
        raise Refused(403, "Your account is suspended")
    return {"kind": "account", "sub": c["sub"], "free": a.get("free", {}).get("BOOL", False)}


# What puts a car on the map: Tracking paid up (or in its grace days), or a free account. (1.24.0: Camera and Data
# logging go with Tracking, so a car without it has nothing to show.) A public link shows the same cars.
MAP_SERVICES = ("tracking",)
PUBLIC_SERVICES = ("tracking",)
ALWAYS_SHOWN = ("1",)       # the original tracker (car "1"), kept for a demo


def services_on(vehicle_id):
    """The car's services that are paid up or in their grace days."""
    now = time.time()
    return {it["service"]["S"] for it in query_all(TableName=SUBS, KeyConditionExpression="vehicle_id = :v",
                                                   ExpressionAttributeValues={":v": {"S": str(vehicle_id)}})
            if now < int(it.get("paid_until", {}).get("N", "0")) + GRACE_DAYS * 86400}


def cars_for(who):
    """{vehicle_id: (car item as plain dict, access)} for this viewer."""
    out = {}
    # an account sees only its own cars (sharing between accounts was taken out in 1.15.0; a public link shows a
    # car to anyone). Admins too: running RallyDash doesn't mean seeing where customers' cars have been (the admin
    # page shows accounts, cars and storage, never tracking).
    for it in query_all(TableName=VEHICLES, IndexName="owner-index", KeyConditionExpression="#o = :o",
                        ExpressionAttributeNames={"#o": "owner"}, ExpressionAttributeValues={":o": {"S": who["sub"]}}):
        v = plain({"M": it})
        vid = str(v["vehicle_id"])
        if not who.get("free") and vid not in ALWAYS_SHOWN:
            need = PUBLIC_SERVICES if who["kind"] == "public" else MAP_SERVICES
            if not services_on(vid) & set(need):
                continue
        out[vid] = (v, "owner")
    return out


def must_see(cars, c):
    if not c or str(c) not in cars:
        raise Refused(404, "")      # the same as a car that doesn't exist
    return str(c)


# ------------------------------------------------------------------ readings
def latest(vehicle_id, full=False):
    page = ddb.query(TableName=POSITIONS, KeyConditionExpression="#car = :car",
                     ExpressionAttributeNames={"#car": CAR_KEY}, ExpressionAttributeValues={":car": {"S": vehicle_id}},
                     ScanIndexForward=False, Limit=20)
    for raw in page.get("Items") or []:
        it = plain({"M": raw})
        p = it.get("payload") or {}
        la, ln = num(p.get("lat")), num(p.get("long"))
        if la is not None and ln is not None and not (la == 0 and ln == 0):
            return it, p, la, ln
    return None


def latest_out(vehicle_id, full, public):
    x = latest(vehicle_id, full)
    if not x:
        return None
    it, p, la, ln = x
    o = {"gps_time": it.get(TIME_KEY), "lat": la, "long": ln, "speed": num(p.get("speed")),
         "time_stamp": p.get("time_stamp"), "test": str(p.get("test")) == "1"}
    if full:
        o["payload"] = scrub(p) if public else p
    return o


def dash_of(vehicle_id):
    since = int(time.time() * 1000) - DASH_MAX_BACK_MS
    start, pages = None, 0
    while True:
        kw = dict(TableName=POSITIONS, KeyConditionExpression="#car = :car AND #t > :since",
                  ExpressionAttributeNames={"#car": CAR_KEY, "#t": TIME_KEY, "#p": "payload", "#d": "dash"},
                  ExpressionAttributeValues={":car": {"S": vehicle_id}, ":since": {"N": str(since)}},
                  ProjectionExpression="#t, #p.#d", FilterExpression="attribute_exists(#p.#d)", ScanIndexForward=False)
        if start:
            kw["ExclusiveStartKey"] = start
        page = ddb.query(**kw)
        for it in page.get("Items", []):
            d = (plain({"M": it}).get("payload") or {}).get("dash")
            if isinstance(d, dict):
                return d
        start = page.get("LastEvaluatedKey")
        pages += 1
        if not start or pages >= 10:
            return None


def events_of(vehicle_id, since_ms, public):
    out, start, pages = [], None, 0
    while True:
        kw = dict(TableName=POSITIONS, KeyConditionExpression="#car = :car AND #t > :since",
                  ExpressionAttributeNames={"#car": CAR_KEY, "#t": TIME_KEY, "#p": "payload", "#e": "evt", "#x": "test"},
                  ExpressionAttributeValues={":car": {"S": vehicle_id}, ":since": {"N": str(int(since_ms))}},
                  ProjectionExpression="#t, #p.#e, #p.#x", FilterExpression="attribute_exists(#p.#e)", ScanIndexForward=True)
        if start:
            kw["ExclusiveStartKey"] = start
        page = ddb.query(**kw)
        for it in page.get("Items", []):
            item = plain({"M": it})
            p = item.get("payload") or {}
            test = str(p.get("test")) == "1"
            evts = p.get("evt") or []
            if isinstance(evts, dict):
                evts = [evts]
            for e in evts:
                if isinstance(e, dict) and e.get("type"):
                    if public and e.get("type") == "crew_msg" and e.get("code") == "text":
                        continue
                    e = dict(e)
                    e["vehicle_id"] = vehicle_id
                    e["test"] = test or str(e.get("test")) == "1"
                    out.append(e)
        start = page.get("LastEvaluatedKey")
        pages += 1
        if not start or pages >= 40 or len(out) >= EVENTS_MAX_PER_CAR:
            return out[:EVENTS_MAX_PER_CAR]


def scrub(p):
    """A payload for a public reply: crew text messages taken out of its events."""
    evts = p.get("evt")
    if not evts:
        return p
    lst = evts if isinstance(evts, list) else [evts]
    keep = [e for e in lst if not (isinstance(e, dict) and e.get("type") == "crew_msg" and e.get("code") == "text")]
    q = dict(p)
    if keep:
        q["evt"] = keep
    else:
        q.pop("evt", None)
    return q


def scrub_typed(item):
    """The same for a DynamoDB-typed history item."""
    try:
        p = item["payload"]["M"]
        evt = p.get("evt")
        if not evt:
            return item
        lst = evt.get("L") if "L" in evt else [evt]
        keep = [e for e in lst if not (e.get("M", {}).get("type", {}).get("S") == "crew_msg"
                                       and e.get("M", {}).get("code", {}).get("S") == "text")]
        if len(keep) == len(lst):
            return item
        q = dict(p)
        if keep:
            q["evt"] = {"L": keep}
        else:
            q.pop("evt", None)
        return dict(item, payload={"M": q})
    except (KeyError, TypeError, AttributeError):
        return item


# ------------------------------------------------------------------ the four replies
def has_control(sub):
    """Rally control (the Control Centre): paid up (or in its grace days), or the account is free for all services."""
    if not sub:
        return False
    a = ddb.get_item(TableName=ACCOUNTS, Key={"sub": {"S": sub}}).get("Item") or {}
    if a.get("free", {}).get("BOOL", False):
        return True
    it = ddb.get_item(TableName=SUBS, Key={"vehicle_id": {"S": "acct:" + sub}, "service": {"S": "control"}}).get("Item")
    until = int((it or {}).get("paid_until", {}).get("N", "0"))
    return time.time() < until + GRACE_DAYS * 86400


def vehicles(who, cars, params):
    public = who["kind"] == "public"
    want_latest = params.get("latest", "1") != "0"
    want_full = params.get("full") == "1"
    want_dash = params.get("dash") == "1"
    if (want_full or want_dash) and (public or not has_control(who.get("sub"))):
        # every car's full data and dashboards at once: the Control Centre, which comes with Rally control
        raise Refused(402, "Rally control isn't on for this account. Add it on the RallyDash account site (Services).")
    out = []
    for vid, (v, access) in cars.items():
        o = {k: v[k] for k in CAR_FIELDS if k in v}
        o["access"] = access
        out.append(o)
    out.sort(key=lambda v: str(v.get("name") or v["vehicle_id"]).lower())
    out = out[:MAX_VEHICLES]
    with ThreadPoolExecutor(max_workers=max(1, min(16, len(out)))) as pool:
        if want_latest and out:
            for v, l in zip(out, pool.map(lambda v: latest_out(v["vehicle_id"], want_full, public), out)):
                v["latest"] = l
        if want_dash and out:
            for v, d in zip(out, pool.map(lambda v: dash_of(v["vehicle_id"]), out)):
                v["dash"] = d
    body = {"vehicles": out}
    if params.get("events_since") not in (None, ""):
        try:
            since = int(float(params["events_since"]))
        except ValueError:
            raise Refused(400, "events_since must be unix milliseconds")
        since = max(since, int(time.time() * 1000) - EVENTS_MAX_BACK_MS)
        evs = []
        if out:
            with ThreadPoolExecutor(max_workers=min(16, len(out))) as pool:
                for e in pool.map(lambda v: events_of(v["vehicle_id"], since, public), out):
                    evs.extend(e)
        evs.sort(key=lambda e: num(e.get("ms")) or 0)
        body["events"] = evs
    if not out and not public:
        # nothing on the map: say why (the map page shows it, with a link to the services)
        body["no_map"] = "Add a car to your RallyDash account and purchase associated services."
    return reply(200, body)


def location(who, cars, params):
    c = must_see(cars, params.get("c"))
    x = latest(c, True)
    if not x:
        return reply(404)
    it, p, la, ln = x
    return reply(200, {"car_id": c, "gps_time": it.get(TIME_KEY), "payload": scrub(p) if who["kind"] == "public" else p})


def video(who, cars, params):
    """GET video?c=<car>: a viewing pass for its live video (1.34.0), for whoever may see the car on the map: its
    owner, or holders of its public link. The video relay checks the pass (accounts/video.py) and lets the browser
    watch car/<car> (or cam, the original car "1") for VIDEO_PASS_S."""
    c = must_see(cars, params.get("c"))
    if c not in ALWAYS_SHOWN and not who.get("free") and "camera" not in services_on(c):
        raise Refused(404, "This car hasn't got the Camera service")
    it = ddb.get_item(TableName=SETTINGS, Key={"key": {"S": "video"}}).get("Item")
    try:
        key = json.loads(it["value"]["S"])["key"]
    except (TypeError, KeyError, ValueError):
        raise Refused(503, "Live video isn't set up yet")
    exp = str(int(time.time()) + VIDEO_PASS_S)
    sig = hmac.new(bytes.fromhex(key), ("view:%s:%s" % (c, exp)).encode(), hashlib.sha256).hexdigest()[:32]
    t = "%s.%s.%s" % (c, exp, sig)
    # 1.35.0: each car's two cameras (and for car "1", the original Pi camera too); one pass for them all
    cams = [{"n": 1, "name": "Camera 1", "path": "car/" + c}, {"n": 2, "name": "Camera 2", "path": "car/%s/2" % c}]
    if c == "1":
        cams.append({"n": "pi", "name": "Pi camera", "path": "cam"})
    for cam in cams:
        cam["url"] = "/%s/whep?t=%s" % (cam["path"], t)
    return reply(200, {"path": cams[0]["path"], "url": cams[0]["url"], "cams": cams, "expires": int(exp)})


def window(params):
    try:
        s, f = int(params.get("s", "")), int(params.get("f", ""))
    except ValueError:
        raise Refused(400, "s and f must be unix seconds")
    if s >= f:
        raise Refused(400, "s must be before f")
    return s, f


def history(who, cars, params):
    c = must_see(cars, params.get("c"))
    s, f = window(params)
    if f - s > HISTORY_MAX_S:
        raise Refused(400, "at most 6 hours at a time")
    public = who["kind"] == "public"
    items, size, truncated, start = [], 60, False, None
    while True:
        kw = dict(TableName=POSITIONS, KeyConditionExpression="#car = :car AND #t BETWEEN :s AND :f",
                  ExpressionAttributeNames={"#car": CAR_KEY, "#t": TIME_KEY},
                  ExpressionAttributeValues={":car": {"S": c}, ":s": {"N": str(s * 1000)}, ":f": {"N": str(f * 1000)}},
                  ScanIndexForward=True)
        if start:
            kw["ExclusiveStartKey"] = start
        page = ddb.query(**kw)
        for it in page.get("Items", []):
            if public:
                it = scrub_typed(it)
            # measured as sent: the body travels inside another JSON string, so quotes count twice
            n = len(json.dumps(it)) * 2 + 2
            if size + n > HISTORY_MAX_BYTES:
                truncated = True
                break
            items.append(it)
            size += n
        start = page.get("LastEvaluatedKey")
        if truncated or not start:
            break
    if not items:
        return reply(404)
    return reply(200, {"Count": len(items), "Items": items, "Truncated": truncated})


def sessions(who, cars, params):
    c = must_see(cars, params.get("c"))
    s, f = window(params)
    try:
        gap = max(10, min(3600, int(params.get("gap", "120"))))
    except ValueError:
        raise Refused(400, "gap must be seconds")
    t0 = time.time()
    times, start, truncated, scanned_from = [], None, False, s
    while True:
        kw = dict(TableName=POSITIONS, KeyConditionExpression="#car = :car AND #t BETWEEN :s AND :f",
                  ExpressionAttributeNames={"#car": CAR_KEY, "#t": TIME_KEY},
                  ExpressionAttributeValues={":car": {"S": c}, ":s": {"N": str(s * 1000)}, ":f": {"N": str(f * 1000)}},
                  ProjectionExpression="#t", ScanIndexForward=False)      # newest first
        if start:
            kw["ExclusiveStartKey"] = start
        page = ddb.query(**kw)
        times += [int(float(it[TIME_KEY]["N"])) for it in page.get("Items", [])]
        start = page.get("LastEvaluatedKey")
        if not start:
            break
        if time.time() - t0 > SESSIONS_BUDGET_S:
            truncated = True
            scanned_from = times[-1] // 1000 if times else f
            break
    blocks = []
    for t in times:                      # newest first: a gap longer than `gap` starts an older session
        ts = t / 1000.0
        if blocks and blocks[-1]["start"] - ts <= gap:
            blocks[-1]["start"] = ts
            blocks[-1]["count"] += 1
        else:
            blocks.append({"start": ts, "end": ts, "count": 1})
    for b in blocks:
        b["start"], b["end"] = int(b["start"]), int(round(b["end"] + 0.4999))
    return reply(200, {"blocks": blocks, "scannedFrom": int(scanned_from), "truncated": truncated})


WHAT = {"vehicles": vehicles, "location": location, "history": history, "sessions": sessions, "video": video}


def handler(event, context):
    path = (event.get("rawPath") or "").rstrip("/")
    fn = WHAT.get(path.rsplit("/", 1)[-1])
    if not fn or event.get("requestContext", {}).get("http", {}).get("method", "GET") != "GET":
        return reply(404, {"message": "Not found"})
    params = event.get("queryStringParameters") or {}
    try:
        who = viewer(event)
        return fn(who, cars_for(who), params)
    except Refused as e:
        return reply(e.status, {"message": e.message} if e.message else None)
    except ClientError as e:
        code = e.response.get("Error", {}).get("Code", "unknown")
        print("track failed:", path, code)
        return reply(500, {"error": "read failed", "detail": code})
    except Exception as e:     # noqa: BLE001 - never leak details to the caller
        print("track failed:", path, type(e).__name__, repr(e))
        return reply(500, {"error": "read failed", "detail": type(e).__name__})
