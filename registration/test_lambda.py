"""Tests the registration function against a simulated AWS (moto), on a computer (Linux, WSL or Windows):
    pip install "moto[iot,dynamodb]" boto3
    python registration/test_lambda.py
Needs openssl on the PATH (for a certificate request like the controller's)."""
import json, os, sys, time, shutil, subprocess, tempfile
here = os.path.dirname(os.path.abspath(__file__))
work = tempfile.mkdtemp()
shutil.copy(os.path.join(here, "lambda_function.py"), work)
open(os.path.join(work, "AmazonRootCA1.pem"), "w").write("-----BEGIN CERTIFICATE-----\nTEST\n-----END CERTIFICATE-----\n")
subprocess.run(["openssl", "req", "-new", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes",
                "-keyout", os.path.join(work, "key.pem"), "-out", os.path.join(work, "csr.pem"), "-subj", "/CN=RallyDash controller"],
               check=True, capture_output=True)
CSR = open(os.path.join(work, "csr.pem")).read()
os.environ.update(AWS_DEFAULT_REGION="eu-west-1", AWS_REGION="eu-west-1", AWS_ACCESS_KEY_ID="x", AWS_SECRET_ACCESS_KEY="x", LOG_BUCKET="rallydash-logs-123")
from moto import mock_aws
fails = 0
def check(c, what):
    global fails
    print(("ok   " if c else "FAIL ") + what); fails += 0 if c else 1
with mock_aws():
    import boto3
    ddb = boto3.client("dynamodb", region_name="eu-west-1"); iot = boto3.client("iot", region_name="eu-west-1")
    for t, k in (("RallyRegistrations", "code_hash"), ("RallyVehicles", "vehicle_id")):
        ddb.create_table(TableName=t, BillingMode="PAY_PER_REQUEST", AttributeDefinitions=[{"AttributeName": k, "AttributeType": "S"}],
                         KeySchema=[{"AttributeName": k, "KeyType": "HASH"}])
    s3 = boto3.client("s3", region_name="eu-west-1")
    s3.create_bucket(Bucket="rallydash-logs-123", CreateBucketConfiguration={"LocationConstraint": "eu-west-1"})
    def car_name(t):
        try: return json.loads(s3.get_object(Bucket="rallydash-logs-123", Key="cars/%s/car.json" % t)["Body"].read())["name"]
        except Exception: return None
    iot.create_policy(policyName="rallydash-vehicle", policyDocument='{"Version":"2012-10-17","Statement":[]}')
    sys.path.insert(0, work); import lambda_function as L
    csr = CSR
    def http(body):
        r = L.handler({"requestContext": {"http": {"method": "POST"}}, "body": json.dumps(body)}, None)
        return r["statusCode"], json.loads(r["body"])
    # issuing
    i = L.handler({"action": "issue", "name": "Mini R56", "created_by": "test"}, None)
    check(i["ok"] and len(i["code"]) == 14 and i["code"][4] == "-", "issue: " + json.dumps(i))
    stored = ddb.scan(TableName="RallyRegistrations")["Items"][0]
    check(i["code"].replace("-", "") not in json.dumps(stored), "only the hash is kept")
    check(not L.handler({"action": "issue", "name": ""}, None)["ok"], "a car needs a name")
    c = L.handler({"action": "check", "code": i["code"].lower().replace("-", "")}, None)
    check(c["ok"] and c["expires"] and "vehicle_name" in c, "check: a good code, without using it: %s" % c)
    check(L.handler({"action": "check", "code": i["code"]}, None)["ok"], "still good after checking")
    check(not L.handler({"action": "check", "code": "ABCDEFGHJKMN"}, None)["ok"]
          and not L.handler({"action": "check", "code": "<x>"}, None)["ok"], "check: unknown or junk codes")
    # wrong code, bad code, no csr
    s, j = http({"code": "ABCDEFGHJKMN", "csr": csr}); check(s == 404 and "isn't right" in j["message"], "unknown code -> 404")
    s, j = http({"code": "ABC", "csr": csr}); check(s == 400, "short code -> 400")
    s, j = http({"code": i["code"], "csr": "nope"}); check(s == 400 and "certificate request" in j["message"], "no CSR -> 400")
    # registering, typed lower case with spaces
    s, j = http({"code": i["code"].lower().replace("-", " "), "csr": csr, "version": "2.3.0"})
    check(s == 200 and j["ok"], "register: %s %s" % (s, j.get("message")))
    thing = j.get("thing_name", "")
    check(car_name(thing) == "Mini R56", "the car's name is published for its controller")
    n = L.handler({"action": "name", "vehicle_id": thing, "name": "Mini R56 gravel"}, None)
    check(n["ok"] and car_name(thing) == "Mini R56 gravel", "renamed: published again")
    check(not L.handler({"action": "name", "vehicle_id": thing, "name": ""}, None)["ok"] and car_name(thing) == "Mini R56 gravel",
          "an empty name isn't published")
    L.handler({"action": "name", "vehicle_id": thing, "name": "Mini R56"}, None)
    check(thing.startswith("veh-") and j["topic"] == "RALLY/LOC/" + thing and j["client_id"] == thing, "thing, topic, client id")
    check("BEGIN CERTIFICATE" in j.get("certificate_pem", "") and j.get("ca_pem", "").startswith("-----BEGIN"), "certificate and CA sent")
    check(j.get("s3_bucket") == "rallydash-logs-123" and j.get("aws_host") and j.get("role_alias") == "rallydash-logs", "hosts and bucket")
    check("PRIVATE" not in json.dumps(j), "no private key in the answer")
    princ = iot.list_thing_principals(thingName=thing)["principals"]
    check(len(princ) == 1, "certificate attached to the thing")
    pols = iot.list_attached_policies(target=princ[0])["policies"]
    check([p["policyName"] for p in pols] == ["rallydash-vehicle"], "policy attached to the certificate")
    v = ddb.get_item(TableName="RallyVehicles", Key={"vehicle_id": {"S": thing}})["Item"]
    check(v["name"]["S"] == "Mini R56", "car added to RallyVehicles")
    # used once
    s, j2 = http({"code": i["code"], "csr": csr}); check(s == 409 and "already been used" in j2["message"], "second use refused")
    # a replacement controller for the same car
    i2 = L.handler({"action": "issue", "vehicle_id": thing}, None)
    check(i2["ok"] and i2["vehicle_name"] == "Mini R56", "replacement code takes the car's name")
    old_cert = princ[0].rsplit("/", 1)[1]
    s, j3 = http({"code": i2["code"], "csr": csr}); check(s == 200 and j3["thing_name"] == thing, "replacement registers as the same car")
    princ2 = iot.list_thing_principals(thingName=thing)["principals"]
    check(len(princ2) == 1 and princ2[0] != princ[0], "only the new certificate attached")
    check(iot.describe_certificate(certificateId=old_cert)["certificateDescription"]["status"] == "INACTIVE", "old phone's certificate switched off")
    # expiry and revoking
    i3 = L.handler({"action": "issue", "name": "Old"}, None)
    ddb.update_item(TableName="RallyRegistrations", Key={"code_hash": {"S": L.code_hash(i3["code"])}},
                    UpdateExpression="SET expires_at = :e", ExpressionAttributeValues={":e": {"N": str(int(time.time()) - 1)}})
    s, j = http({"code": i3["code"], "csr": csr}); check(s == 410 and "expired" in j["message"], "expired code refused")
    i4 = L.handler({"action": "issue", "name": "Revoked"}, None)
    check(L.handler({"action": "revoke", "code": i4["code"]}, None)["ok"], "revoke")
    s, j = http({"code": i4["code"], "csr": csr}); check(s == 410 and "cancelled" in j["message"], "revoked code refused")
    # a failure part-way frees the code again
    i5 = L.handler({"action": "issue", "name": "Retry"}, None)
    real = L.iot.attach_policy
    def boom(**k): raise RuntimeError("simulated")
    L.iot.attach_policy = boom
    s, j = http({"code": i5["code"], "csr": csr}); check(s == 500, "failure part-way -> 500")
    L.iot.attach_policy = real
    s, j = http({"code": i5["code"], "csr": csr}); check(s == 200, "the same code works after a failure")
with mock_aws():
    import boto3, importlib
    ddb = boto3.client("dynamodb", region_name="eu-west-1"); iot = boto3.client("iot", region_name="eu-west-1")
    for t, k in (("RallyRegistrations", "code_hash"), ("RallyVehicles", "vehicle_id")):
        ddb.create_table(TableName=t, BillingMode="PAY_PER_REQUEST", AttributeDefinitions=[{"AttributeName": k, "AttributeType": "S"}],
                         KeySchema=[{"AttributeName": k, "KeyType": "HASH"}])
    iot.create_policy(policyName="rallydash-vehicle", policyDocument='{"Version":"2012-10-17","Statement":[]}')
    importlib.reload(L)
    i = L.handler({"action": "issue", "name": "Cleanup"}, None)
    L.iot.attach_policy = lambda **k: (_ for _ in ()).throw(RuntimeError("simulated"))
    L.handler({"requestContext": {"http": {}}, "body": json.dumps({"code": i["code"], "csr": CSR})}, None)
    check(iot.list_things()["things"] == [], "a failed new car leaves no thing behind")
print("FAILED %d" % fails if fails else "all passed")
shutil.rmtree(work)
sys.exit(1 if fails else 0)
