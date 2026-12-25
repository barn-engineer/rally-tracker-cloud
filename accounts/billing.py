"""RallyDash services: what a car can subscribe to, the basket's checkout (a SIMULATED card payment), monthly
renewals, and the app downloads. Part of the accounts API (api.py registers these routes).

Services are per car and monthly, except Rally control (the Control Centre), which is per account (kept under
"acct:<account>" in place of a car's ID; the site calls it "account"). A subscription is paid up to paid_until; after that the car has GRACE_DAYS more
(the controller warns), then the service stops (the controller switches it off only once the car has stopped).
Cancelling stops the renewal; the service runs to the end of the month paid for.

Payments are simulated: nothing is charged and no card number is kept (only its brand and last four digits). Test
cards: 4000 0000 0000 0002 is declined, 4000 0000 0000 9995 has insufficient funds, 4000 0000 0000 0341 pays now
but its renewals fail; any other valid card number (e.g. 4242 4242 4242 4242) with a future expiry pays.

What each car may use is written to cars/<car>/car.json in the log bucket, which only that car can read:
  {"name", "managed": true, "services": {"dashboard": {"until_ms", "renews"}, ...}, "grace_days", "updated_ms"}

Tables: RallySubscriptions (vehicle_id + service; index owner-index), RallyPayments (owner + payment_id),
RallySettings (key: "catalogue" prices, "apks" the uploaded apps). APKs: the APK bucket, apks/<app>/<version>/.
"""
import calendar
import datetime
import json
import os
import re
import secrets
import time
import urllib.parse

from botocore.config import Config
from botocore.exceptions import ClientError

import api as A

SUBS = os.environ.get("SUBS_TABLE", "RallySubscriptions")
PAYMENTS = os.environ.get("PAYMENTS_TABLE", "RallyPayments")
SETTINGS = os.environ.get("SETTINGS_TABLE", "RallySettings")
APK_BUCKET = os.environ.get("APK_BUCKET", "")
GRACE_DAYS = 7
MAX_ITEMS = 20
FREE_UNTIL = 4102444800          # 1 Jan 2100: "for as long as the account is free"

SERVICES = [
    {"id": "dashboard", "name": "Dashboard", "app": "dash", "pence": 400,
     "description": "The dash tablet in front of the driver: gauges, shift lights and warnings from the engine and GPS."},
    {"id": "trip", "name": "Trip meter", "app": "trip", "pence": 300,
     "description": "The co-driver's trip meter tablet: distances, times and stages."},
    {"id": "camera", "name": "Camera", "app": "camera", "pence": 300, "needs": "tracking",
     "description": "In-car video from a phone, with the car's data on the picture, controlled from the dash. "
                    "Goes with Tracking (it uses the car's GPS and the tracking display)."},
    {"id": "tracking", "name": "Tracking", "app": None, "pence": 500,
     "description": "The car's live position on the Rally Tracker, for you, and anyone you give its public link to."},
    {"id": "logging", "name": "Data logging", "app": None, "pence": 200, "needs": "tracking",
     "description": "Each drive's full data log uploaded and kept online, for replay and looking back. "
                    "Goes with Tracking (replays are on the tracking display)."},
    {"id": "pacenotes", "name": "Pacenotes", "app": None, "pence": 400, "needs": "trip",
     "description": "Pacenotes drafted on the recce from how the car turns and where it goes light, graded 1 to 6, for "
                    "the crew to check on the next pass, edit and print. Recce only. Goes with the Trip meter."},
    # for the account, not a car: the Control Centre over every car the account can see
    {"id": "control", "name": "Rally control", "app": None, "pence": 1500, "scope": "account",
     "description": "The Control Centre on the Rally Tracker: every car you can see on one screen, live, with their "
                    "dashboards and crew messages. For event control or a team."},
]
for _x in SERVICES:
    _x.setdefault("scope", "car")
# Camera and Data logging go with Tracking (1.24.0), Pacenotes with the Trip meter (1.38.0): bought with it or once the
# car has it, and stop with it
NEEDS = {x["id"]: x["needs"] for x in SERVICES if x.get("needs")}
CAR_SERVICES = [x for x in SERVICES if x["scope"] == "car"]
ACCOUNT = "account"                  # what the site sends as the "car" of an account service


def account_key(sub):
    """Where an account's own services are kept in RallySubscriptions (in place of a car's ID)."""
    return "acct:" + sub
APPS = {"controller": "Controller", "dash": "Dashboard", "trip": "Trip meter", "camera": "Camera"}

s3v = A.boto3.client("s3", region_name=A.REGION,
                     config=Config(signature_version="s3v4", s3={"addressing_style": "virtual"}))


# ------------------------------------------------------------------ helpers
def add_month(ts):
    """The same day next month (the last day, if next month is shorter), at the same time."""
    d = datetime.datetime.utcfromtimestamp(int(ts))
    y, m = (d.year + 1, 1) if d.month == 12 else (d.year, d.month + 1)
    day = min(d.day, calendar.monthrange(y, m)[1])
    return int(calendar.timegm(d.replace(year=y, month=m, day=day).timetuple()))


def money(p):
    return "£%d.%02d" % (int(p) // 100, int(p) % 100)


def setting(key, default):
    it = A.ddb.get_item(TableName=SETTINGS, Key={"key": {"S": key}}).get("Item")
    try:
        return json.loads(it["value"]["S"]) if it else default
    except (KeyError, ValueError):
        return default


def put_setting(key, value):
    A.ddb.put_item(TableName=SETTINGS, Item={"key": {"S": key}, "value": {"S": json.dumps(value)}, "changed": {"S": A.now_iso()}})


def catalogue():
    prices = setting("catalogue", {})
    out = []
    for x in SERVICES:
        c = dict(x)
        if isinstance(prices.get(x["id"]), int):
            c["pence"] = prices[x["id"]]
        c["price"] = money(c["pence"])
        out.append(c)
    return out


def service(sid):
    for c in catalogue():
        if c["id"] == sid:
            return c
    raise A.Refused(400, "No such service: %s" % sid)


def sub_state(it, now):
    """active (paid up), grace (unpaid, still working for a few days), off; cancelled: paid up, won't renew."""
    until = int(A.s(it, "paid_until", "0"))
    renews = it.get("auto_renew", {}).get("BOOL", True)
    if now < until:
        return "active" if renews else "cancelled"
    return "grace" if now < until + GRACE_DAYS * 86400 else "off"


def sub_out(it, now):
    until = int(A.s(it, "paid_until", "0"))
    st = sub_state(it, now)
    return {"service": A.s(it, "service"), "state": st, "paid_until": until, "renews": it.get("auto_renew", {}).get("BOOL", True),
            "grace_until": until + GRACE_DAYS * 86400 if st in ("grace", "off") else None,
            "last_renewal_failed": it.get("renewal_failed", {}).get("BOOL", False), "started": A.s(it, "started")}


def subs_of_car(vid):
    return A.query_all(TableName=SUBS, KeyConditionExpression="vehicle_id = :v", ExpressionAttributeValues={":v": {"S": vid}})


def subs_of_owner(sub):
    return A.query_all(TableName=SUBS, IndexName="owner-index", KeyConditionExpression="#o = :o",
                       ExpressionAttributeNames={"#o": "owner"}, ExpressionAttributeValues={":o": {"S": sub}})


def cars_of(sub):
    return A.query_all(TableName=A.VEHICLES, IndexName="owner-index", KeyConditionExpression="#o = :o",
                       ExpressionAttributeNames={"#o": "owner"}, ExpressionAttributeValues={":o": {"S": sub}})


def is_free(sub):
    """An account the admin has made free for all services: every car has everything, nothing is charged."""
    a = A.account(sub) or {}
    return a.get("free", {}).get("BOOL", False)


def free_services(scope="car"):
    return {x["id"]: {"state": "free", "paid_until": FREE_UNTIL, "renews": True, "grace_until": None,
                      "last_renewal_failed": False, "started": None} for x in SERVICES if x["scope"] == scope}


def has_tracking(sub):
    """One of the account's cars has Tracking paid up (or in its grace days), or the account is free: what a public
    link needs (it shows only the cars with Tracking)."""
    if is_free(sub):
        return True
    now = int(time.time())
    return any(A.s(it, "service") == "tracking" and sub_state(it, now) in ("active", "cancelled", "grace")
               for it in subs_of_owner(sub))


def car_has_service(sub, vid):
    """Something for this car is paid up (or in its grace days), or the account is free."""
    if is_free(sub):
        return True
    now = int(time.time())
    return any(sub_state(it, now) in ("active", "cancelled", "grace") for it in subs_of_car(vid))


# ------------------------------------------------------------------ what each car's controller reads
def publish_car(vid):
    """cars/<car>/car.json: the car's name and what it has paid for. Best effort (the car keeps its last copy)."""
    if not A.LOG_BUCKET or not vid or vid.startswith("acct:"):
        return False
    v = A.ddb.get_item(TableName=A.VEHICLES, Key={"vehicle_id": {"S": vid}}).get("Item") or {}
    svc = {}
    free = bool(A.s(v, "owner")) and is_free(A.s(v, "owner"))
    if free:
        svc = {x["id"]: {"until_ms": FREE_UNTIL * 1000, "renews": True} for x in CAR_SERVICES}
    else:
        for it in subs_of_car(vid):
            svc[A.s(it, "service")] = {"until_ms": int(A.s(it, "paid_until", "0")) * 1000,
                                       "renews": it.get("auto_renew", {}).get("BOOL", True)}
    doc = {"name": A.s(v, "name", ""), "managed": True, "services": svc, "grace_days": GRACE_DAYS,
           "updated_ms": int(time.time() * 1000)}
    if APK_BUCKET:
        doc["apk_bucket"] = APK_BUCKET          # where the car fetches its apps (apks/index.json says which are there)
    if free:
        doc["free"] = True
    # its live video address (1.34.0): only with the Camera service; the controller passes it to the camera phone
    if free or ("camera" in svc and svc["camera"]["until_ms"] / 1000 + GRACE_DAYS * 86400 > time.time()):
        try:
            import video
            doc["video"] = video.car_video(vid)
            import recordings                       # 1.45.0: where its cameras send their recordings, and the key
            doc["video"]["upload"] = recordings.car_upload(vid)
        except Exception as e:      # noqa: BLE001 - the rest of the file still goes
            print("car video address not added:", vid, repr(e))
    try:
        A.s3.put_object(Bucket=A.LOG_BUCKET, Key="cars/%s/car.json" % vid, ContentType="application/json",
                        Body=json.dumps(doc).encode())
        return True
    except ClientError as e:
        print("car services not published:", vid, repr(e))
        return False


# ------------------------------------------------------------------ a new car (before its controller registers)
def new_car(who, body):
    A.must_be_approved(who)
    name = str(body.get("name") or "").strip()
    if not name or len(name) > 64:
        raise A.Refused(400, "Give the car a name (up to 64 characters)")
    if len(cars_of(who["sub"])) >= 20:
        raise A.Refused(400, "That's 20 cars already: ask RallyDash for more")
    vid = "veh-" + str(A.uuid.uuid4())
    A.ddb.put_item(TableName=A.VEHICLES, Item={"vehicle_id": {"S": vid}, "owner": {"S": who["sub"]}, "name": {"S": name},
                                               "team": {"S": "default"}, "created": {"S": A.now_iso()}, "status": {"S": "active"}},
                   ConditionExpression="attribute_not_exists(vehicle_id)")
    publish_car(vid)
    return {"message": "Added " + name, "car": {"vehicle_id": vid, "name": name, "registered": None}}


# ------------------------------------------------------------------ the shop
def shop(who, body):
    A.must_be_approved(who)
    now = int(time.time())
    cat = catalogue()
    subs = {}
    free = is_free(who["sub"])
    for it in subs_of_owner(who["sub"]):
        subs.setdefault(A.s(it, "vehicle_id"), {})[A.s(it, "service")] = sub_out(it, now)
    cars = [{"vehicle_id": A.s(v, "vehicle_id"), "name": A.s(v, "name", ""), "registered": A.s(v, "registered"),
             "services": free_services() if free else subs.get(A.s(v, "vehicle_id"), {})} for v in cars_of(who["sub"])]
    cars.sort(key=lambda c: c["name"].lower())
    acct = {"vehicle_id": ACCOUNT, "name": "Your account",
            "services": free_services("account") if free else subs.get(account_key(who["sub"]), {})}
    a = A.account(who["sub"]) or {}
    card = json.loads(A.s(a, "card", "null") or "null")
    return {"catalogue": cat, "cars": cars, "account": acct, "card": card, "grace_days": GRACE_DAYS, "free": free,
            "downloads": downloads_for(who, cars, now, free),
            "monthly_pence": 0 if free else sum(next((c["pence"] for c in cat if c["id"] == sid), 0)
                                 for car in cars + [acct] for sid, x in car["services"].items() if x["state"] == "active")}


def entitled_apps(cars, free=False):
    if free:
        return set(APPS)
    apps = {"controller"}
    by_service = {c["id"]: c["app"] for c in SERVICES}
    for car in cars:
        for sid, x in car["services"].items():
            if x["state"] in ("active", "cancelled", "grace", "free") and by_service.get(sid):
                apps.add(by_service[sid])
    return apps


def any_paid(cars, free=False):
    """Something on one of these cars is paid up (or in its grace days), or the account is free."""
    return free or any(x["state"] in ("active", "cancelled", "grace", "free") for car in cars for x in car["services"].values())


def downloads_for(who, cars, now, free=False):
    """The website offers the controller only, once something is paid for. The other apps come from the car's
    controller (its Apps page), which fetches the ones the car has."""
    have = setting("apks", {})
    out = []
    for app in ("controller",):
        if any_paid(cars, free):
            x = have.get(app) or {}
            out.append({"app": app, "name": "RallyDash " + APPS[app], "version": x.get("version"), "size": x.get("size"),
                        "available": bool(x.get("key"))})
    return out


def download(who, body):
    A.must_be_approved(who)
    app = str(body.get("app") or "")
    if app in APPS and app != "controller":
        raise A.Refused(403, "RallyDash %s comes from the car's controller: open its Apps page (the controller's address, then /apps)" % APPS[app])
    if app not in APPS:
        raise A.Refused(400, "No such app")
    now = int(time.time())
    subs = {}
    for it in subs_of_owner(who["sub"]):
        subs.setdefault(A.s(it, "vehicle_id"), {})[A.s(it, "service")] = sub_out(it, now)
    if app not in entitled_apps([{"services": x} for x in subs.values()], is_free(who["sub"])):
        raise A.Refused(403, "That app comes with a subscription: add its service to one of your cars")
    x = setting("apks", {}).get(app) or {}
    if not x.get("key") or not APK_BUCKET:
        raise A.Refused(404, "That app isn't available to download yet")
    url = s3v.generate_presigned_url("get_object", ExpiresIn=600, Params={
        "Bucket": APK_BUCKET, "Key": x["key"], "ResponseContentType": "application/vnd.android.package-archive",
        "ResponseContentDisposition": 'attachment; filename="%s"' % x["key"].rsplit("/", 1)[1]})
    return {"url": url, "version": x.get("version"), "expires_in": 600}


# ------------------------------------------------------------------ the apps, for the cars' controllers
def write_apk_index(have=None):
    """apks/index.json in the APK bucket: each app's current version, for the controllers (which fetch the apps their
    car has, and pass them to its tablets and camera). Cars may read apks/* only."""
    if not APK_BUCKET:
        return
    have = setting("apks", {}) if have is None else have
    idx = {"apps": {a: {"version": x.get("version"), "key": x.get("key"), "size": x.get("size", 0), "etag": x.get("etag", "")}
                    for a, x in have.items() if a in APPS and x.get("key")},
           "updated_ms": int(time.time() * 1000)}
    try:
        A.s3.put_object(Bucket=APK_BUCKET, Key="apks/index.json", ContentType="application/json",
                        CacheControl="no-cache", Body=json.dumps(idx).encode())
    except ClientError as e:
        print("apk index not written:", repr(e))


# ------------------------------------------------------------------ the controller's install link
# One address per account that downloads the current RallyDash Controller app, to open on the phone that is to be
# the controller (or to email to it). It works without signing in, so it can be opened on a phone that isn't signed
# in; making a new one stops the old one working. The token starts with the account's ID, to find it without a scan.
def install_token_ok(t):
    return bool(re.fullmatch(r"[0-9a-f]{32}[A-Za-z0-9_-]{16,32}", t or ""))


def install_link(who, body):
    A.must_be_approved(who)
    # 1.20.0: replaced by each car's set-up link (My cars › Set up the controller), made once the car is paid for
    raise A.Refused(410, "The install link is now each car's set-up link: My cars \u203a Set up the controller")
    a = A.account(who["sub"]) or {}
    t = A.s(a, "install_token")
    if body.get("new") or (body.get("make") and not t):
        t = who["sub"].replace("-", "") + A.secrets.token_urlsafe(18)[:24]
        A.ddb.update_item(TableName=A.ACCOUNTS, Key={"sub": {"S": who["sub"]}}, UpdateExpression="SET install_token = :t",
                          ExpressionAttributeValues={":t": {"S": t}})
    x = setting("apks", {}).get("controller") or {}
    return {"url": (A.SITE.rstrip("/") + "/api/install/" + t) if t else None, "version": x.get("version"),
            "available": bool(x.get("key") and APK_BUCKET)}


def install_page(status, title, text):
    """A short message page (no sign-in). Styled by the site's setup.css: the site allows no inline styles."""
    return _page(status, title, "<h1>%s</h1><p class=muted>%s</p>" % (_esc(title), _esc(text)), msg=True)


def install_redirect(event):
    """GET /api/install/{token} (no sign-in): off to the current controller app."""
    t = str((event.get("pathParameters") or {}).get("token") or "")
    if t:      # 1.20.0: every old install link goes to this page
        return install_page(410, "This link has been replaced",
                            "Each car now has its own set-up link: sign in to your RallyDash account, My cars, Set up the controller.")
    if not install_token_ok(t):
        return install_page(404, "This link doesn't work", "Get the controller's install link again from your RallyDash account (Services).")
    h = t[:32]
    sub = "%s-%s-%s-%s-%s" % (h[:8], h[8:12], h[12:16], h[16:20], h[20:])
    a = A.account(sub) or {}
    if not A.s(a, "install_token") or not A.secrets.compare_digest(A.s(a, "install_token"), t):
        return install_page(404, "This link doesn't work any more", "A newer one was made: get it from your RallyDash account (Services).")
    if A.s(a, "status") != "approved":
        return install_page(403, "Not available", "This RallyDash account isn't approved, or is suspended.")
    x = setting("apks", {}).get("controller") or {}
    if not x.get("key") or not APK_BUCKET:
        return install_page(404, "Not available yet", "The RallyDash Controller app hasn't been put up yet. Try again later.")
    url = s3v.generate_presigned_url("get_object", ExpiresIn=600, Params={
        "Bucket": APK_BUCKET, "Key": x["key"], "ResponseContentType": "application/vnd.android.package-archive",
        "ResponseContentDisposition": 'attachment; filename="%s"' % x["key"].rsplit("/", 1)[1]})
    return {"statusCode": 302, "headers": {"Location": url, "Cache-Control": "no-store"}, "body": ""}


# ------------------------------------------------------------------ a car's controller set-up page
# GET /api/setup/{code} (no sign-in: opened on the phone that is to be the controller, from the QR code or the emailed
# link on My cars). The code is the car's registration code; the page says which car, then:
#   1. Install RallyDash Controller   (GET /api/setup/{code}/app: the current controller app; only while the code works)
#   2. Register this phone as <car>   (opens the controller app with the code: rallydash://register?code=...)
# and the code itself, to type in if the button doesn't open the app.
CTRL_PACKAGE = "uk.co.rallytracker.dash"


def _setup_check(event):
    code = str((event.get("pathParameters") or {}).get("code") or "").upper()
    if not re.fullmatch(r"[A-Z0-9]{4}-?[A-Z0-9]{4}-?[A-Z0-9]{4}", code):
        return None, None, "That isn't a RallyDash set-up link: make a new one on My cars."
    r = A.invoke_registration({"action": "check", "code": code})
    if not r.get("ok"):
        return code, None, r.get("message") or "That set-up link doesn't work any more: make a new one on My cars."
    if r.get("owner") and not car_has_service(r["owner"], r.get("vehicle_id") or ""):
        return code, None, "Nothing is paid for on this car yet: choose its services and check out on your RallyDash account first."
    return code, r, None


def _page(status, title, body_html, msg=False):
    html = ("<!doctype html><html lang=en><head><meta charset=utf-8><meta name=viewport content=\"width=device-width,initial-scale=1\">"
            "<title>RallyDash: %s</title><meta name=robots content=noindex><link rel=stylesheet href=\"/setup.css\">"
            "<script src=\"/setup.js\" defer></script></head>"
            "<body><main%s><div class=brand>Rally<span>Dash</span></div>%s</main></body></html>"
            % (_esc(title), " class=msg" if msg else "", body_html))
    return {"statusCode": status, "headers": {"Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store",
                                              "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex"}, "body": html}


def _esc(t):
    return str(t).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;")


def _broken(why):
    return _page(404, "set-up link", "<h1>This link doesn't work</h1><p class=muted>%s</p>" % _esc(why), msg=True)


def setup_page(event):
    code, r, why = _setup_check(event)
    if why:
        return _broken(why)
    car = r.get("vehicle_name") or "your car"
    x = setting("apks", {}).get("controller") or {}
    # if the app isn't installed yet, Android comes back here (not to the Play Store) and says so
    back = "%s/api/setup/%s?noapp=1" % (A.SITE.rstrip("/"), code)
    intent = "intent://register?code=%s#Intent;scheme=rallydash;package=%s;S.browser_fallback_url=%s;end" % (
        code, CTRL_PACKAGE, urllib.parse.quote(back, safe=""))
    noapp = (event.get("queryStringParameters") or {}).get("noapp")
    if x.get("key"):
        app = ("<a class=\"btn fill\" id=dl data-code=\"%s\" href=\"%s/app\">Download RallyDash Controller%s</a>"
               "<p class=small>Open the downloaded file and tap Install (the first time, Android asks you to allow your browser to "
               "install apps). Then tap <b>Open</b>: the app fills in this car's registration code (the Download button copied "
               "it), and you tap <b>Register</b>. Already installed? Go to step 2.</p>"
               % (_esc(code), _esc(code), (" " + _esc(x["version"])) if x.get("version") else ""))
    else:
        app = "<p class=warn>The controller app hasn't been put up yet. Try again later.</p>"
    body = (
        "<h1>Set up %s's controller</h1>"
        "<p class=muted>On the Android phone that will be the car's controller.</p>%s"
        "<h2>1. Install the app</h2>%s"
        "<h2>2. Register this phone</h2>"
        "<p class=small>If the app didn't fill the code in, or you closed it:</p>"
        "<a class=\"btn line\" href=\"%s\">Register this phone as %s</a>"
        "<p class=small>Opens RallyDash Controller, which registers itself as %s. Or type this registration code into the app:</p>"
        "<p class=code>%s</p>"
        "<p class=tiny>The link and code work once, until %s. Keep them to yourself.</p>"
        % (_esc(car), "<p class=alert>RallyDash Controller isn't installed on this phone yet: do step 1 first, then step 2.</p>" if noapp else "",
           app, _esc(intent), _esc(car), _esc(car), _esc(code), _esc(str(r.get("expires", ""))[:10])))
    return _page(200, "set up " + car, body)


def setup_app(event):
    code, r, why = _setup_check(event)
    if why:
        return _broken(why)
    x = setting("apks", {}).get("controller") or {}
    if not x.get("key") or not APK_BUCKET:
        return install_page(404, "Not available yet", "The controller app hasn't been put up yet.")
    url = s3v.generate_presigned_url("get_object", ExpiresIn=600, Params={
        "Bucket": APK_BUCKET, "Key": x["key"], "ResponseContentType": "application/vnd.android.package-archive",
        "ResponseContentDisposition": 'attachment; filename="%s"' % x["key"].rsplit("/", 1)[1]})
    return {"statusCode": 302, "headers": {"Location": url, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer"}, "body": ""}


# ------------------------------------------------------------------ simulated card payments
def luhn(n):
    total, alt = 0, False
    for ch in reversed(n):
        d = int(ch)
        if alt:
            d = d * 2 - 9 if d > 4 else d * 2
        total += d
        alt = not alt
    return total % 10 == 0


def check_card(card):
    """The card as given (never kept): {"brand", "last4", "exp", "fails_renewal"}, or Refused with why."""
    num = re.sub(r"[\s-]", "", str((card or {}).get("number") or ""))
    if not re.fullmatch(r"\d{13,19}", num) or not luhn(num):
        raise A.Refused(400, "That card number isn't valid")
    m = re.fullmatch(r"\s*(\d{1,2})\s*/\s*(\d{2}|\d{4})\s*", str(card.get("expiry") or ""))
    if not m:
        raise A.Refused(400, "Give the expiry as MM/YY")
    mon, yr = int(m.group(1)), int(m.group(2))
    yr = yr + 2000 if yr < 100 else yr
    t = time.gmtime()
    if not 1 <= mon <= 12 or (yr, mon) < (t.tm_year, t.tm_mon):
        raise A.Refused(400, "That card has expired")
    if not re.fullmatch(r"\d{3,4}", str(card.get("cvc") or "")):
        raise A.Refused(400, "The security code is the 3 or 4 digits on the back")
    brand = {"4": "Visa", "5": "Mastercard", "2": "Mastercard", "3": "American Express"}.get(num[0], "Card")
    return {"brand": brand, "last4": num[-4:], "exp": "%02d/%02d" % (mon, yr % 100), "number_hint": num,
            "fails_renewal": num == "4000000000000341"}


def simulate_charge(num, pence):
    """(ok, message). Nothing is charged: this stands in for a payment provider."""
    if num == "4000000000000002":
        return False, "Your card was declined"
    if num == "4000000000009995":
        return False, "Your card has insufficient funds"
    return True, "Paid %s" % money(pence)


def record_payment(owner, pence, ok, kind, items, card, message):
    pid = "%d-%s" % (int(time.time() * 1000), secrets.token_hex(3))
    A.ddb.put_item(TableName=PAYMENTS, Item={
        "owner": {"S": owner}, "payment_id": {"S": pid}, "at": {"S": A.now_iso()}, "amount_pence": {"N": str(pence)},
        "status": {"S": "paid" if ok else "failed"}, "kind": {"S": kind}, "items": {"S": json.dumps(items)},
        "card": {"S": "%s ····%s" % (card.get("brand", "Card"), card.get("last4", "????"))}, "message": {"S": message},
        "simulated": {"BOOL": True}})
    return pid


def checkout(who, body):
    A.must_be_approved(who)
    if is_free(who["sub"]):
        raise A.Refused(400, "Your account has every service free: there's nothing to pay")
    items = body.get("items")
    if not isinstance(items, list) or not items:
        raise A.Refused(400, "The basket is empty")
    if len(items) > MAX_ITEMS:
        raise A.Refused(400, "At most %d things at a time" % MAX_ITEMS)
    now = int(time.time())
    want, seen = [], set()
    for x in items:
        vid, sid = str((x or {}).get("vehicle_id") or ""), str((x or {}).get("service") or "")
        if (vid, sid) in seen:
            continue
        seen.add((vid, sid))
        svc = service(sid)
        if svc["scope"] == "account":
            if vid != ACCOUNT:
                raise A.Refused(400, "%s is for your account, not a car" % svc["name"])
            vid, car = account_key(who["sub"]), {"name": {"S": "Your account"}}
        else:
            if vid == ACCOUNT:
                raise A.Refused(400, "%s is for a car" % svc["name"])
            car = A.own_car(who, vid)
        old = A.ddb.get_item(TableName=SUBS, Key={"vehicle_id": {"S": vid}, "service": {"S": sid}}).get("Item")
        if old and sub_state(old, now) in ("active", "cancelled"):
            raise A.Refused(400, "%s already has %s (until %s)" % (A.s(car, "name"), svc["name"],
                                                                  time.strftime("%d %b %Y", time.gmtime(int(A.s(old, "paid_until"))))))
        want.append((vid, A.s(car, "name", ""), svc))
    for vid, name, svc in want:
        need = NEEDS.get(svc["id"])
        if need and not any(w[0] == vid and w[2]["id"] == need for w in want) and not renewing(vid, need, now):
            raise A.Refused(400, "%s goes with %s: add %s for %s too" % (svc["name"], service(need)["name"], service(need)["name"], name))
    total = sum(w[2]["pence"] for w in want)
    card = check_card(body.get("card"))
    ok, msg = simulate_charge(card["number_hint"], total)
    lines = [{"vehicle_id": ACCOUNT if v.startswith("acct:") else v, "car": n, "service": s_["id"], "name": s_["name"],
              "pence": s_["pence"]} for v, n, s_ in want]
    pid = record_payment(who["sub"], total, ok, "checkout", lines, card, msg)
    if not ok:
        raise A.Refused(402, msg + ". Nothing was taken: try another card.")
    until = add_month(now)
    for vid, _, svc in want:
        A.ddb.put_item(TableName=SUBS, Item={
            "vehicle_id": {"S": vid}, "service": {"S": svc["id"]}, "owner": {"S": who["sub"]}, "started": {"S": A.now_iso()},
            "paid_until": {"N": str(until)}, "auto_renew": {"BOOL": True}, "pence": {"N": str(svc["pence"])},
            "last_payment": {"S": pid}})
    # the card for renewals (brand and last four only), and whether this test card's renewals fail
    A.ddb.update_item(TableName=A.ACCOUNTS, Key={"sub": {"S": who["sub"]}}, UpdateExpression="SET card = :c, billing_fail = :f",
                      ExpressionAttributeValues={":c": {"S": json.dumps({k: card[k] for k in ("brand", "last4", "exp")})},
                                                 ":f": {"BOOL": card["fails_renewal"]}})
    for vid in {w[0] for w in want}:
        publish_car(vid)
    return {"message": msg, "payment_id": pid, "total_pence": total, "total": money(total), "paid_until": until,
            "lines": lines}


def renewing(vid, sid, now):
    """The car has this service paid up and set to renew."""
    it = A.ddb.get_item(TableName=SUBS, Key={"vehicle_id": {"S": vid}, "service": {"S": sid}}).get("Item")
    return bool(it) and sub_state(it, now) == "active"


def cancel(who, body, renew):
    A.must_be_approved(who)
    vid, sid = str(body.get("vehicle_id") or ""), str(body.get("service") or "")
    if vid == ACCOUNT:
        vid = account_key(who["sub"])
    else:
        A.own_car(who, vid)
    now = int(time.time())
    if renew and NEEDS.get(sid) and not renewing(vid, NEEDS[sid], now):
        n = service(NEEDS[sid])["name"]
        raise A.Refused(400, "%s goes with %s, which is ending: keep %s first" % (service(sid)["name"], n, n))
    also = []
    if not renew:       # cancelling Tracking: what goes with it stops with it
        for dep in [k for k, v in NEEDS.items() if v == sid]:
            it = A.ddb.get_item(TableName=SUBS, Key={"vehicle_id": {"S": vid}, "service": {"S": dep}}).get("Item")
            if it and it.get("auto_renew", {}).get("BOOL", True) and sub_state(it, now) != "off":
                A.ddb.update_item(TableName=SUBS, Key={"vehicle_id": {"S": vid}, "service": {"S": dep}},
                                  UpdateExpression="SET auto_renew = :r", ExpressionAttributeValues={":r": {"BOOL": False}})
                also.append(service(dep)["name"])
    try:
        A.ddb.update_item(TableName=SUBS, Key={"vehicle_id": {"S": vid}, "service": {"S": sid}},
                          UpdateExpression="SET auto_renew = :r", ConditionExpression="attribute_exists(vehicle_id)",
                          ExpressionAttributeValues={":r": {"BOOL": renew}})
    except ClientError as e:
        if e.response["Error"]["Code"] == "ConditionalCheckFailedException":
            raise A.Refused(404, "No such subscription")
        raise
    publish_car(vid)
    return {"message": "It will renew each month again" if renew else
            "Cancelled: it keeps working until the end of the month paid for, then stops"
            + (" (and so do %s, which go with it)" % " and ".join(also) if also else ""), "also": also}


def payments(who, body):
    A.must_be_approved(who)
    return {"payments": payments_of(who["sub"])}


def payments_of(sub, limit=50):
    r = A.ddb.query(TableName=PAYMENTS, KeyConditionExpression="#o = :o", ExpressionAttributeNames={"#o": "owner"},
                    ExpressionAttributeValues={":o": {"S": sub}}, ScanIndexForward=False, Limit=limit)
    return [{"payment_id": A.s(p, "payment_id"), "at": A.s(p, "at"), "amount": money(A.s(p, "amount_pence", "0")),
             "status": A.s(p, "status"), "kind": A.s(p, "kind"), "card": A.s(p, "card"), "message": A.s(p, "message"),
             "items": json.loads(A.s(p, "items", "[]"))} for p in r.get("Items", [])]


# ------------------------------------------------------------------ renewals (daily, and from the Admin page)
def renew(now=None):
    """Charges each account once for its subscriptions due within a day (simulated). A failed charge leaves them to
    run into their grace days; it's tried again the next day."""
    now = int(now or time.time())
    due = {}
    every = A.scan_all(SUBS)
    tracked = {(A.s(it, "vehicle_id"), A.s(it, "service")) for it in every
               if it.get("auto_renew", {}).get("BOOL", True) and sub_state(it, now) != "off"}
    for it in every:
        if not it.get("auto_renew", {}).get("BOOL", True):
            continue
        until = int(A.s(it, "paid_until", "0"))
        if until - now <= 86400 and now < until + GRACE_DAYS * 86400:
            need = NEEDS.get(A.s(it, "service"))
            if need and (A.s(it, "vehicle_id"), need) not in tracked:
                # goes with Tracking, which the car hasn't got (bought before 1.24.0, or Tracking ended): it stops
                A.ddb.update_item(TableName=SUBS, Key={"vehicle_id": it["vehicle_id"], "service": it["service"]},
                                  UpdateExpression="SET auto_renew = :r", ExpressionAttributeValues={":r": {"BOOL": False}})
                continue
            due.setdefault(A.s(it, "owner"), []).append(it)
    prices = {c["id"]: c["pence"] for c in catalogue()}
    done = {"accounts": 0, "paid": 0, "failed": 0}
    for owner, its in due.items():
        a = A.account(owner) or {}
        if A.s(a, "status") != "approved" or a.get("free", {}).get("BOOL", False):
            continue                                 # not approved, or free: nothing charged
        card = json.loads(A.s(a, "card", "null") or "null") or {"brand": "Card", "last4": "????"}
        names = {}
        lines = []
        for it in its:
            vid = A.s(it, "vehicle_id")
            if vid not in names:
                v = {} if vid.startswith("acct:") else A.ddb.get_item(TableName=A.VEHICLES, Key={"vehicle_id": {"S": vid}}).get("Item") or {}
                names[vid] = "Your account" if vid.startswith("acct:") else A.s(v, "name", vid)
            lines.append({"vehicle_id": vid, "car": names[vid], "service": A.s(it, "service"),
                          "name": next((c["name"] for c in SERVICES if c["id"] == A.s(it, "service")), A.s(it, "service")),
                          "pence": prices.get(A.s(it, "service"), int(A.s(it, "pence", "0")))})
        total = sum(x["pence"] for x in lines)
        ok = not a.get("billing_fail", {}).get("BOOL", False)
        msg = ("Renewed: paid %s" % money(total)) if ok else "Renewal failed: the card was declined"
        pid = record_payment(owner, total, ok, "renewal", lines, card, msg)
        done["accounts"] += 1
        done["paid" if ok else "failed"] += 1
        for it in its:
            key = {"vehicle_id": it["vehicle_id"], "service": it["service"]}
            if ok:
                until = int(A.s(it, "paid_until", "0"))
                new = add_month(until if until > now - 86400 * GRACE_DAYS else now)
                A.ddb.update_item(TableName=SUBS, Key=key, UpdateExpression="SET paid_until = :u, last_payment = :p, renewal_failed = :f",
                                  ExpressionAttributeValues={":u": {"N": str(new)}, ":p": {"S": pid}, ":f": {"BOOL": False}})
            else:
                A.ddb.update_item(TableName=SUBS, Key=key, UpdateExpression="SET renewal_failed = :f",
                                  ExpressionAttributeValues={":f": {"BOOL": True}})
        for vid in names:
            publish_car(vid)
    return done


# ------------------------------------------------------------------ admin
def admin_prices(who, body):
    A.must_be_admin(who)
    if body.get("prices"):
        cur = setting("catalogue", {})
        for sid, p in body["prices"].items():
            service(sid)
            p = int(p)
            if not 0 <= p <= 100000:
                raise A.Refused(400, "A price is between £0 and £1000 a month")
            cur[sid] = p
        put_setting("catalogue", cur)
    return {"catalogue": catalogue(), "message": "Prices saved: new subscriptions and renewals use them"}


def admin_apks(who, body):
    A.must_be_admin(who)
    have = setting("apks", {})
    write_apk_index(have)        # the cars' list, kept in step (apps uploaded before there was one)
    return {"apps": [dict({"app": a, "name": "RallyDash " + n}, **(have.get(a) or {})) for a, n in APPS.items()],
            "bucket": bool(APK_BUCKET)}


def apk_key(app, version):
    if app not in APPS:
        raise A.Refused(400, "No such app")
    version = str(version or "").strip()
    if not re.fullmatch(r"[0-9][0-9A-Za-z.\-]{0,19}", version):
        raise A.Refused(400, "A version like 2.5.0")
    return "apks/%s/%s/RallyDash-%s-%s.apk" % (app, version, APPS[app].replace(" ", ""), version)


def admin_apk_upload(who, body):
    """An address the browser sends the APK to, straight into the APK bucket (15 minutes)."""
    A.must_be_admin(who)
    if not APK_BUCKET:
        raise A.Refused(400, "No APK bucket: run the site step of deploy.ps1")
    key = apk_key(str(body.get("app") or ""), body.get("version"))
    url = s3v.generate_presigned_url("put_object", ExpiresIn=900, Params={
        "Bucket": APK_BUCKET, "Key": key, "ContentType": "application/vnd.android.package-archive"})
    return {"url": url, "key": key}


def admin_apk_done(who, body):
    A.must_be_admin(who)
    app = str(body.get("app") or "")
    key = apk_key(app, body.get("version"))
    try:
        h = A.s3.head_object(Bucket=APK_BUCKET, Key=key)
    except ClientError:
        raise A.Refused(404, "The upload didn't arrive: try again")
    have = setting("apks", {})
    have[app] = {"version": str(body.get("version")).strip(), "key": key, "size": h.get("ContentLength", 0),
                 "uploaded": A.now_iso(), "by": who["email"], "etag": str(h.get("ETag", "")).strip('"')}
    put_setting("apks", have)
    write_apk_index(have)
    return {"message": "%s %s is now the download" % (APPS[app], have[app]["version"])}


def operator_apk(event):
    """From publish-apks.ps1 (the operator's own AWS sign-in, invoking this function directly: never reachable through
    the site, whose requests always carry a route). {"rallydash": "apk_key", app, version} says where to put the file;
    {"rallydash": "apk_done", app, version, by} makes it the current version, as the Admin page's upload does."""
    try:
        app, version = str(event.get("app") or ""), str(event.get("version") or "").strip()
        if not APK_BUCKET:
            raise A.Refused(400, "No APK bucket: run the site step of deploy.ps1")
        key = apk_key(app, version)
        if event.get("rallydash") == "apk_key":
            return {"ok": True, "bucket": APK_BUCKET, "key": key}
        who = {"email": "publish-apks (%s)" % str(event.get("by") or "operator")[:80]}
        try:
            h = A.s3.head_object(Bucket=APK_BUCKET, Key=key)
        except ClientError:
            raise A.Refused(404, "The file isn't in the APK bucket: upload it first")
        have = setting("apks", {})
        have[app] = {"version": version, "key": key, "size": h.get("ContentLength", 0), "uploaded": A.now_iso(),
                     "by": who["email"], "etag": str(h.get("ETag", "")).strip('"')}
        put_setting("apks", have)
        write_apk_index(have)
        return {"ok": True, "message": "%s %s is now the download" % (APPS[app], version)}
    except A.Refused as e:
        return {"ok": False, "error": e.message}


def admin_billing_fail(who, body):
    """For trying out lapses: this customer's renewals are declined until switched back."""
    A.must_be_admin(who)
    sub = str(body.get("sub") or "")
    if not A.account(sub):
        raise A.Refused(404, "No such account")
    on = bool(body.get("on"))
    A.ddb.update_item(TableName=A.ACCOUNTS, Key={"sub": {"S": sub}}, UpdateExpression="SET billing_fail = :f",
                      ExpressionAttributeValues={":f": {"BOOL": on}})
    return {"message": "Their renewals will now be declined" if on else "Their renewals will now go through"}


def admin_free(who, body):
    """Every service free for this account (all its cars, now and new ones), or back to what it pays for."""
    A.must_be_admin(who)
    sub = str(body.get("sub") or "")
    a = A.account(sub)
    if not a:
        raise A.Refused(404, "No such account")
    on = bool(body.get("on"))
    A.ddb.update_item(TableName=A.ACCOUNTS, Key={"sub": {"S": sub}}, UpdateExpression="SET #fr = :f, free_by = :b, free_changed = :t",
                      ExpressionAttributeNames={"#fr": "free"}, ExpressionAttributeValues={":f": {"BOOL": on}, ":b": {"S": who["email"]}, ":t": {"S": A.now_iso()}})
    cars = cars_of(sub)
    for v in cars:
        publish_car(A.s(v, "vehicle_id"))
    n = len(cars)
    cars_txt = "their car" if n == 1 else "their %d cars" % n
    return {"message": ("Free for all services: %s now %s everything, and nothing is charged" % (cars_txt, "has" if n == 1 else "have"))
            if on else ("Free access ended: %s now %s only what they pay for (anything else goes off once the car has stopped)"
                        % (cars_txt, "keeps" if n == 1 else "keep"))}


def admin_renew_now(who, body):
    A.must_be_admin(who)
    r = renew()
    return dict(r, message="Renewals: %(accounts)d accounts, %(paid)d paid, %(failed)d declined" % r)


def billing_summary():
    """sub -> "3 active", "1 lapsed", ... for the customers list."""
    now = int(time.time())
    out = {}
    for it in A.scan_all(SUBS):
        st = sub_state(it, now)
        k = "lapsed" if st in ("grace", "off") else "active"
        o = out.setdefault(A.s(it, "owner"), {"active": 0, "lapsed": 0})
        if not (st == "off" and not it.get("auto_renew", {}).get("BOOL", True)):
            o[k] += 1
    res = {sub: (", ".join(("%d %s" % (n, k)) for k, n in c.items() if n) or "none") for sub, c in out.items()}
    for a in A.scan_all(A.ACCOUNTS):
        if a.get("free", {}).get("BOOL", False):
            res[A.s(a, "sub")] = "free (all services)"
    return res


def customer_billing(sub):
    now = int(time.time())
    a = A.account(sub) or {}
    subs = []
    names = {}
    for it in subs_of_owner(sub):
        vid = A.s(it, "vehicle_id")
        if vid not in names:
            v = {} if vid.startswith("acct:") else A.ddb.get_item(TableName=A.VEHICLES, Key={"vehicle_id": {"S": vid}}).get("Item") or {}
            names[vid] = "Account" if vid.startswith("acct:") else A.s(v, "name", vid)
        x = sub_out(it, now)
        x.update({"vehicle_id": vid, "car": names[vid],
                  "name": next((c["name"] for c in SERVICES if c["id"] == x["service"]), x["service"])})
        subs.append(x)
    return {"subscriptions": sorted(subs, key=lambda x: (x["car"].lower(), x["name"])),
            "payments": payments_of(sub, 20), "card": json.loads(A.s(a, "card", "null") or "null"),
            "billing_fail": a.get("billing_fail", {}).get("BOOL", False),
            "free": a.get("free", {}).get("BOOL", False), "free_by": A.s(a, "free_by"), "free_changed": A.s(a, "free_changed")}


ROUTES = {
    "GET /api/shop": shop,
    "POST /api/cars/new": new_car,
    "POST /api/checkout": checkout,
    "POST /api/subscriptions/cancel": lambda w, b: cancel(w, b, False),
    "POST /api/subscriptions/resume": lambda w, b: cancel(w, b, True),
    "GET /api/payments": payments,
    "POST /api/download": download,
    "GET /api/install-link": install_link,
    "POST /api/install-link": install_link,
    "GET /api/admin/prices": admin_prices,
    "POST /api/admin/prices": admin_prices,
    "GET /api/admin/apks": admin_apks,
    "POST /api/admin/apks/upload": admin_apk_upload,
    "POST /api/admin/apks/done": admin_apk_done,
    "POST /api/admin/billing/fail": admin_billing_fail,
    "POST /api/admin/billing/renew": admin_renew_now,
    "POST /api/admin/billing/free": admin_free,
}
