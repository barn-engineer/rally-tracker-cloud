"""RallyDash accounts: the API behind https://account.rally-tracker.co.uk.

Every route under /api (except POST /api/car/register, which goes to the registration function) is behind the
HTTP API's JWT authorizer: API Gateway has already checked the Cognito ID token (signature, expiry, issuer, this
site's client) before this runs. Its claims arrive in event.requestContext.authorizer.jwt.claims.

Here, on top:
  - an account is approved as soon as it has signed up and confirmed its email (1.21.0: no waiting for the admin),
    and can then add cars and buy services straight away; the admin can still suspend it;
  - an account only ever sees and changes its own cars and codes;
  - the admin routes need the "admins" group AND two-factor sign-in switched on for that admin.

Also the Cognito post-confirmation trigger: a new, email-verified account is recorded as approved, and the admin is
emailed (SNS) to say who signed up.

Tables: RallyAccounts (sub -> email, status, link_hash; index link_hash-index), RallyVehicles (+ owner, index
owner-index), RallyRegistrations (+ owner, code_id; indexes owner-index, code_id-index), RallyShares (viewer +
vehicle_id -> owner; index vehicle_id-index): a car shared with another account, to see in the tracker.
"""
import base64
import hashlib
import secrets
import json
import os
import re
import time
import uuid

import boto3
from botocore.exceptions import ClientError

REGION = os.environ.get("AWS_REGION", "eu-west-1")
POOL = os.environ.get("USER_POOL_ID", "")
ACCOUNTS = os.environ.get("ACCOUNTS_TABLE", "RallyAccounts")
VEHICLES = os.environ.get("VEHICLES_TABLE", "RallyVehicles")
CODES = os.environ.get("CODES_TABLE", "RallyRegistrations")
REG_FN = os.environ.get("REGISTRATION_FUNCTION", "rallydash-registration")
SHARES = os.environ.get("SHARES_TABLE", "RallyShares")
TRACKER_URL = os.environ.get("TRACKER_URL", "https://rally-tracker.co.uk/")
ADMIN_TOPIC = os.environ.get("ADMIN_TOPIC", "")
SITE = os.environ.get("SITE_URL", "https://account.rally-tracker.co.uk")
LOG_BUCKET = os.environ.get("LOG_BUCKET", "")
# what each car keeps in the log bucket: its full logs, its cameras' recordings, its settings backups, its name
CAR_PREFIXES = (("logs", "rallydash/%s/"), ("video", "video/%s/"), ("backups", "backups/%s/"), ("name", "cars/%s/"))
USAGE_MAX_OBJECTS = 200000

ddb = boto3.client("dynamodb", region_name=REGION)
idp = boto3.client("cognito-idp", region_name=REGION)
lam = boto3.client("lambda", region_name=REGION)
iot = boto3.client("iot", region_name=REGION)
sns = boto3.client("sns", region_name=REGION)
s3 = boto3.client("s3", region_name=REGION)
_mfa_cache = {}


class Refused(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status, self.message = status, message


def s(item, k, default=None):
    v = item.get(k)
    if v is None:
        return default
    return v.get("S", v.get("N", default))


def now_iso():
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


# ------------------------------------------------------------------ who is asking
def caller(event):
    c = ((event.get("requestContext") or {}).get("authorizer") or {}).get("jwt", {}).get("claims") or {}
    if not c.get("sub"):
        raise Refused(401, "Sign in first")
    groups = c.get("cognito:groups") or []
    if isinstance(groups, str):     # HTTP APIs pass lists as "[a b]"
        groups = groups.strip("[]").replace(",", " ").split()
    return {"sub": c["sub"], "email": c.get("email", ""), "username": c.get("cognito:username", c["sub"]),
            "admin": "admins" in groups}


def account(sub):
    return ddb.get_item(TableName=ACCOUNTS, Key={"sub": {"S": sub}}).get("Item") or {}


def must_be_approved(who):
    # 1.21.0: only a suspended account is stopped. (A "pending" one, from before, is approved by GET /api/me.)
    st = s(account(who["sub"]), "status", "approved")
    if st == "suspended":
        raise Refused(403, "Your account is suspended")


def approve_now(sub, by):
    """An account signed up (or waiting from before 1.21.0): approved. Never un-suspends one."""
    try:
        ddb.update_item(TableName=ACCOUNTS, Key={"sub": {"S": sub}},
                        UpdateExpression="SET #s = :a, approved = :t, approved_by = :b",
                        ConditionExpression="attribute_not_exists(#s) OR #s = :p",
                        ExpressionAttributeNames={"#s": "status"},
                        ExpressionAttributeValues={":a": {"S": "approved"}, ":p": {"S": "pending"}, ":t": {"S": now_iso()}, ":b": {"S": by}})
    except ClientError as e:
        if e.response["Error"]["Code"] != "ConditionalCheckFailedException":
            raise


MFA_METHODS = ("SOFTWARE_TOKEN_MFA", "EMAIL_OTP")      # an authenticator app, or a code by email


def mfa_methods(username, fresh=False):
    """Which two-factor methods this user has on (asked of Cognito; kept a minute for the admin pages' requests)."""
    hit = _mfa_cache.get(username)
    if hit and hit[1] > time.time() and not fresh:
        return hit[0]
    u = idp.admin_get_user(UserPoolId=POOL, Username=username)
    on = [m for m in (u.get("UserMFASettingList") or []) if m in MFA_METHODS]
    _mfa_cache[username] = (on, time.time() + 60)
    return on


def has_mfa(username, fresh=False):
    m = mfa_methods(username, fresh)
    return bool(m) if isinstance(m, list) else bool(m)


def must_be_admin(who):
    if not who["admin"]:
        raise Refused(403, "Not an admin")
    if not has_mfa(who["username"]):
        raise Refused(403, "Admins must switch on two-factor sign-in first (Account › Two-factor: the app, or email codes)")


def own_car(who, vehicle_id):
    v = ddb.get_item(TableName=VEHICLES, Key={"vehicle_id": {"S": str(vehicle_id)}}).get("Item")
    if not v or s(v, "owner") != who["sub"]:
        raise Refused(404, "No such car")
    return v


def controller_of(vid):
    """What the car's controller last said about itself (cars/<car>/controller.json, written by the controller):
    its address on the car's Wi-Fi for the dash and trip tablets, its key, its version, when. None if never."""
    if not LOG_BUCKET or not vid:
        return None
    try:
        raw = s3.get_object(Bucket=LOG_BUCKET, Key="cars/%s/controller.json" % vid)["Body"].read(8192)
        j = json.loads(raw)
    except (ClientError, ValueError):
        return None
    if not isinstance(j, dict):
        return None
    def txt(k, n=80):
        v = j.get(k)
        return str(v)[:n] if isinstance(v, (str, int, float)) and str(v) else None
    ip = txt("ip", 45)
    if ip and not re.fullmatch(r"[0-9a-fA-F.:]{3,45}", ip):
        ip = None
    def port(k, d):
        try:
            p = int(j.get(k, d))
            return p if 0 < p < 65536 else d
        except (TypeError, ValueError):
            return d
    dp, tp = port("dash_port", 8080), port("trip_port", 8090)
    return {"ip": ip, "dash_url": "https://%s:%d/" % (ip, dp) if ip else None, "trip_url": "https://%s:%d/" % (ip, tp) if ip else None,
            "key": txt("key", 40), "version": txt("version", 20), "network": txt("network", 40),
            "hotspot": bool(j.get("hotspot")), "updated_ms": j.get("updated_ms") if isinstance(j.get("updated_ms"), (int, float)) else None}


def car_out(v, with_owner=False):
    o = {"vehicle_id": s(v, "vehicle_id"), "name": s(v, "name", ""), "number": s(v, "number", ""), "created": s(v, "created"),
         "registered": s(v, "registered"), "status": s(v, "status", "active")}
    if with_owner:
        o["owner"] = s(v, "owner")
        o["note"] = s(v, "note")
    return o


def code_out(c):
    return {"code_id": s(c, "code_id"), "vehicle_name": s(c, "vehicle_name"), "vehicle_id": s(c, "vehicle_id"),
            "expires": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(int(s(c, "expires_at", "0")))),
            "owner": s(c, "owner")}


def pending(c, now):
    return "used_at" not in c and "revoked" not in c and int(s(c, "expires_at", "0")) > now


def invoke_registration(payload):
    r = lam.invoke(FunctionName=REG_FN, Payload=json.dumps(payload).encode())
    return json.loads(r["Payload"].read())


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


def scan_all(table):
    items, start = [], None
    while True:
        kw = {"TableName": table}
        if start:
            kw["ExclusiveStartKey"] = start
        r = ddb.scan(**kw)
        items += r.get("Items", [])
        start = r.get("LastEvaluatedKey")
        if not start:
            return items


# ------------------------------------------------------------------ an account's own things
def me(who, body):
    a = account(who["sub"])
    if not a:      # e.g. made by the admin in the console: record it
        try:
            ddb.put_item(TableName=ACCOUNTS, Item={"sub": {"S": who["sub"]}, "email": {"S": who["email"]},
                                                   "status": {"S": "pending"}, "created": {"S": now_iso()}},
                         ConditionExpression="attribute_not_exists(#s)", ExpressionAttributeNames={"#s": "sub"})
        except ClientError as e:
            if e.response["Error"]["Code"] != "ConditionalCheckFailedException":
                raise
        a = account(who["sub"])
    if s(a, "status", "pending") == "pending":      # nobody waits for approval any more (1.21.0)
        approve_now(who["sub"], "automatic (signed in)")
        a = account(who["sub"])
    return {"email": who["email"], "status": s(a, "status", "pending"), "admin": who["admin"],
            "mfa": has_mfa(who["username"], fresh=True), "mfa_methods": mfa_methods(who["username"]), "created": s(a, "created")}


def my_cars(who, body):
    must_be_approved(who)
    cars = query_all(TableName=VEHICLES, IndexName="owner-index", KeyConditionExpression="#o = :o",
                     ExpressionAttributeNames={"#o": "owner"}, ExpressionAttributeValues={":o": {"S": who["sub"]}})
    out = []
    for v in cars:
        c = car_out(v)
        c["controller"] = controller_of(c["vehicle_id"]) if c.get("registered") else None
        out.append(c)
    return {"cars": sorted(out, key=lambda c: c["name"].lower())}


# ------------------------------------------------------------------ the account's public link
def link_state(who, body):
    must_be_approved(who)
    a = account(who["sub"])
    # allowed: a public link shows cars with Tracking only, so it's offered once a car has it (1.22.0)
    return {"on": "link_hash" in a, "created": s(a, "link_created"), "allowed": billing.has_tracking(who["sub"])}


def link_new(who, body):
    """A new public link: the old one (if any) stops working. The link is shown only now."""
    must_be_approved(who)
    if not billing.has_tracking(who["sub"]):
        raise Refused(403, "A public link shows your cars' live positions, which come with Tracking: add it to a car first (Services)")
    token = base64.urlsafe_b64encode(secrets.token_bytes(24)).decode().rstrip("=")
    ddb.update_item(TableName=ACCOUNTS, Key={"sub": {"S": who["sub"]}}, UpdateExpression="SET link_hash = :h, link_created = :t",
                    ExpressionAttributeValues={":h": {"S": hashlib.sha256(token.encode()).hexdigest()}, ":t": {"S": now_iso()}})
    return {"url": TRACKER_URL + "?share=" + token, "created": now_iso()}


def link_off(who, body):
    must_be_approved(who)
    ddb.update_item(TableName=ACCOUNTS, Key={"sub": {"S": who["sub"]}}, UpdateExpression="REMOVE link_hash, link_created")
    return {"message": "The public link is off"}


def my_codes(who, body):
    must_be_approved(who)
    now = int(time.time())
    codes = query_all(TableName=CODES, IndexName="owner-index", KeyConditionExpression="#o = :o",
                      ExpressionAttributeNames={"#o": "owner"}, ExpressionAttributeValues={":o": {"S": who["sub"]}})
    return {"codes": [code_out(c) for c in codes if pending(c, now)]}


def new_code(who, body):
    must_be_approved(who)
    req = {"action": "issue", "owner": who["sub"], "created_by": who["email"]}
    if body.get("vehicle_id"):
        car = own_car(who, body["vehicle_id"])      # a replacement phone: only for your own car
        req["vehicle_id"] = str(body["vehicle_id"])
        # a car's first controller: only once it has a service (a replacement for a registered car is always fine)
        if not s(car, "registered") and not billing.car_has_service(who["sub"], req["vehicle_id"]):
            raise Refused(402, "Choose at least one service for this car first (Services), then get its registration code")
    else:
        raise Refused(400, "Add the car first (Add a car), choose its services, then get its registration code")
    r = invoke_registration(req)
    if not r.get("ok"):
        raise Refused(400, r.get("message", "No code made"))
    return {"code": r["code"], "code_id": r["code_id"], "expires": r["expires"], "vehicle_name": r["vehicle_name"]}


def cancel_code(who, body):
    must_be_approved(who)
    r = invoke_registration({"action": "revoke", "code_id": str(body.get("code_id") or ""), "owner": who["sub"]})
    if not r.get("ok"):
        raise Refused(404, r.get("message", "No such code"))
    return {"message": "Cancelled"}


def rename_car(who, body):
    must_be_approved(who)
    own_car(who, body.get("vehicle_id"))
    if "number" in body and "name" not in body:
        # the car's competition number (1 to 4 letters or digits), shown on the Rally Tracker's Control Centre; "" removes it
        n = str(body.get("number") or "").strip().upper()
        if n and not re.fullmatch(r"[0-9A-Z]{1,4}", n):
            raise Refused(400, "A car number is 1 to 4 letters or digits, like 12 or 7A")
        key = {"vehicle_id": {"S": str(body["vehicle_id"])}}
        if n:
            ddb.update_item(TableName=VEHICLES, Key=key, UpdateExpression="SET #n = :n", ExpressionAttributeNames={"#n": "number"},
                            ExpressionAttributeValues={":n": {"S": n}})
        else:
            ddb.update_item(TableName=VEHICLES, Key=key, UpdateExpression="REMOVE #n", ExpressionAttributeNames={"#n": "number"})
        return {"message": ("Car number " + n) if n else "Car number removed", "number": n}
    name = str(body.get("name") or "").strip()
    if not name or len(name) > 64:
        raise Refused(400, "Give the car a name (up to 64 characters)")
    ddb.update_item(TableName=VEHICLES, Key={"vehicle_id": {"S": str(body["vehicle_id"])}},
                    UpdateExpression="SET #n = :n", ExpressionAttributeNames={"#n": "name"},
                    ExpressionAttributeValues={":n": {"S": name}})
    # and for the car's controller, which follows it within a few minutes
    try:
        invoke_registration({"action": "name", "vehicle_id": str(body["vehicle_id"]), "name": name})
    except Exception as e:
        print("car name not passed to the controller:", repr(e))
    return {"message": "Renamed"}


# ------------------------------------------------------------------ the admin
def admin_accounts(who, body):
    must_be_admin(who)
    accts = scan_all(ACCOUNTS)
    return {"accounts": sorted(({"sub": s(a, "sub"), "email": s(a, "email"), "status": s(a, "status", "pending"),
                                 "created": s(a, "created"), "approved": s(a, "approved")} for a in accts),
                               key=lambda a: (a["status"] != "pending", a["email"] or ""))}


def admin_customers(who, body):
    """Every account with what it has: cars, codes waiting, billing. Nothing of what its cars did."""
    must_be_admin(who)
    now = int(time.time())
    cars, off, codes = {}, {}, {}
    for v in scan_all(VEHICLES):
        o = s(v, "owner")
        if o:
            cars[o] = cars.get(o, 0) + 1
            if s(v, "status") == "disabled":
                off[o] = off.get(o, 0) + 1
    for c in scan_all(CODES):
        if pending(c, now) and s(c, "owner"):
            codes[s(c, "owner")] = codes.get(s(c, "owner"), 0) + 1
    out = []
    for a in scan_all(ACCOUNTS):
        sub = s(a, "sub")
        out.append({"sub": sub, "email": s(a, "email"), "status": s(a, "status", "pending"), "created": s(a, "created"),
                    "approved": s(a, "approved"), "cars": cars.get(sub, 0), "cars_off": off.get(sub, 0),
                    "codes": codes.get(sub, 0), "billing": s(a, "billing", "not set up"), "you": sub == who["sub"]})
    bills = billing.billing_summary()
    for a in out:
        a["billing"] = bills.get(a["sub"], "none")
    out.sort(key=lambda a: (a["status"] != "pending", (a["email"] or "").lower()))
    return {"customers": out, "unowned_cars": sum(1 for v in scan_all(VEHICLES) if not s(v, "owner"))}


def car_usage(vid):
    """Bytes and files a car keeps in S3 (sizes only: no file is read)."""
    u = {"bytes": 0, "files": 0}
    if not LOG_BUCKET or not vid:
        return u
    for kind, pre in CAR_PREFIXES:
        b = n = 0
        kw = {"Bucket": LOG_BUCKET, "Prefix": pre % vid}
        while True:
            try:
                r = s3.list_objects_v2(**kw)
            except ClientError as e:
                print("usage not read:", vid, repr(e))
                break
            for o in r.get("Contents", []):
                b += o.get("Size", 0)
                n += 1
            if not r.get("IsTruncated") or n >= USAGE_MAX_OBJECTS:
                break
            kw["ContinuationToken"] = r["NextContinuationToken"]
        u[kind] = {"bytes": b, "files": n}
        u["bytes"] += b
        u["files"] += n
    return u


def cognito_user(sub):
    try:
        u = idp.admin_get_user(UserPoolId=POOL, Username=sub)
    except ClientError as e:
        if e.response["Error"]["Code"] == "UserNotFoundException":
            return None
        raise
    return u


def admin_customer(who, body):
    """One customer in detail: their sign-in state, cars (with storage) and codes. Not where the cars have been."""
    must_be_admin(who)
    sub = str(body.get("sub") or "")
    a = account(sub)
    if not a:
        raise Refused(404, "No such account")
    u = cognito_user(sub)
    mfa = [m for m in ((u or {}).get("UserMFASettingList") or []) if m in MFA_METHODS]
    now = int(time.time())
    cars = []
    for v in query_all(TableName=VEHICLES, IndexName="owner-index", KeyConditionExpression="#o = :o",
                       ExpressionAttributeNames={"#o": "owner"}, ExpressionAttributeValues={":o": {"S": sub}}):
        c = car_out(v, True)
        c["usage"] = car_usage(c["vehicle_id"])
        cars.append(c)
    cars.sort(key=lambda c: c["name"].lower())
    codes = [code_out(c) for c in query_all(TableName=CODES, IndexName="owner-index", KeyConditionExpression="#o = :o",
                                            ExpressionAttributeNames={"#o": "owner"}, ExpressionAttributeValues={":o": {"S": sub}})
             if pending(c, now)]
    return {"sub": sub, "email": s(a, "email"), "status": s(a, "status", "pending"), "created": s(a, "created"),
            "approved": s(a, "approved"), "approved_by": s(a, "approved_by"), "billing": s(a, "billing", "not set up"),
            "public_link": bool(s(a, "link_hash")), "you": sub == who["sub"],
            "sign_in": None if not u else {"state": u.get("UserStatus"), "enabled": u.get("Enabled", True),
                                            "mfa": mfa, "changed": str(u.get("UserLastModifiedDate") or "")[:19]},
            "cars": cars, "codes": codes, "billing": billing.customer_billing(sub),
            "usage": {"bytes": sum(c["usage"]["bytes"] for c in cars), "files": sum(c["usage"]["files"] for c in cars)}}


def must_be_customer(who, body):
    must_be_admin(who)
    sub = str(body.get("sub") or "")
    if not account(sub):
        raise Refused(404, "No such account")
    if sub == who["sub"]:
        raise Refused(400, "Not your own account: use the Account page")
    if not cognito_user(sub):
        raise Refused(404, "This account has no sign-in")
    return sub


def admin_reset_mfa(who, body):
    """Two-factor off (app and email codes): for a lost phone, or so a forgotten password can be reset by email."""
    sub = must_be_customer(who, body)
    idp.admin_set_user_mfa_preference(UserPoolId=POOL, Username=sub,
                                      SoftwareTokenMfaSettings={"Enabled": False, "PreferredMfa": False},
                                      EmailMfaSettings={"Enabled": False, "PreferredMfa": False})
    _mfa_cache.pop(sub, None)
    return {"message": "Two-factor switched off. They can switch it on again from their Account page."}


def admin_reset_password(who, body):
    """Their password stops working; the next sign-in asks for a code emailed to them and a new password."""
    sub = must_be_customer(who, body)
    m = mfa_methods(sub, True)
    if isinstance(m, list) and "EMAIL_OTP" in m:
        # Cognito won't send a reset code to the address that gets their sign-in codes: email codes go off first
        idp.admin_set_user_mfa_preference(UserPoolId=POOL, Username=sub, EmailMfaSettings={"Enabled": False, "PreferredMfa": False})
        _mfa_cache.pop(sub, None)
    u = cognito_user(sub)
    if u and u.get("UserStatus") == "FORCE_CHANGE_PASSWORD":
        # never chose a password (an invited account): send the invitation with a new temporary password again
        email = s(account(sub), "email") or next((x["Value"] for x in u.get("UserAttributes", []) if x["Name"] == "email"), "")
        idp.admin_create_user(UserPoolId=POOL, Username=email, MessageAction="RESEND", DesiredDeliveryMediums=["EMAIL"])
        return {"message": "They had never set a password: the invitation was sent again, with a new temporary password."}
    try:
        idp.admin_reset_user_password(UserPoolId=POOL, Username=sub)
    except ClientError as e:
        if e.response["Error"]["Code"] in ("NotAuthorizedException", "InvalidParameterException"):
            raise Refused(400, "The sign-in service won't reset this one: " + e.response["Error"].get("Message", ""))
        raise
    idp.admin_user_global_sign_out(UserPoolId=POOL, Username=sub)
    return {"message": "Password reset: they're signed out, and at their next sign-in they get a code by email to set a new one."
            + (" Their email codes were switched off first." if isinstance(m, list) and "EMAIL_OTP" in m else "")}


def admin_sign_out(who, body):
    sub = must_be_customer(who, body)
    idp.admin_user_global_sign_out(UserPoolId=POOL, Username=sub)
    return {"message": "Signed out everywhere (within the hour on pages already open)."}


def admin_replace_controller(who, body):
    """A code for a new or reset controller for a customer's car: the old controller stops working once it's used."""
    must_be_admin(who)
    vid = str(body.get("vehicle_id") or "")
    v = ddb.get_item(TableName=VEHICLES, Key={"vehicle_id": {"S": vid}}).get("Item")
    if not v:
        raise Refused(404, "No such car")
    r = invoke_registration({"action": "issue", "vehicle_id": vid, "owner": s(v, "owner") or who["sub"], "created_by": who["email"]})
    if not r.get("ok"):
        raise Refused(400, r.get("message", "No code made"))
    return {"message": "Code made", "code": r["code"], "expires": r["expires"], "vehicle_name": r["vehicle_name"]}


def admin_set_status(who, body, status):
    must_be_admin(who)
    sub = str(body.get("sub") or "")
    a = account(sub)
    if not a:
        raise Refused(404, "No such account")
    if sub == who["sub"]:
        raise Refused(400, "Not your own account")
    username = sub
    try:
        if status == "suspended":
            ddb.update_item(TableName=ACCOUNTS, Key={"sub": {"S": sub}}, UpdateExpression="REMOVE link_hash, link_created")
            idp.admin_disable_user(UserPoolId=POOL, Username=username)
            idp.admin_user_global_sign_out(UserPoolId=POOL, Username=username)
        else:
            idp.admin_enable_user(UserPoolId=POOL, Username=username)
    except ClientError as e:
        if e.response["Error"]["Code"] != "UserNotFoundException":
            raise
    ddb.update_item(TableName=ACCOUNTS, Key={"sub": {"S": sub}},
                    UpdateExpression="SET #s = :s, " + ("approved = :t, approved_by = :b" if status == "approved" else "changed = :t, changed_by = :b"),
                    ExpressionAttributeNames={"#s": "status"},
                    ExpressionAttributeValues={":s": {"S": status}, ":t": {"S": now_iso()}, ":b": {"S": who["email"]}})
    return {"message": "Approved" if status == "approved" else "Suspended"}


def admin_cars(who, body):
    must_be_admin(who)
    return {"cars": sorted((car_out(v, True) for v in scan_all(VEHICLES)), key=lambda c: c["name"].lower())}


def admin_car_state(who, body, active):
    """Switch a car's certificates off (its controller can no longer connect or upload) or back on."""
    must_be_admin(who)
    vid = str(body.get("vehicle_id") or "")
    if not ddb.get_item(TableName=VEHICLES, Key={"vehicle_id": {"S": vid}}).get("Item"):
        raise Refused(404, "No such car")
    n = 0
    try:
        for p in iot.list_thing_principals(thingName=vid).get("principals", []):
            if ":cert/" in p:
                iot.update_certificate(certificateId=p.rsplit("/", 1)[1], newStatus="ACTIVE" if active else "INACTIVE")
                n += 1
    except ClientError as e:
        if e.response["Error"]["Code"] != "ResourceNotFoundException":
            raise
    ddb.update_item(TableName=VEHICLES, Key={"vehicle_id": {"S": vid}}, UpdateExpression="SET #s = :s",
                    ExpressionAttributeNames={"#s": "status"}, ExpressionAttributeValues={":s": {"S": "active" if active else "disabled"}})
    return {"message": ("Switched on" if active else "Switched off") + " (%d certificate%s)" % (n, "" if n == 1 else "s")}


def admin_codes(who, body):
    must_be_admin(who)
    now = int(time.time())
    return {"codes": [code_out(c) for c in scan_all(CODES) if pending(c, now)]}


def admin_cancel_code(who, body):
    must_be_admin(who)
    r = invoke_registration({"action": "revoke", "code_id": str(body.get("code_id") or "")})
    if not r.get("ok"):
        raise Refused(404, r.get("message", "No such code"))
    return {"message": "Cancelled"}


ROUTES = {
    "GET /api/me": me,
    "GET /api/cars": my_cars,
    "GET /api/codes": my_codes,
    "POST /api/cars/code": new_code,
    "POST /api/cars/rename": rename_car,
    "POST /api/codes/cancel": cancel_code,
    "GET /api/link": link_state,
    "POST /api/link/new": link_new,
    "POST /api/link/off": link_off,
    "GET /api/admin/accounts": admin_accounts,
    "GET /api/admin/customers": admin_customers,
    "POST /api/admin/customer": admin_customer,
    "POST /api/admin/customer/reset-password": admin_reset_password,
    "POST /api/admin/customer/reset-mfa": admin_reset_mfa,
    "POST /api/admin/customer/sign-out": admin_sign_out,
    "POST /api/admin/cars/replace": admin_replace_controller,
    "POST /api/admin/accounts/approve": lambda w, b: admin_set_status(w, b, "approved"),
    "POST /api/admin/accounts/suspend": lambda w, b: admin_set_status(w, b, "suspended"),
    "GET /api/admin/cars": admin_cars,
    "POST /api/admin/cars/disable": lambda w, b: admin_car_state(w, b, False),
    "POST /api/admin/cars/enable": lambda w, b: admin_car_state(w, b, True),
    "GET /api/admin/codes": admin_codes,
    "POST /api/admin/codes/cancel": admin_cancel_code,
}


def reply(status, body):
    return {"statusCode": status, "headers": {"Content-Type": "application/json", "Cache-Control": "no-store"},
            "body": json.dumps(body)}


# ------------------------------------------------------------------ Cognito: a new account confirmed its email
def post_confirmation(event):
    if event.get("triggerSource") != "PostConfirmation_ConfirmSignUp":
        return event
    a = event["request"]["userAttributes"]
    try:
        t = now_iso()
        ddb.put_item(TableName=ACCOUNTS, Item={"sub": {"S": a["sub"]}, "email": {"S": a.get("email", "")},
                                               "status": {"S": "approved"}, "created": {"S": t},
                                               "approved": {"S": t}, "approved_by": {"S": "automatic (signed up)"}},
                     ConditionExpression="attribute_not_exists(#s)", ExpressionAttributeNames={"#s": "sub"})
    except ClientError as e:
        if e.response["Error"]["Code"] != "ConditionalCheckFailedException":
            raise
    if ADMIN_TOPIC:
        try:
            sns.publish(TopicArn=ADMIN_TOPIC, Subject="RallyDash: a new account",
                        Message="%s has signed up and verified their email. They can add cars and buy services now.\n\n"
                                "If it shouldn't be there, suspend it at %s/#admin" % (a.get("email", "Someone"), SITE))
        except ClientError as e:
            print("admin email not sent:", repr(e))
    return event


def handler(event, context):
    if isinstance(event, dict) and str(event.get("triggerSource", "")).startswith("PostConfirmation"):
        return post_confirmation(event)
    if isinstance(event, dict) and (event.get("source") == "aws.events" or event.get("rallydash") == "renew"):
        r = billing.renew()                         # the daily renewals (EventBridge)
        billing.write_apk_index()                   # and the cars' list of apps, in case it was missed
        print("renewals:", json.dumps(r))
        return r
    if isinstance(event, dict) and event.get("rallydash") == "cars" and "routeKey" not in event:
        # setup-accounts.ps1 after a deploy: every car's file again (1.34.0: each gets its live video address)
        n = sum(1 for it in scan_all(VEHICLES) if billing.publish_car(s(it, "vehicle_id")))
        print("car files written:", n)
        return {"written": n}
    if isinstance(event, dict) and event.get("rallydash") in ("apk_key", "apk_done") and "routeKey" not in event:
        return billing.operator_apk(event)          # publish-apks.ps1, invoking this function directly
    route = event.get("routeKey", "")
    if route == "POST /api/contact":            # 1.42.0: the Contact us form (no sign-in; checked in contact.py)
        import contact
        return contact.handle(event)
    if route == "POST /api/video/auth":         # the video relay's question about a connection (its own key)
        import video
        return video.auth_hook(event)
    if route == "POST /api/video/upload":       # 1.45.0: a camera with a recording to send (the car's own key)
        import recordings
        return recordings.upload_hook(event)
    if route in ("GET /api/setup/{code}", "GET /api/setup/{code}/app"):     # a car's controller set-up page: the code is checked
        try:
            return billing.setup_page(event) if route.endswith("{code}") else billing.setup_app(event)
        except Exception as e:
            print("error on", route, repr(e))
            return billing.install_page(500, "Something went wrong", "Try again in a minute.")
    if route == "GET /api/install/{token}":        # the controller's install link: no sign-in, the token is checked
        try:
            return billing.install_redirect(event)
        except Exception as e:
            print("error on", route, repr(e))
            return billing.install_page(500, "Something went wrong", "Try again in a minute.")
    fn = ROUTES.get(route)
    if not fn:
        return reply(404, {"message": "Not found"})
    try:
        who = caller(event)
        body = {}
        if event.get("body"):
            raw = event["body"]
            if event.get("isBase64Encoded"):
                import base64
                raw = base64.b64decode(raw).decode()
            if len(raw) > (65536 if route == "POST /api/manage/request" else 8192):
                raise Refused(413, "Too big")
            body = json.loads(raw)
            if not isinstance(body, dict):
                raise Refused(400, "Bad request")
        return reply(200, fn(who, body))
    except Refused as e:
        return reply(e.status, {"message": e.message})
    except (ValueError, TypeError):
        return reply(400, {"message": "Bad request"})
    except Exception as e:     # the details go to the log, not the browser
        print("error on", route, repr(e))
        return reply(500, {"message": "Something went wrong on the server"})


# ------------------------------------------------------------------ services, basket and checkout (billing.py)
import billing  # noqa: E402  (after everything above: billing uses it)
ROUTES.update(billing.ROUTES)
import manage  # noqa: E402  (managing controllers from the site, 1.29.0)
ROUTES.update(manage.ROUTES)
import recordings  # noqa: E402  (the cameras' recordings, 1.45.0)
ROUTES.update(recordings.ROUTES)
