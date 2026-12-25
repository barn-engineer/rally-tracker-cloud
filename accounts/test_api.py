"""Tests the accounts API and its link to the registration function, against a simulated AWS (moto):
    pip install "moto[iot,dynamodb,cognitoidp,sns,s3]" boto3
    python accounts/test_api.py
Needs openssl on the PATH (for a certificate request like the controller's)."""
import json, os, sys, shutil, subprocess, tempfile, time

here = os.path.dirname(os.path.abspath(__file__))
work = tempfile.mkdtemp()
shutil.copy(os.path.join(here, "api.py"), work)
shutil.copy(os.path.join(here, "billing.py"), work)
shutil.copy(os.path.join(here, "..", "registration", "lambda_function.py"), work)
open(os.path.join(work, "AmazonRootCA1.pem"), "w").write("-----BEGIN CERTIFICATE-----\nTEST\n-----END CERTIFICATE-----\n")
subprocess.run(["openssl", "req", "-new", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes",
                "-keyout", os.path.join(work, "key.pem"), "-out", os.path.join(work, "csr.pem"), "-subj", "/CN=RallyDash controller"],
               check=True, capture_output=True)
CSR = open(os.path.join(work, "csr.pem")).read()
os.environ.update(AWS_DEFAULT_REGION="eu-west-1", AWS_REGION="eu-west-1", AWS_ACCESS_KEY_ID="x", AWS_SECRET_ACCESS_KEY="x", LOG_BUCKET="rallydash-logs-123", APK_BUCKET="rallydash-apks-123")

from moto import mock_aws

fails = 0


def check(c, what):
    global fails
    print(("ok   " if c else "FAIL ") + what)
    fails += 0 if c else 1


def gsi(name, key):
    return {"IndexName": name, "KeySchema": [{"AttributeName": key, "KeyType": "HASH"}], "Projection": {"ProjectionType": "ALL"}}


with mock_aws():
    import boto3
    ddb = boto3.client("dynamodb", region_name="eu-west-1")
    iot = boto3.client("iot", region_name="eu-west-1")
    idp = boto3.client("cognito-idp", region_name="eu-west-1")
    ddb.create_table(TableName="RallyAccounts", BillingMode="PAY_PER_REQUEST",
                     AttributeDefinitions=[{"AttributeName": "sub", "AttributeType": "S"}],
                     KeySchema=[{"AttributeName": "sub", "KeyType": "HASH"}])
    ddb.create_table(TableName="RallyVehicles", BillingMode="PAY_PER_REQUEST",
                     AttributeDefinitions=[{"AttributeName": "vehicle_id", "AttributeType": "S"}, {"AttributeName": "owner", "AttributeType": "S"}],
                     KeySchema=[{"AttributeName": "vehicle_id", "KeyType": "HASH"}], GlobalSecondaryIndexes=[gsi("owner-index", "owner")])
    ddb.create_table(TableName="RallyRegistrations", BillingMode="PAY_PER_REQUEST",
                     AttributeDefinitions=[{"AttributeName": "code_hash", "AttributeType": "S"}, {"AttributeName": "owner", "AttributeType": "S"},
                                           {"AttributeName": "code_id", "AttributeType": "S"}],
                     KeySchema=[{"AttributeName": "code_hash", "KeyType": "HASH"}],
                     GlobalSecondaryIndexes=[gsi("owner-index", "owner"), gsi("code_id-index", "code_id")])
    ddb.create_table(TableName="RallyShares", BillingMode="PAY_PER_REQUEST",
                     AttributeDefinitions=[{"AttributeName": "viewer", "AttributeType": "S"}, {"AttributeName": "vehicle_id", "AttributeType": "S"}],
                     KeySchema=[{"AttributeName": "viewer", "KeyType": "HASH"}, {"AttributeName": "vehicle_id", "KeyType": "RANGE"}],
                     GlobalSecondaryIndexes=[gsi("vehicle_id-index", "vehicle_id")])
    ddb.create_table(TableName="RallySubscriptions", BillingMode="PAY_PER_REQUEST",
                     AttributeDefinitions=[{"AttributeName": "vehicle_id", "AttributeType": "S"}, {"AttributeName": "service", "AttributeType": "S"},
                                           {"AttributeName": "owner", "AttributeType": "S"}],
                     KeySchema=[{"AttributeName": "vehicle_id", "KeyType": "HASH"}, {"AttributeName": "service", "KeyType": "RANGE"}],
                     GlobalSecondaryIndexes=[gsi("owner-index", "owner")])
    ddb.create_table(TableName="RallyPayments", BillingMode="PAY_PER_REQUEST",
                     AttributeDefinitions=[{"AttributeName": "owner", "AttributeType": "S"}, {"AttributeName": "payment_id", "AttributeType": "S"}],
                     KeySchema=[{"AttributeName": "owner", "KeyType": "HASH"}, {"AttributeName": "payment_id", "KeyType": "RANGE"}])
    ddb.create_table(TableName="RallySettings", BillingMode="PAY_PER_REQUEST",
                     AttributeDefinitions=[{"AttributeName": "key", "AttributeType": "S"}], KeySchema=[{"AttributeName": "key", "KeyType": "HASH"}])
    ddb.create_table(TableName="RallyManage", BillingMode="PAY_PER_REQUEST",
                     AttributeDefinitions=[{"AttributeName": "id", "AttributeType": "S"}, {"AttributeName": "part", "AttributeType": "N"}],
                     KeySchema=[{"AttributeName": "id", "KeyType": "HASH"}, {"AttributeName": "part", "KeyType": "RANGE"}])
    ddb.create_table(TableName="RallyPresence", BillingMode="PAY_PER_REQUEST",
                     AttributeDefinitions=[{"AttributeName": "client", "AttributeType": "S"}], KeySchema=[{"AttributeName": "client", "KeyType": "HASH"}])
    s3 = boto3.client("s3", region_name="eu-west-1")
    s3.create_bucket(Bucket="rallydash-logs-123", CreateBucketConfiguration={"LocationConstraint": "eu-west-1"})
    s3.create_bucket(Bucket="rallydash-apks-123", CreateBucketConfiguration={"LocationConstraint": "eu-west-1"})
    iot.create_policy(policyName="rallydash-vehicle", policyDocument='{"Version":"2012-10-17","Statement":[]}')
    ddb.put_item(TableName="RallyVehicles", Item={"vehicle_id": {"S": "veh-old-micra"}, "name": {"S": "Micra K11"}})
    pool = idp.create_user_pool(PoolName="t", UsernameAttributes=["email"])["UserPool"]["Id"]
    os.environ["USER_POOL_ID"] = pool

    sys.path.insert(0, work)
    import lambda_function as REG
    import api as A
    A.invoke_registration = lambda payload: REG.handler(payload, None)   # in AWS: lambda:InvokeFunction

    def user(email, admin=False, mfa=False):
        u = idp.admin_create_user(UserPoolId=pool, Username=email, UserAttributes=[{"Name": "email", "Value": email},
                                                                                   {"Name": "email_verified", "Value": "true"}])["User"]
        sub = [a["Value"] for a in u["Attributes"] if a["Name"] == "sub"][0]
        if mfa:
            A._mfa_cache[u["Username"]] = (True, time.time() + 999)
        return {"sub": sub, "email": email, "cognito:username": u["Username"], "cognito:groups": "[admins]" if admin else ""}

    def call(claims, route, body=None):
        ev = {"routeKey": route, "requestContext": {"authorizer": {"jwt": {"claims": claims}}}}
        if body is not None:
            ev["body"] = json.dumps(body)
        r = A.handler(ev, None)
        return r["statusCode"], json.loads(r["body"])

    alice, bob = user("alice@example.com"), user("bob@example.com")
    boss = user("admin@example.com", admin=True, mfa=True)
    boss_no_mfa = user("admin2@example.com", admin=True)

    # sign-up: the post-confirmation trigger records the account, approved straight away (1.21.0)
    A.handler({"triggerSource": "PostConfirmation_ConfirmSignUp", "request": {"userAttributes": {"sub": alice["sub"], "email": alice["email"]}}}, None)
    def code_for(who, name, pay=True):
        """The site's flow: add the car, give it a service (as a checkout would), then its registration code."""
        st, j = call(who, "POST /api/cars/new", {"name": name})
        if st != 200:
            return st, j
        vid = j["car"]["vehicle_id"]
        if pay:
            ddb.put_item(TableName="RallySubscriptions", Item={"vehicle_id": {"S": vid}, "service": {"S": "dashboard"}, "owner": {"S": who["sub"]},
                         "paid_until": {"N": str(int(time.time()) + 86400 * 30)}, "auto_renew": {"BOOL": True}})
        r = call(who, "POST /api/cars/code", {"vehicle_id": vid})
        if pay:      # only needed to get the code: gone again, so the billing checks further on start clean
            ddb.delete_item(TableName="RallySubscriptions", Key={"vehicle_id": {"S": vid}, "service": {"S": "dashboard"}})
        return r

    st, j = call(alice, "GET /api/me")
    check(st == 200 and j["status"] == "approved" and not j["admin"], "a new account is approved straight away: %s" % j)
    st, j = call(alice, "GET /api/cars")
    check(st == 200 and j["cars"] == [], "and can see its (no) cars")
    # an account left waiting from before 1.21.0 is approved when it next signs in
    old = user("old@example.com")
    ddb.put_item(TableName="RallyAccounts", Item={"sub": {"S": old["sub"]}, "email": {"S": old["email"]}, "status": {"S": "pending"}})
    st, j = call(old, "GET /api/cars")
    check(st == 200, "a waiting account from before isn't stopped")
    st, j = call(old, "GET /api/me")
    check(st == 200 and j["status"] == "approved", "and is approved when it next signs in: %s" % j)
    a2 = A.account(old["sub"])
    check(a2["approved_by"]["S"] == "automatic (signed in)", "recorded as automatic")
    st, j = call({}, "GET /api/me")
    check(st == 401, "no sign-in: 401")

    # the admin needs two-factor on
    st, j = call(boss_no_mfa, "GET /api/admin/accounts")
    check(st == 403 and "two-factor" in j["message"], "admin without two-factor refused")
    st, j = call(alice, "GET /api/admin/accounts")
    check(st == 403 and j["message"] == "Not an admin", "not an admin refused")
    # the setup script records the admin as approved
    ddb.put_item(TableName="RallyAccounts", Item={"sub": {"S": boss["sub"]}, "email": {"S": boss["email"]}, "status": {"S": "approved"}})
    st, j = call(boss, "GET /api/admin/accounts")
    check(st == 200 and any(a["email"] == "alice@example.com" and a["status"] == "approved" for a in j["accounts"]), "admin sees alice, approved")
    st, j = call(boss, "POST /api/admin/accounts/approve", {"sub": boss["sub"]})
    check(st == 400, "admin can't change their own account")

    # alice: a code, used by a controller (a car's first code needs a service)
    st, j = call(alice, "POST /api/cars/code", {"name": "Mini R56"})
    check(st == 400 and "Add the car first" in j["message"], "no codes from just a name any more")
    st, j = code_for(alice, "Unpaid", pay=False)
    check(st == 402 and "service" in j["message"], "a car with no service: no registration code yet")
    unpaid = [c for c in call(alice, "GET /api/cars")[1]["cars"] if c["name"] == "Unpaid"][0]["vehicle_id"]
    ddb.delete_item(TableName="RallyVehicles", Key={"vehicle_id": {"S": unpaid}})
    st, j = code_for(alice, "Mini R56")
    check(st == 200 and len(j["code"]) == 14 and j["code_id"], "with a service: makes a code")
    code = j["code"]
    st, j = call(alice, "GET /api/codes")
    check(st == 200 and len(j["codes"]) == 1 and "code" not in j["codes"][0], "the code is listed, without the code itself")
    r = REG.handler({"requestContext": {"http": {}}, "body": json.dumps({"code": code, "csr": CSR})}, None)
    reg = json.loads(r["body"])
    check(r["statusCode"] == 200 and reg["owner"] == alice["sub"], "a controller registers with it, owned by alice")
    st, j = call(alice, "GET /api/cars")
    check(st == 200 and [c["name"] for c in j["cars"]] == ["Mini R56"], "alice sees her car: %s" % j)
    st, j = call(alice, "GET /api/codes")
    check(j["codes"] == [], "the used code is gone from the list")
    car = reg["thing_name"]

    # bob (approved too) can't see or touch alice's car
    call(bob, "GET /api/me")
    call(boss, "POST /api/admin/accounts/approve", {"sub": bob["sub"]})
    st, j = call(bob, "GET /api/cars")
    check(st == 200 and j["cars"] == [], "bob sees no cars")
    st, j = call(bob, "POST /api/cars/code", {"vehicle_id": car})
    check(st == 404, "bob can't make a replacement code for alice's car")
    st, j = call(bob, "POST /api/cars/rename", {"vehicle_id": car, "name": "Mine now"})
    check(st == 404, "bob can't rename alice's car")
    st, j = code_for(alice, "Spare")
    spare_car = [c for c in call(alice, "GET /api/cars")[1]["cars"] if c["name"] == "Spare"][0]["vehicle_id"]
    st, j = call(bob, "POST /api/codes/cancel", {"code_id": j["code_id"]})
    check(st == 404, "bob can't cancel alice's code")

    # alice: rename, replacement phone, cancel
    st, j = call(alice, "POST /api/cars/rename", {"vehicle_id": car, "name": "Mini R56 (gravel)"})
    check(st == 200, "alice renames her car")
    st, j = call(alice, "POST /api/cars/code", {"vehicle_id": car})
    check(st == 200 and j["vehicle_name"] == "Mini R56 (gravel)", "a replacement code for her car")
    st, j = call(alice, "GET /api/codes")
    spare = [c for c in j["codes"] if c["vehicle_name"] == "Spare"][0]
    st, j = call(alice, "POST /api/codes/cancel", {"code_id": spare["code_id"]})
    check(st == 200, "alice cancels a code")
    st, j = call(alice, "GET /api/codes")
    check([c["vehicle_name"] for c in j["codes"]] == ["Mini R56 (gravel)"], "only the replacement code left")
    ddb.delete_item(TableName="RallyVehicles", Key={"vehicle_id": {"S": spare_car}})       # (the spare car isn't needed again)

    # admin: cars, no moving them, switch a car off and on
    st, j = call(boss, "GET /api/admin/cars")
    check(st == 200 and {c["name"] for c in j["cars"]} == {"Micra K11", "Mini R56 (gravel)"}, "admin sees all cars")
    check([c for c in j["cars"] if c["name"] == "Micra K11"][0]["owner"] is None, "the Micra (from new-vehicle.ps1) has no owner")
    st, j = call(boss, "POST /api/admin/cars/assign", {"vehicle_id": "veh-old-micra", "owner": alice["sub"]})
    check(st == 404, "the admin can't move cars between accounts (it would hand over their tracking)")
    st, j = call(alice, "GET /api/cars")
    check(len(j["cars"]) == 1, "alice still has only her own car")
    st, j = call(boss, "POST /api/admin/cars/disable", {"vehicle_id": car})
    certs = [p.rsplit("/", 1)[1] for p in iot.list_thing_principals(thingName=car)["principals"]]
    check(st == 200 and iot.describe_certificate(certificateId=certs[0])["certificateDescription"]["status"] == "INACTIVE",
          "admin switches a car off: " + j.get("message", ""))
    st, j = call(alice, "GET /api/cars")
    check([c["status"] for c in j["cars"] if c["vehicle_id"] == car] == ["disabled"], "alice sees it switched off")
    st, j = call(boss, "POST /api/admin/cars/enable", {"vehicle_id": car})
    check(iot.describe_certificate(certificateId=certs[0])["certificateDescription"]["status"] == "ACTIVE", "and back on")
    st, j = call(boss, "GET /api/admin/codes")
    check(st == 200 and len(j["codes"]) == 1, "admin sees pending codes")
    st, j = call(boss, "POST /api/admin/codes/cancel", {"code_id": j["codes"][0]["code_id"]})
    check(st == 200, "admin cancels any code")

    # the customers list and one customer: what they have, never what their cars did
    s3.put_object(Bucket="rallydash-logs-123", Key="rallydash/%s/20261218/run1.csv.gz" % car, Body=b"x" * 1000)
    s3.put_object(Bucket="rallydash-logs-123", Key="backups/%s/latest.json" % car, Body=b"y" * 200)
    s3.put_object(Bucket="rallydash-logs-123", Key="rallydash/veh-someone-else/a.csv", Body=b"z" * 5000)
    st, j = call(alice, "GET /api/admin/customers")
    check(st == 403, "customers list: admins only")
    st, j = call(boss, "GET /api/admin/customers")
    al = [c for c in j["customers"] if c["email"] == "alice@example.com"][0]
    check(st == 200 and al["cars"] >= 1 and al["billing"] == "none" and al["status"] == "approved", "customers list: %s" % al)
    check(all(set(c) <= {"sub", "email", "status", "created", "approved", "cars", "cars_off", "codes", "billing", "you"} for c in j["customers"]),
          "the list holds no tracking")
    st, j = call(boss, "POST /api/admin/customer", {"sub": alice["sub"]})
    mine = [c for c in j["cars"] if c["vehicle_id"] == car][0]
    check(st == 200 and mine["usage"]["logs"]["bytes"] == 1000 and mine["usage"]["backups"]["bytes"] == 200
          and mine["usage"]["bytes"] == 1200 + mine["usage"]["name"]["bytes"],
          "a customer's storage, by car: %s" % mine["usage"])
    check(j["sign_in"]["state"] and "latest" not in json.dumps(mine) and "payload" not in json.dumps(j), "sign-in state, no positions")
    # resets
    st, j = call(boss, "POST /api/admin/customer/reset-mfa", {"sub": boss["sub"]})
    check(st == 400, "not on your own account")
    st, j = call(boss, "POST /api/admin/customer/reset-password", {"sub": bob["sub"]})
    check(st == 200 and "invitation" in j["message"], "never set a password: the invitation goes again: " + j.get("message", ""))
    idp.admin_set_user_password(UserPoolId=pool, Username=alice["cognito:username"], Password="GravelStage2026!", Permanent=True)
    # moto doesn't record email codes as on, so alice is said to have them; the reset must switch them off first
    real_methods, turned_off = A.mfa_methods, []
    A.mfa_methods = lambda u, fresh=False: ["EMAIL_OTP"]
    real_pref = A.idp.admin_set_user_mfa_preference
    A.idp.admin_set_user_mfa_preference = lambda **kw: (turned_off.append(kw), real_pref(**kw))[1]
    st, j = call(boss, "POST /api/admin/customer/reset-password", {"sub": alice["sub"]})
    A.mfa_methods, A.idp.admin_set_user_mfa_preference = real_methods, real_pref
    check(turned_off and turned_off[0]["EmailMfaSettings"]["Enabled"] is False, "email codes off before the reset")
    u = idp.admin_get_user(UserPoolId=pool, Username=alice["cognito:username"])
    check(st == 200 and "EMAIL_OTP" not in (u.get("UserMFASettingList") or []) and "email codes were switched off" in j["message"],
          "password reset turns email codes off first: " + j.get("message", ""))
    check(u["UserStatus"] == "RESET_REQUIRED", "and the password must be reset: " + u["UserStatus"])
    st, j = call(boss, "POST /api/admin/customer/reset-mfa", {"sub": alice["sub"]})
    check(st == 200, "two-factor reset")
    st, j = call(boss, "POST /api/admin/customer/sign-out", {"sub": alice["sub"]})
    check(st == 200, "signed out everywhere")
    st, j = call(boss, "POST /api/admin/cars/replace", {"vehicle_id": car})
    check(st == 200 and len(j["code"]) == 14, "a replacement controller code for a customer's car")
    st, j = call(alice, "GET /api/codes")
    check(any(c["vehicle_id"] == car for c in j["codes"]), "and the customer sees it among their codes")

    # ---------------------------------------------------------------- services, basket, checkout (simulated)
    import billing as B
    def carfile(v):
        try: return json.loads(s3.get_object(Bucket="rallydash-logs-123", Key="cars/%s/car.json" % v)["Body"].read())
        except Exception: return None
    st, j = call(alice, "POST /api/cars/new", {"name": "Fiesta R2"})
    fiesta = j["car"]["vehicle_id"]
    f = carfile(fiesta)
    check(st == 200 and fiesta.startswith("veh-") and f["managed"] and f["services"] == {} and f["name"] == "Fiesta R2",
          "a car added on the site exists before its controller, with no services yet: %s" % f)
    st, j = call(alice, "GET /api/shop")
    cat = {c["id"]: c for c in j["catalogue"]}
    check(st == 200 and set(cat) == {"dashboard", "trip", "camera", "tracking", "logging", "pacenotes", "control"} and cat["tracking"]["price"] == "£5.00",
          "the catalogue: seven services (six per car, Rally control per account), monthly prices")
    check(cat["pacenotes"]["price"] == "£4.00" and cat["pacenotes"].get("needs") == "trip", "Pacenotes: £4 a month, goes with the Trip meter")
    check([d["app"] for d in j["downloads"]] == (["controller"] if B.any_paid(j["cars"]) else []),
          "before paying for anything: nothing to download (%s)" % [d["app"] for d in j["downloads"]])
    good = {"number": "4242 4242 4242 4242", "expiry": "12/%02d" % ((time.gmtime().tm_year + 2) % 100), "cvc": "123"}
    st, j = call(alice, "POST /api/checkout", {"items": [{"vehicle_id": fiesta, "service": "dashboard"}], "card": dict(good, number="4242 4242 4242 4241")})
    check(st == 400 and "isn't valid" in j["message"], "a mistyped card number is refused")
    st, j = call(alice, "POST /api/checkout", {"items": [{"vehicle_id": fiesta, "service": "dashboard"}], "card": dict(good, number="4000000000000002")})
    check(st == 402 and "declined" in j["message"], "a declined card: nothing bought")
    st, j = call(alice, "POST /api/checkout", {"items": [{"vehicle_id": "veh-mini", "service": "tracking"}], "card": good})
    check(st == 404, "can't buy for a car that isn't yours")
    st, j = call(alice, "POST /api/checkout", {"items": [{"vehicle_id": fiesta, "service": "logging"}], "card": good})
    check(st == 400 and "goes with Tracking" in j["message"], "Data logging on its own: refused (it goes with Tracking): " + j.get("message", ""))
    st, j = call(alice, "POST /api/checkout", {"items": [{"vehicle_id": fiesta, "service": "camera"}, {"vehicle_id": fiesta, "service": "dashboard"}], "card": good})
    check(st == 400 and "Camera goes with Tracking" in j["message"], "and the Camera, even with something else")
    check(not B.payments_of(alice["sub"]) or all(p["status"] != "paid" for p in B.payments_of(alice["sub"])), "nothing was charged for those")
    basket = [{"vehicle_id": fiesta, "service": x} for x in ("dashboard", "tracking", "logging")]
    st, j = call(alice, "POST /api/checkout", {"items": basket, "card": good})
    check(st == 200 and j["total"] == "£11.00" and len(j["lines"]) == 3, "checkout: three services for £11.00 a month: %s" % j.get("message"))
    f = carfile(fiesta)
    check(set(f["services"]) == {"dashboard", "tracking", "logging"} and f["services"]["tracking"]["until_ms"] > time.time() * 1000 + 27 * 86400e3,
          "the car's file now lists them, paid up for about a month")
    st, j = call(alice, "POST /api/checkout", {"items": [{"vehicle_id": fiesta, "service": "dashboard"}], "card": good})
    check(st == 400 and "already has" in j["message"], "can't buy the same thing twice")
    st, j = call(alice, "GET /api/shop")
    car = [c for c in j["cars"] if c["vehicle_id"] == fiesta][0]
    check(car["services"]["dashboard"]["state"] == "active" and j["card"]["last4"] == "4242" and "number" not in json.dumps(j["card"]),
          "the shop shows them active, and keeps only the card's last four")
    check([d["app"] for d in j["downloads"]] == ["controller"] and j["monthly_pence"] == 1100,
          "paid for: the controller is a download (the dash app comes from the controller)")
    st, j = call(alice, "GET /api/payments")
    check(st == 200 and [p["status"] for p in j["payments"]] == ["paid", "failed"], "payment history: the paid one and the declined one")
    # downloads: nothing uploaded yet; then the admin uploads the dash app
    st, j = call(alice, "POST /api/download", {"app": "controller"})
    check(st == 404 and "isn't available" in j["message"], "no APK uploaded yet")
    st, j = call(alice, "POST /api/download", {"app": "camera"})
    check(st == 403 and "controller" in j["message"], "the other apps come from the car's controller, not the website")
    st, j = call(boss, "POST /api/admin/apks/upload", {"app": "dash", "version": "2.5.0"})
    check(st == 200 and "X-Amz-Signature" in j["url"], "the admin gets an upload address")
    s3.put_object(Bucket="rallydash-apks-123", Key=j["key"], Body=b"PK\x03\x04 apk")
    st, j = call(boss, "POST /api/admin/apks/done", {"app": "dash", "version": "2.5.0"})
    check(st == 200, "upload recorded: " + j.get("message", ""))
    st, j = call(alice, "POST /api/download", {"app": "dash"})
    check(st == 403 and "Apps page" in j["message"], "even when paid for, the dash app isn't a website download")
    idx = json.loads(s3.get_object(Bucket="rallydash-apks-123", Key="apks/index.json")["Body"].read())
    check(idx["apps"]["dash"]["version"] == "2.5.0" and idx["apps"]["dash"]["key"].endswith(".apk") and idx["apps"]["dash"]["size"] > 0,
          "the cars' index of apps lists the upload")
    check(carfile(fiesta).get("apk_bucket") == "rallydash-apks-123", "the car's file says where its apps are")
    # the old account install link: replaced by each car's set-up link
    st, j = call(alice, "POST /api/install-link", {"make": True})
    check(st == 410 and "Set up the controller" in j["message"], "the account install link is gone: " + j.get("message", ""))
    def install(t):
        return A.handler({"routeKey": "GET /api/install/{token}", "pathParameters": {"token": t}}, None)
    check(install("A" * 43)["statusCode"] == 410, "an old install link says it has been replaced")
    # a car's set-up page: opened on the controller phone, from the QR code or emailed link
    def setup(code, app=False):
        return A.handler({"routeKey": "GET /api/setup/{code}" + ("/app" if app else ""), "pathParameters": {"code": code}}, None)
    st, j = call(alice, "POST /api/cars/code", {"vehicle_id": fiesta})
    code = j["code"]
    r = setup(code)
    check(r["statusCode"] == 200 and "Fiesta R2" in r["body"] and "hasn't been put up" in r["body"]
          and ("intent://register?code=%s#Intent;scheme=rallydash;package=uk.co.rallytracker.dash;S.browser_fallback_url=" % code) in r["body"]
          and "isn't installed" not in r["body"],
          "the set-up page: which car, register button; no controller app yet")
    check(setup(code, True)["statusCode"] == 404, "no app to download yet")
    r = A.handler({"routeKey": "GET /api/setup/{code}", "pathParameters": {"code": code}, "queryStringParameters": {"noapp": "1"}}, None)
    check("isn't installed on this phone yet" in r["body"], "back from the register button without the app: says to install it first")
    st, j = call(boss, "POST /api/admin/apks/upload", {"app": "controller", "version": "2.7.5"})
    s3.put_object(Bucket="rallydash-apks-123", Key=j["key"], Body=b"PK\x03\x04 controller")
    call(boss, "POST /api/admin/apks/done", {"app": "controller", "version": "2.7.5"})
    r = setup(code)
    check(r["statusCode"] == 200 and "Download RallyDash Controller 2.7.5" in r["body"] and r["headers"]["Referrer-Policy"] == "no-referrer",
          "now it offers the controller app")
    check(('id=dl data-code="%s"' % code) in r["body"] and 'src="/setup.js"' in r["body"] and "<script>" not in r["body"],
          "its Download button copies the code (a script from the site: no inline script)")
    r = setup(code.replace("-", "").lower(), True)
    check(r["statusCode"] == 302 and "RallyDash-Controller-2.7.5.apk" in r["headers"]["Location"], "which downloads (any case, dashes or not)")
    st, j = call(alice, "POST /api/download", {"app": "controller"})
    check(st == 200 and "RallyDash-Controller-2.7.5.apk" in j["url"], "and it's on the Services page too")
    check(setup("ABCD-EFGH-JKMN")["statusCode"] == 404 and setup("<script>")["statusCode"] == 404
          and "<script>" not in setup("<script>")["body"], "made-up codes don't work")
    st, j = call(alice, "GET /api/codes")
    cid = [c for c in j["codes"] if c["vehicle_id"] == fiesta][-1]["code_id"]
    call(alice, "POST /api/codes/cancel", {"code_id": cid})
    r = setup(code)
    check(r["statusCode"] == 404 and "cancelled" in r["body"].lower(), "a cancelled code's page says so: %s" % r["body"][-200:])
    check(setup(code, True)["statusCode"] == 404, "and won't download any more")
    # publish-apks.ps1: the operator's script, invoking the function directly
    r = A.handler({"rallydash": "apk_key", "app": "trip", "version": "2.7.3"}, None)
    check(r["ok"] and r["bucket"] == "rallydash-apks-123" and r["key"].endswith("/2.7.3/RallyDash-Tripmeter-2.7.3.apk".replace("Tripmeter", A.billing.APPS["trip"].replace(" ", ""))),
          "the script is told where the file goes: %s" % r)
    r2 = A.handler({"rallydash": "apk_done", "app": "trip", "version": "2.7.3", "by": "mike"}, None)
    check(not r2["ok"] and "upload it first" in r2["error"], "not made current before the file is there")
    s3.put_object(Bucket="rallydash-apks-123", Key=r["key"], Body=b"PK trip 2.7.3")
    r2 = A.handler({"rallydash": "apk_done", "app": "trip", "version": "2.7.3", "by": "mike"}, None)
    idx = json.loads(s3.get_object(Bucket="rallydash-apks-123", Key="apks/index.json")["Body"].read())
    check(r2["ok"] and idx["apps"]["trip"]["version"] == "2.7.3", "made current, and in the cars' list: %s" % r2)
    check(not A.handler({"rallydash": "apk_key", "app": "nope", "version": "1"}, None)["ok"]
          and not A.handler({"rallydash": "apk_key", "app": "dash", "version": "../x"}, None)["ok"], "a bad app or version refused")
    st, j = call(boss, "GET /api/admin/apks")
    check([a for a in j["apps"] if a["app"] == "trip"][0]["by"] == "publish-apks (mike)", "the Admin page shows who put it up")

    # the controller's address, as it reports it
    check(all(c["controller"] is None for c in call(alice, "GET /api/cars")[1]["cars"]), "no controller address until it reports")
    # cancel / resume
    st, j = call(alice, "POST /api/subscriptions/cancel", {"vehicle_id": fiesta, "service": "logging"})
    check(st == 200 and carfile(fiesta)["services"]["logging"]["renews"] is False, "cancelled: still paid up, won't renew")
    st, j = call(alice, "POST /api/subscriptions/resume", {"vehicle_id": fiesta, "service": "logging"})
    check(st == 200 and carfile(fiesta)["services"]["logging"]["renews"] is True, "resumed")
    # Tracking cancelled: Data logging (which goes with it) stops with it, and can't be kept on its own
    st, j = call(alice, "POST /api/subscriptions/cancel", {"vehicle_id": fiesta, "service": "tracking"})
    f = carfile(fiesta)["services"]
    check(st == 200 and j["also"] == ["Data logging"] and f["tracking"]["renews"] is False and f["logging"]["renews"] is False
          and f["dashboard"]["renews"] is True, "cancelling Tracking cancels Data logging too (not the dashboard): " + j["message"])
    st, j = call(alice, "POST /api/subscriptions/resume", {"vehicle_id": fiesta, "service": "logging"})
    check(st == 400 and "keep Tracking first" in j["message"], "Data logging can't be kept while Tracking is ending")
    st, j = call(alice, "POST /api/subscriptions/resume", {"vehicle_id": fiesta, "service": "tracking"})
    st, j = call(alice, "POST /api/subscriptions/resume", {"vehicle_id": fiesta, "service": "logging"})
    f = carfile(fiesta)["services"]
    check(st == 200 and f["tracking"]["renews"] and f["logging"]["renews"], "keep Tracking, then Data logging: both renew again")
    # Camera bought before 1.24.0 on a car without Tracking: the renewal stops it rather than renewing it
    month0 = int(time.time()) + 7200        # due now; nobody else's is
    A.ddb.put_item(TableName="RallySubscriptions", Item={"vehicle_id": {"S": "veh-old"}, "service": {"S": "camera"}, "owner": {"S": "old-owner"},
                   "paid_until": {"N": str(month0 - 7200)}, "auto_renew": {"BOOL": True}, "pence": {"N": "300"}})
    B.renew(now=month0 - 7200 - 3600)
    it = A.ddb.get_item(TableName="RallySubscriptions", Key={"vehicle_id": {"S": "veh-old"}, "service": {"S": "camera"}})["Item"]
    check(it["auto_renew"]["BOOL"] is False and int(it["paid_until"]["N"]) == month0 - 7200, "an old Camera without Tracking isn't renewed: it stops")
    A.ddb.delete_item(TableName="RallySubscriptions", Key={"vehicle_id": {"S": "veh-old"}, "service": {"S": "camera"}})
    # renewals: a month on, the card declines (admin switch), the services run into their grace days, then pay again
    month = B.add_month(int(time.time()))
    call(boss, "POST /api/admin/billing/fail", {"sub": alice["sub"], "on": True})
    r = B.renew(now=month - 3600)
    st, j = call(alice, "GET /api/payments")
    check(r["failed"] == 1 and j["payments"][0]["status"] == "failed" and j["payments"][0]["kind"] == "renewal", "a declined renewal: recorded")
    it = ddb.get_item(TableName="RallySubscriptions", Key={"vehicle_id": {"S": fiesta}, "service": {"S": "tracking"}})["Item"]
    check(B.sub_state(it, month + 3 * 86400) == "grace" and B.sub_state(it, month + 8 * 86400) == "off", "unpaid: 7 days' grace, then off")
    call(boss, "POST /api/admin/billing/fail", {"sub": alice["sub"], "on": False})
    was = int(it["paid_until"]["N"])
    r = B.renew(now=month + 2 * 86400)
    it = ddb.get_item(TableName="RallySubscriptions", Key={"vehicle_id": {"S": fiesta}, "service": {"S": "tracking"}})["Item"]
    check(r["paid"] == 1 and int(it["paid_until"]["N"]) == B.add_month(was), "paid in the grace days: the month carries on from where it was")
    check(B.add_month(1706659200) == 1709164800, "31 January + a month = 29 February (leap year)")
    # admin: prices, customer billing
    st, j = call(boss, "POST /api/admin/prices", {"prices": {"tracking": 650}})
    check(st == 200 and [c for c in j["catalogue"] if c["id"] == "tracking"][0]["price"] == "£6.50", "the admin changes a price")
    st, j = call(alice, "POST /api/admin/prices", {"prices": {"tracking": 1}})
    check(st == 403, "customers can't")
    st, j = call(boss, "GET /api/admin/customers")
    al = [c for c in j["customers"] if c["email"] == "alice@example.com"][0]
    check(al["billing"] == "3 active", "the customers list shows billing: " + al["billing"])
    st, j = call(boss, "POST /api/admin/customer", {"sub": alice["sub"]})
    check(len(j["billing"]["subscriptions"]) == 3 and len(j["billing"]["payments"]) >= 3, "and the customer's subscriptions and payments")
    # the daily schedule calls the function directly
    r = A.handler({"source": "aws.events", "detail-type": "Scheduled Event"}, None)
    check(isinstance(r, dict) and "accounts" in r, "the daily renewal run: %s" % r)
    # Rally control: for the account, not a car
    st, j = call(alice, "GET /api/shop")
    rc = [c for c in j["catalogue"] if c["id"] == "control"][0]
    check(rc["scope"] == "account" and rc["price"] == "£15.00" and j["account"]["services"] == {}, "Rally control: £15 a month, for the account")
    st, j = call(alice, "POST /api/checkout", {"items": [{"vehicle_id": fiesta, "service": "control"}], "card": good})
    check(st == 400 and "for your account" in j["message"], "can't put Rally control on a car")
    st, j = call(alice, "POST /api/checkout", {"items": [{"vehicle_id": "account", "service": "dashboard"}], "card": good})
    check(st == 400 and "for a car" in j["message"], "nor a car's service on the account")
    st, j = call(alice, "POST /api/checkout", {"items": [{"vehicle_id": "account", "service": "control"}], "card": good})
    check(st == 200 and j["lines"][0]["car"] == "Your account" and j["total"] == "£15.00", "alice buys Rally control: " + j.get("message", ""))
    st, j = call(alice, "GET /api/shop")
    check(j["account"]["services"]["control"]["state"] == "active", "her account has Rally control")
    check(carfile(fiesta) and "control" not in carfile(fiesta)["services"], "and it isn't in any car's file")
    st, j = call(alice, "POST /api/subscriptions/cancel", {"vehicle_id": "account", "service": "control"})
    check(st == 200, "Rally control cancelled (runs to the end of the month)")
    st, j = call(alice, "POST /api/subscriptions/resume", {"vehicle_id": "account", "service": "control"})
    check(st == 200, "and kept")
    st, j = call(boss, "POST /api/admin/customer", {"sub": alice["sub"]})
    check(any(x["service"] == "control" and x["car"] == "Account" for x in j["billing"]["subscriptions"]), "the admin sees it as the account's")

    # free for all services: bob gets everything for his car, nothing charged, no checkout, every app
    st, j = call(bob, "POST /api/cars/new", {"name": "Bob's Escort"})
    escort = j["car"]["vehicle_id"]
    st, j = call(alice, "POST /api/admin/billing/free", {"sub": bob["sub"], "on": True})
    check(st == 403, "only the admin can make an account free")
    st, j = call(boss, "POST /api/admin/billing/free", {"sub": bob["sub"], "on": True})
    f = carfile(escort)
    check(st == 200 and f.get("free") and set(f["services"]) == {"dashboard", "trip", "camera", "tracking", "logging", "pacenotes"}
          and f["services"]["camera"]["until_ms"] >= B.FREE_UNTIL * 1000, "free: the car's file has every service: " + j.get("message", ""))
    st, j = call(bob, "GET /api/shop")
    car = [c for c in j["cars"] if c["vehicle_id"] == escort][0]
    check(j["free"] and {x["state"] for x in car["services"].values()} == {"free"} and j["monthly_pence"] == 0
          and [d["app"] for d in j["downloads"]] == ["controller"], "his shop: everything free, and the controller to download")
    check(j["account"]["services"]["control"]["state"] == "free", "Rally control included free")
    check("control" not in carfile(escort)["services"], "car files carry only car services")
    st, j = call(bob, "POST /api/checkout", {"items": [{"vehicle_id": escort, "service": "camera"}], "card": good})
    check(st == 400 and "free" in j["message"], "nothing to pay")
    st, j = call(bob, "POST /api/download", {"app": "controller"})
    check(st == 200, "and he can download the controller")
    st, j = call(bob, "POST /api/cars/new", {"name": "Bob's Sierra"})
    check(set(carfile(j["car"]["vehicle_id"])["services"]) == {"dashboard", "trip", "camera", "tracking", "logging", "pacenotes"}, "a new car of his is free too")
    st, j = call(boss, "GET /api/admin/customers")
    check([c for c in j["customers"] if c["email"] == "bob@example.com"][0]["billing"] == "free (all services)", "the customers list says free")
    st, j = call(boss, "POST /api/admin/billing/free", {"sub": bob["sub"], "on": False})
    check(st == 200 and carfile(escort)["services"] == {} and not carfile(escort).get("free"), "free ended: back to what he pays for (nothing)")

    # a car added on the site registers its first controller with a code
    st, j = call(alice, "POST /api/cars/code", {"vehicle_id": fiesta})
    code = j.get("code")
    r = REG.handler({"requestContext": {"http": {"method": "POST", "path": "/register"}}, "rawPath": "/register",
                     "body": json.dumps({"code": code, "csr": CSR})}, None)
    rb = json.loads(r["body"])
    check(r["statusCode"] == 200 and rb.get("thing_name") == fiesta, "its first controller registers as that car: %s" % rb.get("message", ""))
    f = carfile(fiesta)
    check(set(f["services"]) == {"dashboard", "tracking", "logging"} and f["name"] == "Fiesta R2", "registering keeps the car's services in its file")
    s3.put_object(Bucket="rallydash-logs-123", Key="cars/%s/controller.json" % fiesta, Body=json.dumps(
        {"ip": "192.168.8.101", "dash_port": 8080, "trip_port": 8090, "key": "AB12 CD34", "version": "2.7.0", "updated_ms": 1}).encode())
    c = [x for x in call(alice, "GET /api/cars")[1]["cars"] if x["vehicle_id"] == fiesta][0]["controller"]
    check(c and c["dash_url"] == "https://192.168.8.101:8080/" and c["trip_url"] == "https://192.168.8.101:8090/" and c["key"] == "AB12 CD34",
          "the car's controller address, for the dash and trip tablets: %s" % c)
    s3.put_object(Bucket="rallydash-logs-123", Key="cars/%s/controller.json" % fiesta, Body=b'{"ip": "<script>", "dash_port": 99999}')
    c = [x for x in call(alice, "GET /api/cars")[1]["cars"] if x["vehicle_id"] == fiesta][0]["controller"]
    check(c["ip"] is None and c["dash_url"] is None, "a junk address is left out")

    # suspending
    st, j = call(boss, "POST /api/admin/accounts/suspend", {"sub": bob["sub"]})
    check(st == 200 and not idp.admin_get_user(UserPoolId=pool, Username=bob["cognito:username"])["Enabled"], "suspend disables bob's sign-in")
    st, j = call(bob, "GET /api/cars")
    check(st == 403 and "suspended" in j["message"], "a suspended account is refused")

    # the car number (for the Control Centre)
    st, j = call(alice, "POST /api/cars/rename", {"vehicle_id": fiesta, "number": "12"})
    num_now = [c for c in call(alice, "GET /api/cars")[1]["cars"] if c["vehicle_id"] == fiesta][0]["number"]
    check(st == 200 and num_now == "12", "a car number set: %s" % num_now)
    st, j = call(alice, "POST /api/cars/rename", {"vehicle_id": fiesta, "number": "12345"})
    check(st == 400, "too long a car number refused")
    st, j = call(alice, "POST /api/cars/rename", {"vehicle_id": fiesta, "number": "<b>"})
    check(st == 400, "a car number with other characters refused")
    st, j = call(bob, "POST /api/cars/rename", {"vehicle_id": fiesta, "number": "1"})
    check(st in (403, 404), "only the owner sets the number")
    call(alice, "POST /api/cars/rename", {"vehicle_id": fiesta, "number": ""})
    check([c for c in call(alice, "GET /api/cars")[1]["cars"] if c["vehicle_id"] == fiesta][0]["number"] == "", "a car number removed")
    check([c for c in call(alice, "GET /api/cars")[1]["cars"] if c["vehicle_id"] == fiesta][0]["name"] == "Fiesta R2", "the name is untouched")

    # managing the controller from the site (1.29.0): a stand-in for AWS IoT that answers as the car (and its rule) would
    import manage as M
    sent = []
    class FakeIot:
        answer = None          # (status, ctype, data) or None: the car says nothing
        thing_as = None        # pretend the answer came from another car
        def publish(self, topic, qos, payload):
            m = json.loads(payload)
            sent.append((topic, m))
            if FakeIot.answer is None:
                return
            st_, ct, data = FakeIot.answer
            parts = [data[i:i + 5] for i in range(0, len(data), 5)] or [""]
            for i, piece in enumerate(parts):      # as the rule writes them: in parts, maybe out of order
                ddb.put_item(TableName="RallyManage", Item={"id": {"S": m["id"]}, "part": {"N": str(len(parts) - 1 - i)},
                             "parts": {"N": str(len(parts))}, "status": {"N": str(st_)}, "ctype": {"S": ct}, "b64": {"BOOL": False},
                             "data": {"S": parts[len(parts) - 1 - i]}, "thing": {"S": FakeIot.thing_as or topic.split("/")[2]}})
    M._iot = FakeIot()
    M.WAIT_S = 0.6
    st, j = call(alice, "POST /api/cars/new", {"name": "Spare car"})
    st, j = call(alice, "POST /api/manage/request", {"vehicle_id": j["car"]["vehicle_id"], "path": "/api/home"})
    check(st == 409 and "isn't set up yet" in j["message"], "not registered yet: nothing to manage")
    st, j = call(alice, "POST /api/manage/status", {"vehicle_id": fiesta})
    check(st == 200 and j["registered"] and j["online"] is False and j["last_seen"] is None, "status: registered, never seen: %s" % j)
    ddb.put_item(TableName="RallyPresence", Item={"client": {"S": fiesta}, "event": {"S": "connected"}, "at_ms": {"N": str(int(time.time() * 1000))}})
    st, j = call(alice, "POST /api/manage/status", {"vehicle_id": fiesta})
    check(j["online"] is True and j["since"], "status: online since: %s" % j)
    FakeIot.answer = (200, "application/json", json.dumps({"vehicle": "Fiesta R2", "version": "2.8.0"}))
    st, j = call(alice, "POST /api/manage/request", {"vehicle_id": fiesta, "path": "/api/home"})
    check(st == 200 and j["status"] == 200 and json.loads(j["data"])["version"] == "2.8.0" and j["ctype"] == "application/json",
          "a request goes to the car and its answer (in parts) comes back whole: %s" % j)
    topic, m = sent[-1]
    check(topic == "RALLY/CMD/" + fiesta and m["method"] == "GET" and m["port"] == "dash" and len(m["id"]) == 32 and m["ts"] > 0,
          "on the car's own topic, with an id and a time")
    check(not A.query_all(TableName="RallyManage", KeyConditionExpression="id = :i", ExpressionAttributeValues={":i": {"S": m["id"]}}),
          "the answer is tidied away once collected")
    st, j = call(alice, "POST /api/manage/request", {"vehicle_id": fiesta, "port": "trip", "method": "post", "path": "/api/cmd",
                                                      "body": {"cmd": "stages_set", "stages": [{"name": "SS1", "len_m": 5200}]}})
    topic, m = sent[-1]
    check(st == 200 and m["port"] == "trip" and m["method"] == "POST" and json.loads(m["body"])["stages"][0]["name"] == "SS1",
          "a POST to the trip meter, with its body (the stage list)")
    # the server addresses are only for RallyDash's admin: the car is told by the service, whatever the page says (1.45.1)
    call(alice, "POST /api/manage/request", {"vehicle_id": fiesta, "path": "/api/status", "admin": True})
    check("admin" not in sent[-1][1], "a customer can't ask as the admin")
    real, M.A.must_be_admin = M.A.must_be_admin, lambda w: None
    call(alice, "POST /api/manage/request", {"vehicle_id": fiesta, "path": "/api/status"})
    check(sent[-1][1].get("admin") is True, "the admin's own car is told it's the admin")
    M.A.must_be_admin = real
    FakeIot.thing_as = "veh-other"
    st, j = call(alice, "POST /api/manage/request", {"vehicle_id": fiesta, "path": "/api/home"})
    check(st == 504, "an answer from another car isn't taken")
    FakeIot.thing_as = None
    FakeIot.answer = None
    ddb.put_item(TableName="RallyPresence", Item={"client": {"S": fiesta}, "event": {"S": "disconnected"}, "at_ms": {"N": "1797800000000"}})
    st, j = call(alice, "POST /api/manage/request", {"vehicle_id": fiesta, "path": "/api/home"})
    check(st == 504 and "offline (last seen 2026-12-20" in j["message"], "no answer: says it's offline, and since when: " + j["message"])
    for bad, why in (({"path": "/../etc"}, "Bad path"), ({"path": "x"}, "Bad path"), ({"method": "DELETE"}, "GET or POST"),
                     ({"port": "camera"}, "port"), ({"query": "q" * 501}, "Query too long")):
        st, j = call(alice, "POST /api/manage/request", dict({"vehicle_id": fiesta, "path": "/api/home"}, **bad))
        check(st in (400, 413) and why in j["message"], "refused: %s" % bad)
    # a question lost on the way is asked once more; a change never is (1.46.0)
    M.AGAIN_S = 0.2
    class Lossy(FakeIot):
        n = 0
        def publish(self, topic, qos, payload):
            Lossy.n += 1
            if Lossy.n == 1:
                sent.append((topic, json.loads(payload)))
                return
            FakeIot.publish(self, topic, qos, payload)
    M._iot = Lossy()
    FakeIot.answer = (200, "application/json", "{}")
    st, j = call(alice, "POST /api/manage/request", {"vehicle_id": fiesta, "path": "/api/home"})
    check(st == 200 and Lossy.n == 2 and sent[-1][1]["id"] != sent[-2][1]["id"], "a lost question is asked again, and answered")
    Lossy.n = 0
    st, j = call(alice, "POST /api/manage/request", {"vehicle_id": fiesta, "path": "/api/settings", "method": "POST", "body": {"units": "km"}})
    check(st == 504 and Lossy.n == 1, "a change is never sent twice")
    M._iot = FakeIot()
    # the settings saved to AWS, for when the car is off
    st, j = call(alice, "POST /api/manage/saved", {"vehicle_id": fiesta})
    check(st == 200 and j["saved_ms"] is None, "saved settings: none that can be read yet: %s" % j)
    A.s3.put_object(Bucket=A.LOG_BUCKET, Key="backups/%s/latest.json" % fiesta, Body=json.dumps({"version": 1, "saved_ms": 1798228666633, "app": "2.18.1",
        "settings": {"units": "miles", "theme": "night", "wifi_ssid": "Car 51", "wifi_password": "hush", "cred_host": "x.example.com", "admin_pin": "123456",
                     "video_url": "rtsp://me:pw@my.server/cam", "register_url": "https://r"}, "stages": [{"name": "SS1", "len_m": 5200}], "layouts": [{}],
        "remote": [{"key": "abc"}]}).encode())
    st, j = call(alice, "POST /api/manage/saved", {"vehicle_id": fiesta})
    check(st == 200 and j["settings"] == {"units": "miles", "theme": "night", "wifi_ssid": "Car 51", "video_url": "set"} and j["saved_ms"] == 1798228666633
          and j["stages"][0]["name"] == "SS1" and "remote" not in j, "saved settings: shown without passwords or addresses: %s" % j)
    zed = user("zed@example.com")
    st, j = call(zed, "POST /api/manage/saved", {"vehicle_id": fiesta})
    check(st == 404, "someone else's saved settings: no (%s %s)" % (st, j))
    st, j = call(zed, "POST /api/manage/request", {"vehicle_id": fiesta, "path": "/api/home"})
    check(st == 404, "someone else's car: no (%s %s)" % (st, j))
    st, j = call(zed, "POST /api/manage/status", {"vehicle_id": fiesta})
    check(st == 404, "nor its status (%s %s)" % (st, j))

    # live video, one stream per car (1.34.0)
    import video as V
    vs = V.settings()
    check(len(vs["key"]) == 64 and len(vs["hook"]) == 48 and V.settings()["key"] == vs["key"], "video secrets: made once")
    check(not carfile(fiesta).get("video"), "no Camera service: no video address in the car's file")
    st, j = call(alice, "POST /api/checkout", {"items": [{"vehicle_id": fiesta, "service": "camera"}], "card": good})
    cv = carfile(fiesta).get("video") or {}
    pw = V.password(fiesta)
    check(st == 200 and cv.get("url") == "rtsp://%s:%s@rally-tracker.co.uk:8554/car/%s" % (fiesta, pw, fiesta)
          and cv.get("srt") == "srt://rally-tracker.co.uk:8890?streamid=publish:car/%s:%s:%s" % (fiesta, fiesta, pw),
          "with the Camera service, the car's file has its own video address: %s" % cv)
    def hook(body, key=vs["hook"]):
        r = A.handler({"routeKey": "POST /api/video/auth", "queryStringParameters": {"key": key}, "body": json.dumps(body)}, None)
        return r["statusCode"]
    pub = {"action": "publish", "path": "car/" + fiesta, "user": fiesta, "password": pw, "protocol": "rtsp", "ip": "1.2.3.4"}
    check(hook(pub) == 200, "the car may publish its own stream")
    check(hook(pub, key="wrong") == 403, "only the relay (with its key) may ask")
    check(hook(dict(pub, password="x" * 24)) == 401 and hook(dict(pub, user="veh-other")) == 401, "wrong password or user: no")
    check(hook(dict(pub, path="car/veh-other")) == 401, "not another car's stream")
    exp = int(time.time()) + 600
    tk = "%s.%d.%s" % (fiesta, exp, V._mac(vs["key"], "view:%s:%d" % (fiesta, exp))[:32])
    rd = {"action": "read", "path": "car/" + fiesta, "protocol": "webrtc", "query": "t=" + tk}
    check(hook(rd) == 200, "a viewer with a pass for this car may watch")
    check(hook(dict(rd, query="")) == 401 and hook(dict(rd, query="t=" + tk.replace(fiesta, "veh-x", 1))) == 401, "no pass, or another car's: no")
    old = "%s.%d.%s" % (fiesta, exp - 1200, V._mac(vs["key"], "view:%s:%d" % (fiesta, exp - 1200))[:32])
    check(hook(dict(rd, query="t=" + old)) == 401, "an expired pass: no")
    check(hook({"action": "api", "path": ""}) == 401 and hook({"action": "publish", "path": "other"}) == 401, "anything else: no")
    check(hook({"action": "publish", "path": "cam", "user": "pistream", "password": "anything"}) == 401, "the Pi's stream: off without its password")
    check(cv.get("url2") == "rtsp://%s:%s@rally-tracker.co.uk:8554/car/%s/2" % (fiesta, pw, fiesta) and cv.get("path2") == "car/%s/2" % fiesta,
          "a second camera's address in the car's file")
    check(hook(dict(pub, path="car/%s/2" % fiesta)) == 200 and hook(dict(rd, path="car/%s/2" % fiesta)) == 200,
          "the second camera: sends with the car's password, watched with its pass")
    check(hook(dict(pub, path="car/%s/3" % fiesta)) == 401 and hook(dict(pub, path="car/%s/2/2" % fiesta)) == 401
          and hook(dict(pub, path="car//2", user="")) == 401 and hook(dict(rd, path="car/veh-x/2")) == 401, "no third camera, nor odd paths")
    s3.delete_object(Bucket="rallydash-logs-123", Key="cars/%s/car.json" % fiesta)
    r = A.handler({"rallydash": "cars"}, None)
    check(r["written"] >= 1 and (carfile(fiesta) or {}).get("video", {}).get("url") == cv["url"], "a deploy writes every car's file again")

    # 1.45.0: the cameras' recordings
    import base64, hashlib, urllib.request
    from urllib.parse import urlsplit, parse_qs
    import recordings as RC
    up = cv.get("upload") or {}
    check(up.get("url") == "https://account.rally-tracker.co.uk/api/video/upload" and len(up.get("key", "")) == 32 and up["key"] != pw,
          "the car's file says where its cameras send recordings, with a key of its own")
    def upl(raw=None, **kw):
        data = kw.pop("data", b"video one")
        b = dict({"car": fiesta, "key": up["key"], "camera": 1, "start_ms": 1797400000123, "size": len(data),
                  "md5": base64.b64encode(hashlib.md5(data).digest()).decode()}, **kw)
        r = A.handler({"routeKey": "POST /api/video/upload", "body": json.dumps(b) if raw is None else raw}, None)
        return r["statusCode"], json.loads(r["body"])
    stamp = time.strftime("%Y%m%d-%H%M%S", time.gmtime(1797400000))
    day, first = stamp[:8], "%s/cam1-%sZ.mp4" % (stamp[:8], stamp)
    st, j = upl()
    u = urlsplit(j.get("url", "")); q = parse_qs(u.query)
    check(st == 200 and j["name"] == first and u.path == "/video/%s/%s" % (fiesta, first), "a link for one file: %s" % j.get("name"))
    check(u.hostname == "rallydash-logs-123.s3.eu-west-1.amazonaws.com", "straight to the bucket in its own region: %s" % u.hostname)
    check({"content-length", "content-md5", "content-type", "host"} == set(q["X-Amz-SignedHeaders"][0].split(";")) and q["X-Amz-Expires"] == ["3600"]
          and not [k for k in q if "checksum" in k.lower()], "good for that size and MD5 only, for an hour: %s" % sorted(q))
    check(j["headers"] == {"Content-Type": "video/mp4", "Content-MD5": base64.b64encode(hashlib.md5(b"video one").digest()).decode()}, "and the headers to send")
    K = "video/%s/" % fiesta
    s3.put_object(Bucket="rallydash-logs-123", Key=K + first, Body=b"video one")
    st, j = upl()
    check(st == 200 and j.get("have") is True and "url" not in j, "already here: nothing to send")
    st, j = upl(data=b"another video")
    check(st == 200 and j["name"] == first.replace("Z.mp4", "Z-2.mp4"), "a different file from the same second doesn't replace it: %s" % j)
    st, j = upl(camera=2)
    check(st == 200 and "/cam2-" in j["name"], "camera 2 has its own")
    other = [c for c in call(alice, "GET /api/cars")[1]["cars"] if c["vehicle_id"] != fiesta][0]["vehicle_id"]
    s1 = upl(key="x" * 32); s2 = upl(car=other); s3x = upl(car="veh-nobody"); s4 = upl(key=pw); s5 = upl(key="\u00e9")
    check({x[0] for x in (s1, s2, s3x, s4, s5)} == {403} and len({x[1]["message"] for x in (s1, s2, s3x, s4, s5)}) == 1,
          "a wrong key, another car, no such car, the live video password: all refused alike")
    check(hook(dict(pub, password=up["key"][:24])) == 401 and hook(dict(pub, password=up["key"])) == 401, "nor does the upload key let anyone stream")
    for bad in ({"camera": 3}, {"camera": "1"}, {"camera": True}, {"size": 0}, {"size": 6 * 1024 ** 3}, {"size": 1.5}, {"md5": "abc"}, {"md5": ""},
                {"start_ms": -1}, {"start_ms": int(time.time() * 1000) + 3 * 86400000}, {"start_ms": None}):
        st, j = upl(**bad)
        check(st == 400, "refused: %s" % bad)
    check(upl(raw="[1]")[0] == 400 and upl(raw="{")[0] == 400 and upl(raw="x" * 5000)[0] == 413, "junk refused")
    # the owner's list
    s3.put_object(Bucket="rallydash-logs-123", Key=K + first.replace("cam1", "cam2"), Body=b"z" * 50)
    s3.put_object(Bucket="rallydash-logs-123", Key=K + "20260101/cam1-20260101-090000Z.mp4", Body=b"z" * 7)
    s3.put_object(Bucket="rallydash-logs-123", Key=K + "junk.txt", Body=b"z")
    st, j = call(alice, "POST /api/recordings", {"vehicle_id": fiesta})
    check(st == 200 and j["count"] == 3 and j["bytes"] == 66 and [r["camera"] for r in j["recordings"]] == [2, 1, 1]
          and j["recordings"][2]["start"] == "2026-01-01T09:00:00Z", "the owner's list, newest first: %s" % j)
    st, j = call(alice, "POST /api/recordings/link", {"vehicle_id": fiesta, "name": first})
    check(st == 200 and urlsplit(j["url"]).path == "/video/%s/%s" % (fiesta, first) and "attachment" not in j["url"], "a link to play one")
    st, j = call(alice, "POST /api/recordings/link", {"vehicle_id": fiesta, "name": first, "download": True})
    check(st == 200 and "attachment" in j["url"], "or to download it")
    for who, name in ((zed, "another customer"), (boss, "the admin")):
        got = [call(who, "POST /api/recordings" + r, {"vehicle_id": fiesta, "name": first})[0] for r in ("", "/link", "/delete")]
        check(got == [404, 404, 404], "%s: no list, link or delete (%s)" % (name, got))
    for bad in ("../../cars/x/car.json", first + "/../x", "junk.txt", "", first + "\n"):
        check(call(alice, "POST /api/recordings/link", {"vehicle_id": fiesta, "name": bad})[0] == 400
              and call(alice, "POST /api/recordings/delete", {"vehicle_id": fiesta, "name": bad})[0] == 400, "not a recording's name: %r" % bad)
    st, j = call(boss, "POST /api/admin/customer", {"sub": alice["sub"]})
    fu = [c for c in j["cars"] if c["vehicle_id"] == fiesta][0]["usage"]
    check(st == 200 and fu["video"]["bytes"] == 67 and "cam1-" not in json.dumps(j), "the admin sees how much, not which: %s" % fu["video"])
    st, j = call(alice, "POST /api/recordings/delete", {"vehicle_id": fiesta, "name": first})
    check(st == 200 and call(alice, "POST /api/recordings", {"vehicle_id": fiesta})[1]["count"] == 2, "the owner deletes one")

    call(alice, "POST /api/subscriptions/cancel", {"vehicle_id": fiesta, "service": "camera"})
    A.ddb.update_item(TableName="RallySubscriptions", Key={"vehicle_id": {"S": fiesta}, "service": {"S": "camera"}},
                      UpdateExpression="SET paid_until = :p", ExpressionAttributeValues={":p": {"N": str(int(time.time()) - 30 * 86400)}})
    check(hook(pub) == 401, "the Camera service ended: the car may no longer publish")
    st, j = upl()
    check(st == 402, "nor send recordings (%s %s)" % (st, j))
    check(call(alice, "POST /api/recordings", {"vehicle_id": fiesta})[1]["count"] == 2, "but the owner still has the ones there")

    # 1.42.0: the Contact us form (no sign-in)
    import contact as CT
    sent = []
    CT.TOPIC = "arn:aws:sns:eu-west-1:123456789012:rallydash-contact"
    CT.sns.publish = lambda **k: sent.append(k) or {"MessageId": "m"}

    def contact(body, ip="198.51.100.7", raw=None):
        ev = {"routeKey": "POST /api/contact", "requestContext": {"http": {"sourceIp": ip}},
              "body": raw if raw is not None else json.dumps(body)}
        r = A.handler(ev, None)
        return r["statusCode"], json.loads(r["body"])
    good = {"name": "Mike Lacey", "email": "mike@example.com", "topic": "setup", "car": "Micra 51",
            "message": "How do I pair the trip tablet?\nIt asks for a PIN.", "ms": 9000, "website": ""}
    st, j = contact(good)
    check(st == 200 and j["ok"] and len(sent) == 1, "contact: a message is sent")
    m = sent[-1] if sent else {}
    check(m.get("Message", "").startswith("Reply to: mike@example.com") and "Micra 51" in m.get("Message", "")
          and "It asks for a PIN." in m.get("Message", ""), "contact: the sender's address first, the car and the message in it")
    check(m.get("Subject") == "RallyDash contact: Help setting up, Mike Lacey", "contact: the subject says what it's about and who")
    st, j = contact(dict(good, website="http://spam.example"))
    check(st == 200 and len(sent) == 1, "contact: the trap field filled in: says sent, but nothing is")
    st, j = contact(dict(good, ms=800), ip="198.51.100.8")
    check(st == 400 and len(sent) == 1, "contact: sent too quickly: refused")
    st, j = contact(dict(good, email="not an address"), ip="198.51.100.8")
    check(st == 400 and "email" in j["message"], "contact: no address to reply to: refused")
    st, j = contact(dict(good, message="hi"), ip="198.51.100.8")
    check(st == 400, "contact: no real message: refused")
    st, j = contact(dict(good, message="see " + " ".join("http://x%d.example" % i for i in range(8))), ip="198.51.100.8")
    check(st == 400 and len(sent) == 1, "contact: mostly links: refused")
    st, j = contact(dict(good, name="Eve\r\nBcc: x@example.com", topic="nonsense"), ip="198.51.100.9")
    check(st == 200 and "\n" not in sent[-1]["Subject"] and "\r" not in sent[-1]["Subject"] and "A question" in sent[-1]["Subject"],
          "contact: no line breaks in the subject; an unknown topic is 'A question'")
    st, j = contact(dict(good, name="Zo\u00eb \u2013 caf\u00e9"), ip="198.51.100.9")
    check(st == 200 and all(32 <= ord(ch) < 127 for ch in sent[-1]["Subject"]) and "Zo\u00eb" in sent[-1]["Message"],
          "contact: the subject is plain ASCII for SNS; the message keeps the accents")
    st, j = contact(good, ip="198.51.100.9")
    st2, j2 = contact(good, ip="198.51.100.9")
    check(st == 200 and st2 == 429, "contact: a fourth from one address in ten minutes waits")
    st, j = contact(None, raw="[1]", ip="198.51.100.10")
    check(st == 400, "contact: not an object: refused")
    st, j = contact(None, raw="x" * 20000, ip="198.51.100.10")
    check(st == 413, "contact: too long: refused")

    # junk
    st, j = call(alice, "POST /api/cars/new", {"name": "x" * 65})
    check(st == 400, "too long a name")
    r = A.handler({"routeKey": "POST /api/cars/code", "requestContext": {"authorizer": {"jwt": {"claims": alice}}}, "body": "[1,2]"}, None)
    check(r["statusCode"] == 400, "not an object")
    r = A.handler({"routeKey": "GET /api/nothing", "requestContext": {"authorizer": {"jwt": {"claims": alice}}}}, None)
    check(r["statusCode"] == 404, "unknown route")

shutil.rmtree(work)
print("FAILED %d" % fails if fails else "all passed")
sys.exit(1 if fails else 0)
