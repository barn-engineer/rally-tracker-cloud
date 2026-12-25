"""RallyDash car registration: codes from the Rally Tracker web app, redeemed by a controller.

Two ways in:

1. Issuing a code: the account site's API (accounts, for a signed-in, approved account) or make-code.ps1
   invokes this function directly (lambda:InvokeFunction), never over the internet:
       {"action": "issue", "name": "Mini R56", "owner": "<account id>", "created_by": "someone@example.com"}
       {"action": "issue", "vehicle_id": "veh-...", ...}    a replacement controller for an existing car
       {"action": "revoke", "code": "ABCD-EFGH-JKMN"}  or  {"action": "revoke", "code_id": "...", "owner": "..."}
       {"action": "name", "vehicle_id": "veh-...", "name": "Mini R56"}   the car's name, for its controller to read
   Answer: {"ok": true, "code": "ABCD-EFGH-JKMN", "code_id": "...", "expires": "2026-12-24T17:00:00Z", ...}
   The code itself is shown once; code_id (not secret) is how it is listed and cancelled afterwards.

2. Registering: a controller POSTs to https://account.rally-tracker.co.uk/api/car/register (the account site's
   API, POST /api/car/register, no sign-in) or the older route POST /register:
       {"code": "ABCDEFGHJKMN", "csr": "-----BEGIN CERTIFICATE REQUEST-----...", "app": "...", "version": "2.3.0"}
   The controller made its own key; only the request comes here. Answer: the certificate signed by AWS IoT, and the
   car's settings (thing name, topic, hosts, log bucket).

A code is single use and lasts 7 days. Only its SHA-256 hash is stored.
"""
import datetime
import hashlib
import json
import os
import secrets
import time
import uuid

import boto3
from botocore.exceptions import ClientError

ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"     # no 0/O, 1/I/L
CODE_LEN = 12
VALID_S = 7 * 24 * 3600
REGION = os.environ.get("AWS_REGION", "eu-west-1")
CODES_TABLE = os.environ.get("CODES_TABLE", "RallyRegistrations")
VEHICLES_TABLE = os.environ.get("VEHICLES_TABLE", "RallyVehicles")
POLICY = os.environ.get("IOT_POLICY", "rallydash-vehicle")
TOPIC_PREFIX = os.environ.get("TOPIC_PREFIX", "RALLY/LOC/")
LOG_BUCKET = os.environ.get("LOG_BUCKET", "")
ROLE_ALIAS = os.environ.get("ROLE_ALIAS", "rallydash-logs")

iot = boto3.client("iot", region_name=REGION)
ddb = boto3.client("dynamodb", region_name=REGION)
s3 = boto3.client("s3", region_name=REGION)


def publish_name(thing, name):
    """cars/<thing>/car.json in the log bucket: the controller reads its own and takes the name (only its own: AWS
    fills the thing name in from the car's certificate). Best effort: the car just keeps the name it has."""
    if not LOG_BUCKET or not thing or not name:
        return False
    try:
        doc = {}
        try:
            doc = json.loads(s3.get_object(Bucket=LOG_BUCKET, Key="cars/%s/car.json" % thing)["Body"].read())
        except (ClientError, ValueError):
            pass
        if not isinstance(doc, dict):
            doc = {}
        doc.update({"name": name, "updated_ms": int(time.time() * 1000)})
        doc.setdefault("managed", True)             # registered with a code: its services come from the account
        doc.setdefault("services", {})
        doc.setdefault("grace_days", 7)
        s3.put_object(Bucket=LOG_BUCKET, Key="cars/%s/car.json" % thing, ContentType="application/json",
                      Body=json.dumps(doc).encode())
        return True
    except ClientError as e:
        print("car name not published:", thing, repr(e))
        return False
_hosts = {}


def _ca():
    with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "AmazonRootCA1.pem")) as f:
        return f.read()


def _host(kind):
    if kind not in _hosts:
        _hosts[kind] = iot.describe_endpoint(endpointType=kind)["endpointAddress"]
    return _hosts[kind]


def norm(code):
    return "".join(ch for ch in str(code or "").upper() if ch.isalnum())


def code_hash(code):
    return hashlib.sha256(norm(code).encode()).hexdigest()


def new_code():
    c = "".join(secrets.choice(ALPHABET) for _ in range(CODE_LEN))
    return "-".join(c[i:i + 4] for i in range(0, CODE_LEN, 4))


def iso(t):
    return datetime.datetime.fromtimestamp(t, datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


# ------------------------------------------------------------------ issuing (the web app)
def issue(ev):
    name = str(ev.get("name") or "").strip()[:64]
    vehicle_id = str(ev.get("vehicle_id") or "").strip()
    if vehicle_id:
        got = ddb.get_item(TableName=VEHICLES_TABLE, Key={"vehicle_id": {"S": vehicle_id}}).get("Item")
        if not got:
            return {"ok": False, "message": "No car " + vehicle_id}
        name = name or got.get("name", {}).get("S", "")
    if not name:
        return {"ok": False, "message": "The car needs a name"}
    now = int(time.time())
    owner = str(ev.get("owner") or "")[:64]
    for _ in range(5):
        code = new_code()
        code_id = str(uuid.uuid4())
        item = {"code_hash": {"S": code_hash(code)}, "code_id": {"S": code_id}, "vehicle_name": {"S": name},
                "team": {"S": str(ev.get("team") or "default")[:64]},
                "created": {"N": str(now)}, "expires_at": {"N": str(now + VALID_S)},
                "ttl": {"N": str(now + VALID_S + 30 * 24 * 3600)}}         # DynamoDB removes it a month after
        if vehicle_id:
            item["vehicle_id"] = {"S": vehicle_id}
        if owner:
            item["owner"] = {"S": owner}
        if ev.get("created_by"):
            item["created_by"] = {"S": str(ev["created_by"])[:128]}
        try:
            ddb.put_item(TableName=CODES_TABLE, Item=item, ConditionExpression="attribute_not_exists(code_hash)")
            return {"ok": True, "code": code, "code_id": code_id, "expires": iso(now + VALID_S), "vehicle_name": name,
                    "vehicle_id": vehicle_id or None}
        except ClientError as e:
            if e.response["Error"]["Code"] != "ConditionalCheckFailedException":
                raise
    return {"ok": False, "message": "Couldn't make a unique code"}


def revoke(ev):
    h = code_hash(ev.get("code")) if ev.get("code") else None
    if not h and ev.get("code_id"):
        # by its id (the account site): only the owner's own, unless the caller is the admin page (no owner given)
        q = ddb.query(TableName=CODES_TABLE, IndexName="code_id-index", KeyConditionExpression="code_id = :i",
                      ExpressionAttributeValues={":i": {"S": str(ev["code_id"])}}).get("Items", [])
        if not q or (ev.get("owner") and q[0].get("owner", {}).get("S") != ev["owner"]):
            return {"ok": False, "message": "No such code"}
        h = q[0]["code_hash"]["S"]
    if not h:
        return {"ok": False, "message": "No such code"}
    try:
        ddb.update_item(TableName=CODES_TABLE, Key={"code_hash": {"S": h}},
                        UpdateExpression="SET revoked = :t", ConditionExpression="attribute_exists(code_hash) AND attribute_not_exists(used_at)",
                        ExpressionAttributeValues={":t": {"N": str(int(time.time()))}})
        return {"ok": True, "message": "Revoked"}
    except ClientError as e:
        if e.response["Error"]["Code"] == "ConditionalCheckFailedException":
            return {"ok": False, "message": "No such code, or it has been used"}
        raise


def check(ev):
    """Whether a code can still be used, and for which car (the account site's set-up page): uses nothing up."""
    code = norm(ev.get("code"))
    if len(code) != CODE_LEN or any(ch not in ALPHABET for ch in code):
        return {"ok": False, "message": "That isn't a RallyDash registration code"}
    h = code_hash(code)
    it = ddb.get_item(TableName=CODES_TABLE, Key={"code_hash": {"S": h}}).get("Item")
    now = int(time.time())
    if not it or "revoked" in it or "used_at" in it or int(it["expires_at"]["N"]) <= now:
        return {"ok": False, "message": _why_not(h, now)[1]}
    return {"ok": True, "vehicle_name": it.get("vehicle_name", {}).get("S", ""), "vehicle_id": it.get("vehicle_id", {}).get("S"),
            "owner": it.get("owner", {}).get("S"), "expires": iso(int(it["expires_at"]["N"]))}


# ------------------------------------------------------------------ registering (a controller)
def _why_not(h, now):
    it = ddb.get_item(TableName=CODES_TABLE, Key={"code_hash": {"S": h}}).get("Item")
    if not it:
        return 404, "That registration code isn't right. Check it, or make a new one in the Rally Tracker web app."
    if "revoked" in it:
        return 410, "That registration code was cancelled. Make a new one in the Rally Tracker web app."
    if "used_at" in it:
        return 409, "That registration code has already been used. Make a new one in the Rally Tracker web app."
    if int(it["expires_at"]["N"]) <= now:
        return 410, "That registration code has expired (they last 7 days). Make a new one in the Rally Tracker web app."
    return 409, "That registration code can't be used just now"


def register(body):
    code, csr = norm(body.get("code")), str(body.get("csr") or "")
    if len(code) != CODE_LEN or any(ch not in ALPHABET for ch in code):
        return 400, {"ok": False, "message": "A registration code is 12 letters and digits, like ABCD-EFGH-JKMN"}
    if "BEGIN CERTIFICATE REQUEST" not in csr or len(csr) > 4096:
        return 400, {"ok": False, "message": "No certificate request: update RallyDash Controller"}
    h, now = code_hash(code), int(time.time())
    # claim the code: only one controller can, and only while it is valid
    try:
        claimed = ddb.update_item(
            TableName=CODES_TABLE, Key={"code_hash": {"S": h}},
            UpdateExpression="SET used_at = :now, used_version = :v",
            ConditionExpression="attribute_exists(code_hash) AND attribute_not_exists(used_at) "
                                "AND attribute_not_exists(revoked) AND expires_at > :now",
            ExpressionAttributeValues={":now": {"N": str(now)}, ":v": {"S": str(body.get("version") or "")[:32]}},
            ReturnValues="ALL_NEW")["Attributes"]
    except ClientError as e:
        if e.response["Error"]["Code"] != "ConditionalCheckFailedException":
            raise
        status, message = _why_not(h, now)
        return status, {"ok": False, "message": message}

    name = claimed["vehicle_name"]["S"]
    thing = claimed.get("vehicle_id", {}).get("S") or "veh-" + str(uuid.uuid4())
    replacing = "vehicle_id" in claimed
    if replacing:
        # a car added on the account site has no controller (IoT thing) until its first one registers
        try:
            iot.describe_thing(thingName=thing)
        except ClientError as e:
            if e.response["Error"]["Code"] != "ResourceNotFoundException":
                raise
            replacing = False
    cert_arn = cert_id = None
    made_thing = False
    try:
        if not replacing:
            iot.create_thing(thingName=thing)
            made_thing = True
        try:
            c = iot.create_certificate_from_csr(certificateSigningRequest=csr, setAsActive=True)
        except ClientError as e:
            if e.response["Error"]["Code"] in ("InvalidRequestException", "InvalidRequest"):
                raise ValueError("RallyDash couldn't accept this controller's certificate request")
            raise
        cert_arn, cert_id, cert_pem = c["certificateArn"], c["certificateId"], c["certificatePem"]
        iot.attach_policy(policyName=POLICY, target=cert_arn)
        if replacing:
            # a replacement controller: the old phone's certificate stops working
            for p in iot.list_thing_principals(thingName=thing).get("principals", []):
                iot.detach_thing_principal(thingName=thing, principal=p)
                if ":cert/" in p:
                    try:
                        iot.update_certificate(certificateId=p.rsplit("/", 1)[1], newStatus="INACTIVE")
                    except ClientError:
                        pass
        iot.attach_thing_principal(thingName=thing, principal=cert_arn)
        upd = "SET #n = :n, team = if_not_exists(team, :t), created = if_not_exists(created, :c), registered = :c, registered_with = :how"
        vals = {":n": {"S": name}, ":t": claimed.get("team", {"S": "default"}), ":c": {"S": iso(now)}, ":how": {"S": "code"}}
        if "owner" in claimed:
            upd += ", #o = :o"
            vals[":o"] = claimed["owner"]
        ddb.update_item(TableName=VEHICLES_TABLE, Key={"vehicle_id": {"S": thing}}, UpdateExpression=upd,
                        ExpressionAttributeNames={"#n": "name", "#o": "owner"} if "owner" in claimed else {"#n": "name"},
                        ExpressionAttributeValues=vals)
        ddb.update_item(TableName=CODES_TABLE, Key={"code_hash": {"S": h}}, UpdateExpression="SET used_by = :t",
                        ExpressionAttributeValues={":t": {"S": thing}})
    except Exception as e:   # undo, so the same code can be tried again
        if cert_arn:
            try:
                iot.detach_policy(policyName=POLICY, target=cert_arn)
                iot.update_certificate(certificateId=cert_id, newStatus="INACTIVE")
                iot.delete_certificate(certificateId=cert_id)
            except ClientError:
                pass
        if made_thing:
            try:
                for p in iot.list_thing_principals(thingName=thing).get("principals", []):
                    iot.detach_thing_principal(thingName=thing, principal=p)
                iot.delete_thing(thingName=thing)
            except ClientError:
                pass
        ddb.update_item(TableName=CODES_TABLE, Key={"code_hash": {"S": h}}, UpdateExpression="REMOVE used_at, used_version")
        if isinstance(e, ValueError):
            return 400, {"ok": False, "message": str(e)}
        print("register failed:", repr(e))
        return 500, {"ok": False, "message": "Registration failed on the server: try again in a minute"}

    publish_name(thing, name)
    print(json.dumps({"registered": thing, "name": name, "replacing": replacing, "version": body.get("version")}))
    out = {"ok": True, "message": "Registered", "vehicle_name": name, "vehicle_id": thing, "thing_name": thing,
           "owner": claimed.get("owner", {}).get("S"),
           "client_id": thing, "topic": TOPIC_PREFIX + thing, "aws_host": _host("iot:Data-ATS"),
           "certificate_pem": cert_pem, "ca_pem": _ca(), "role_alias": ROLE_ALIAS, "region": REGION}
    try:
        out["cred_host"] = _host("iot:CredentialProvider")
    except ClientError:
        pass
    if LOG_BUCKET:
        out["s3_bucket"] = LOG_BUCKET
    return 200, out


# ------------------------------------------------------------------ the entry point
def handler(event, context):
    if isinstance(event, dict) and "requestContext" in event and "http" in event.get("requestContext", {}):
        # the HTTP API: only POST /register is routed here
        try:
            body = json.loads(event.get("body") or "{}")
            if event.get("isBase64Encoded"):
                import base64
                body = json.loads(base64.b64decode(event["body"]))
        except (ValueError, TypeError):
            status, out = 400, {"ok": False, "message": "bad request"}
        else:
            status, out = register(body if isinstance(body, dict) else {})
        return {"statusCode": status, "headers": {"Content-Type": "application/json", "Cache-Control": "no-store"},
                "body": json.dumps(out)}
    # invoked directly by the web app's server
    action = (event or {}).get("action")
    if action == "issue":
        return issue(event)
    if action == "name":
        n = str(event.get("name") or "").strip()[:64]
        ok = publish_name(str(event.get("vehicle_id") or ""), n)
        return {"ok": ok, "message": "Published" if ok else "Not published"}
    if action == "revoke":
        return revoke(event)
    if action == "check":
        return check(event)
    return {"ok": False, "message": "action must be issue, revoke, check or name"}
