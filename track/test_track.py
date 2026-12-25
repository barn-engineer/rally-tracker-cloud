"""Tests the tracker data service and sharing / public links, against a simulated AWS (moto):
    pip install "moto[iot,dynamodb,cognitoidp,sns]" boto3
    python track/test_track.py
"""
import json, os, shutil, sys, tempfile, time

here = os.path.dirname(os.path.abspath(__file__))
work = tempfile.mkdtemp()
shutil.copy(os.path.join(here, "track.py"), work)
shutil.copy(os.path.join(here, "..", "accounts", "api.py"), work)
shutil.copy(os.path.join(here, "..", "accounts", "billing.py"), work)
shutil.copy(os.path.join(here, "..", "accounts", "manage.py"), work)
shutil.copy(os.path.join(here, "..", "accounts", "video.py"), work)
shutil.copy(os.path.join(here, "..", "accounts", "recordings.py"), work)
os.environ.update(AWS_DEFAULT_REGION="eu-west-1", AWS_REGION="eu-west-1", AWS_ACCESS_KEY_ID="x", AWS_SECRET_ACCESS_KEY="x")

from moto import mock_aws

fails = 0


def check(c, what):
    global fails
    print(("ok   " if c else "FAIL ") + what)
    fails += 0 if c else 1


def gsi(name, key, rng=None):
    ks = [{"AttributeName": key, "KeyType": "HASH"}] + ([{"AttributeName": rng, "KeyType": "RANGE"}] if rng else [])
    return {"IndexName": name, "KeySchema": ks, "Projection": {"ProjectionType": "ALL"}}


with mock_aws():
    import boto3
    ddb = boto3.client("dynamodb", region_name="eu-west-1")
    idp = boto3.client("cognito-idp", region_name="eu-west-1")
    S = lambda n: {"AttributeName": n, "AttributeType": "S"}
    ddb.create_table(TableName="RallyAccounts", BillingMode="PAY_PER_REQUEST", AttributeDefinitions=[S("sub"), S("link_hash")],
                     KeySchema=[{"AttributeName": "sub", "KeyType": "HASH"}], GlobalSecondaryIndexes=[gsi("link_hash-index", "link_hash")])
    ddb.create_table(TableName="RallyVehicles", BillingMode="PAY_PER_REQUEST", AttributeDefinitions=[S("vehicle_id"), S("owner")],
                     KeySchema=[{"AttributeName": "vehicle_id", "KeyType": "HASH"}], GlobalSecondaryIndexes=[gsi("owner-index", "owner")])
    ddb.create_table(TableName="RallySubscriptions", BillingMode="PAY_PER_REQUEST", AttributeDefinitions=[S("vehicle_id"), S("service"), S("owner")],
                     KeySchema=[{"AttributeName": "vehicle_id", "KeyType": "HASH"}, {"AttributeName": "service", "KeyType": "RANGE"}],
                     GlobalSecondaryIndexes=[gsi("owner-index", "owner")])
    ddb.create_table(TableName="RallyShares", BillingMode="PAY_PER_REQUEST", AttributeDefinitions=[S("viewer"), S("vehicle_id")],
                     KeySchema=[{"AttributeName": "viewer", "KeyType": "HASH"}, {"AttributeName": "vehicle_id", "KeyType": "RANGE"}],
                     GlobalSecondaryIndexes=[gsi("vehicle_id-index", "vehicle_id")])
    ddb.create_table(TableName="rally_tracker", BillingMode="PAY_PER_REQUEST",
                     AttributeDefinitions=[S("car_id"), {"AttributeName": "gps_time", "AttributeType": "N"}],
                     KeySchema=[{"AttributeName": "car_id", "KeyType": "HASH"}, {"AttributeName": "gps_time", "KeyType": "RANGE"}])
    pool = idp.create_user_pool(PoolName="t", UsernameAttributes=["email"])["UserPool"]["Id"]
    os.environ["USER_POOL_ID"] = pool

    def account(sub, email, status="approved"):
        ddb.put_item(TableName="RallyAccounts", Item={"sub": {"S": sub}, "email": {"S": email}, "status": {"S": status}})

    def car(vid, name, owner=None):
        it = {"vehicle_id": {"S": vid}, "name": {"S": name}, "registered_with": {"S": "code"}}
        if owner:
            it["owner"] = {"S": owner}
        ddb.put_item(TableName="RallyVehicles", Item=it)

    now = int(time.time())
    def reading(vid, t_s, lat=52.4, lng=1.43, evt=None, extra=None):
        p = {"lat": {"S": str(lat)}, "long": {"S": str(lng)}, "speed": {"S": "42"}, "vehicle_id": {"S": vid}}
        if evt:
            p["evt"] = {"L": [{"M": {k: {"S": str(v)} for k, v in e.items()}} for e in evt]}
        for k, v in (extra or {}).items():
            p[k] = {"S": v}
        ddb.put_item(TableName="rally_tracker", Item={"car_id": {"S": vid}, "gps_time": {"N": str(int(t_s * 1000))}, "payload": {"M": p}})

    account("alice", "alice@example.com"); account("bob", "bob@example.com"); account("carol", "carol@example.com", "pending")
    account("boss", "admin@example.com")
    car("veh-mini", "Mini R56", "alice"); car("veh-micra", "Micra K11", "alice"); car("veh-bob", "Bob's Escort", "bob"); car("1", "Original tracker")
    car("veh-dash", "Dash only", "alice")
    def service(vid, svc, owner, days=30):
        ddb.put_item(TableName="RallySubscriptions", Item={"vehicle_id": {"S": vid}, "service": {"S": svc}, "owner": {"S": owner},
                     "paid_until": {"N": str(int(time.time()) + days * 86400)}, "auto_renew": {"BOOL": True}})
    # what puts a car on the map (1.24.0: Tracking): the Mini has it, the Micra too (in its grace days) with Data logging,
    # the third car the dashboard and Data logging from before (no Tracking); Bob's Escort Tracking
    service("veh-mini", "tracking", "alice"); service("veh-micra", "tracking", "alice", days=-3); service("veh-micra", "logging", "alice")
    service("veh-dash", "dashboard", "alice"); service("veh-dash", "logging", "alice"); service("veh-bob", "tracking", "bob")
    service("veh-mini", "camera", "alice")
    ddb.create_table(TableName="RallySettings", BillingMode="PAY_PER_REQUEST", AttributeDefinitions=[S("key")],
                     KeySchema=[{"AttributeName": "key", "KeyType": "HASH"}])
    VKEY = "ab" * 32
    # the Mini: a session 2 h ago (10 readings) and one 20 min ago (5 readings), plus crew messages
    for i in range(10):
        reading("veh-mini", now - 7200 + i)
    for i in range(5):
        reading("veh-mini", now - 1200 + i)
    reading("veh-mini", now - 60, evt=[{"type": "crew_msg", "code": "text", "text": "Lunch at service?", "ms": (now - 60) * 1000},
                                       {"type": "crew_msg", "code": "sos", "ms": (now - 60) * 1000}])
    reading("veh-mini", now - 30, lat=0, lng=0, evt=[{"type": "crew_msg", "code": "need_help", "ms": (now - 30) * 1000}])  # no fix
    reading("veh-bob", now - 100, lat=51.5, lng=-0.1)

    sys.path.insert(0, work)
    import track as T
    import api as A

    def claims(sub, admin=False):
        return {"sub": sub, "email": sub + "@example.com", "cognito:username": sub, "cognito:groups": "[admins]" if admin else ""}

    def get(who, what, **q):
        ev = {"rawPath": "/api/track/" + what, "requestContext": {"http": {"method": "GET"}, "authorizer": {"jwt": {"claims": who}}},
              "queryStringParameters": {k: str(v) for k, v in q.items()}}
        r = T.handler(ev, None)
        return r["statusCode"], (json.loads(r["body"]) if r["body"] else None)

    def pub(token, what, **q):
        ev = {"rawPath": "/api/public/%s/%s" % (token, what), "pathParameters": {"token": token},
              "requestContext": {"http": {"method": "GET"}}, "queryStringParameters": {k: str(v) for k, v in q.items()}}
        r = T.handler(ev, None)
        return r["statusCode"], (json.loads(r["body"]) if r["body"] else None)

    def acc(who, route, body=None):
        ev = {"routeKey": route, "requestContext": {"authorizer": {"jwt": {"claims": who}}}}
        if body is not None:
            ev["body"] = json.dumps(body)
        r = A.handler(ev, None)
        return r["statusCode"], json.loads(r["body"])

    alice, bob, carol, boss = claims("alice"), claims("bob"), claims("carol"), claims("boss", admin=True)

    # ---- who sees which cars
    st, j = get(alice, "vehicles")
    check(st == 200 and [v["name"] for v in j["vehicles"]] == ["Micra K11", "Mini R56"] and "no_map" not in j,
          "alice sees her two cars with Tracking, not the one with only the dashboard and Data logging")
    check(get(alice, "history", car_id="veh-dash")[0] == 404, "nor its history")
    check(all(set(v) <= {"vehicle_id", "name", "team", "colour", "status", "access", "latest"} for v in j["vehicles"]), "no owner or registration details in the reply")
    mini = [v for v in j["vehicles"] if v["vehicle_id"] == "veh-mini"][0]
    check(mini["latest"] and mini["latest"]["lat"] == 52.4 and mini["access"] == "owner", "latest position skips the message with no fix")
    st, j = get(bob, "vehicles")
    check([v["name"] for v in j["vehicles"]] == ["Bob's Escort"], "bob sees only his car")
    st, j = get(boss, "vehicles")
    check(j["vehicles"] == [], "the admin sees no customer's car (none of their own here): " + json.dumps(j["vehicles"]))
    st, j = get(boss, "history", car_id="veh-mini")
    check(st == 404, "nor a customer's history")
    st, j = get(carol, "vehicles")
    check(st == 200 and j["vehicles"] == [] and "purchase associated services" in j["no_map"],
          "an account with nothing on the map (from before 1.21.0, still pending) is told why")
    st, j = get({}, "vehicles")
    check(st == 401, "no sign-in: 401")

    # ---- one car's data
    st, j = get(alice, "location", c="veh-mini")
    check(st == 200 and j["car_id"] == "veh-mini" and j["payload"]["lat"] == "52.4", "location: the newest reading with a position")
    st, j = get(bob, "location", c="veh-mini")
    check(st == 404 and j is None, "bob asking for alice's car: 404, empty, like a car that doesn't exist")
    st, j = get(alice, "history", c="veh-mini", s=now - 7300, f=now)
    check(st == 200 and j["Count"] == 17 and not j["Truncated"] and j["Items"][0]["gps_time"]["N"] == str((now - 7200) * 1000), "history: typed items, oldest first")
    check(any("Lunch" in json.dumps(i) for i in j["Items"]), "the owner's history keeps crew text messages")
    st, j = get(alice, "history", c="veh-mini", s=now - 30000, f=now)
    check(st == 400, "history: more than 6 hours refused")
    st, j = get(alice, "history", c="veh-mini", s=now - 100000, f=now - 90000)
    check(st == 404 and j is None, "history: an empty window is 404, empty")
    st, j = get(alice, "sessions", c="veh-mini", s=now - 86400, f=now)
    # three runs: the two crew messages (30 and 60 s ago), the 5 readings 20 min ago, the 10 readings 2 h ago
    check(st == 200 and [b["count"] for b in j["blocks"]] == [2, 5, 10] and j["blocks"][0]["start"] > j["blocks"][1]["end"] and not j["truncated"],
          "sessions: three, newest first: %s" % [b["count"] for b in j["blocks"]])
    st, j = get(alice, "vehicles", events_since=(now - 600) * 1000)
    check([e["code"] for e in j["events"]] == ["text", "sos", "need_help"], "events for the owner, text messages included")
    # the Control Centre's data (every car's full data and dashboards) comes with Rally control
    st, j = get(alice, "vehicles", full=1, dash=1)
    check(st == 402 and "Rally control" in j["message"], "no Rally control: the Control Centre's data is refused")
    st, j = get(alice, "vehicles")
    check(st == 200 and len(j["vehicles"]) == 2, "the ordinary map still works")
    ddb.put_item(TableName="RallySubscriptions", Item={"vehicle_id": {"S": "acct:" + alice["sub"]}, "service": {"S": "control"},
                 "owner": {"S": alice["sub"]}, "paid_until": {"N": str(now + 86400 * 20)}})
    st, j = get(alice, "vehicles", full=1, dash=1)
    check(st == 200 and len(j["vehicles"]) == 2, "with Rally control: allowed")
    ddb.put_item(TableName="RallySubscriptions", Item={"vehicle_id": {"S": "acct:" + alice["sub"]}, "service": {"S": "control"},
                 "owner": {"S": alice["sub"]}, "paid_until": {"N": str(now - 86400 * 3)}})
    st, j = get(alice, "vehicles", full=1)
    check(st == 200, "3 days overdue: still allowed (grace)")
    ddb.put_item(TableName="RallySubscriptions", Item={"vehicle_id": {"S": "acct:" + alice["sub"]}, "service": {"S": "control"},
                 "owner": {"S": alice["sub"]}, "paid_until": {"N": str(now - 86400 * 8)}})
    st, j = get(alice, "vehicles", full=1)
    check(st == 402, "8 days overdue: refused")

    # ---- sharing between accounts was taken out (1.15.0): a share left in the table changes nothing
    ddb.put_item(TableName="RallyShares", Item={"viewer": {"S": bob["sub"]}, "vehicle_id": {"S": "veh-mini"},
                                               "owner": {"S": alice["sub"]}})
    st, j = get(bob, "vehicles")
    check({v["name"] for v in j["vehicles"]} == {"Bob's Escort"}, "bob sees only his own car, even with an old share")
    st, j = get(bob, "location", c="veh-mini")
    check(st == 404, "and can't read alice's Mini")
    st, j = acc(alice, "POST /api/cars/share", {"vehicle_id": "veh-mini", "email": "bob@example.com"})
    check(st == 404, "no sharing route any more")
    st, j = acc(bob, "POST /api/cars/rename", {"vehicle_id": "veh-mini", "name": "Mine"})
    check(st == 404, "bob can't rename alice's car")
    st, j = acc(alice, "GET /api/cars")
    check("shared_with_me" not in j and all("shared_with" not in c for c in j["cars"]), "My cars says nothing about sharing")

    # ---- public links
    st, j = acc(alice, "GET /api/link")
    check(st == 200 and j["on"] is False and j["allowed"] is True, "no public link to start with; alice may make one (Tracking)")
    st, j = acc(carol, "GET /api/link")
    check(j["allowed"] is False, "carol (no Tracking) isn't offered one")
    st, j = acc(carol, "POST /api/link/new")
    check(st == 403 and "Tracking" in j["message"], "and can't make one: " + j["message"])
    st, j = acc(alice, "POST /api/link/new")
    url = j["url"]
    token = url.split("share=")[1]
    check(st == 200 and url.startswith("https://rally-tracker.co.uk/?share=") and len(token) >= 30, "alice makes a public link")
    st, j = pub(token, "vehicles", full=1)
    check(st == 402, "a public link never gets the Control Centre's data")
    st, j = pub(token, "vehicles", events_since=(now - 600) * 1000)
    check(st == 200 and [v["name"] for v in j["vehicles"]] == ["Micra K11", "Mini R56"] and "no_map" not in j,
          "the link shows alice's cars with Tracking (not the one without)")
    check(pub(token, "location", c="veh-dash")[0] == 404, "nor that one's position")
    # live video (1.34.0): a viewing pass for whoever may see the car
    keep = (st, j)
    st, j = pub(token, "video", c="veh-mini")
    check(st == 503, "no video secrets yet: not set up (%s)" % st)
    ddb.put_item(TableName="RallySettings", Item={"key": {"S": "video"}, "value": {"S": json.dumps({"key": VKEY, "hook": "cd" * 24})}})
    import hmac as _h, hashlib
    def good(j, car):
        t = j["url"].split("?t=")[1]
        c, exp, sig = t.rsplit(".", 2)
        return c == car and int(exp) > time.time() + 3600 and \
            sig == _h.new(bytes.fromhex(VKEY), ("view:%s:%s" % (car, exp)).encode(), hashlib.sha256).hexdigest()[:32]
    st, j = pub(token, "video", c="veh-mini")
    check(st == 200 and j["path"] == "car/veh-mini" and j["url"].startswith("/car/veh-mini/whep?t=") and good(j, "veh-mini"),
          "the public link gets a pass for a car with the Camera service: %s" % j)
    st, j = pub(token, "video", c="veh-micra")
    check(st == 404 and "Camera" in j["message"], "not for a car without it")
    st, j = get(alice, "video", c="veh-mini")
    check(st == 200 and good(j, "veh-mini"), "the owner gets one")
    check([c["path"] for c in j["cams"]] == ["car/veh-mini", "car/veh-mini/2"] and j["cams"][1]["url"].startswith("/car/veh-mini/2/whep?t=")
          and j["cams"][1]["url"].split("?t=")[1] == j["url"].split("?t=")[1], "both cameras, one pass: %s" % j.get("cams"))
    st, j = get(bob, "video", c="veh-mini")
    check(st == 404, "someone else doesn't")
    st, j = keep
    check([e["code"] for e in j["events"]] == ["sos", "need_help"], "crew text messages are left out of public events")
    m = [v for v in j["vehicles"] if v["vehicle_id"] == "veh-mini"][0]
    st, j = pub(token, "history", c="veh-mini", s=now - 7300, f=now)
    check(st == 200 and j["Count"] == 17 and not any("Lunch" in json.dumps(i) for i in j["Items"]) and any("sos" in json.dumps(i) for i in j["Items"]),
          "public history: text messages gone, the SOS kept")
    st, j = pub(token, "location", c="veh-bob")
    check(st == 404, "the link can't reach bob's car")
    st, j = pub("not-a-real-token", "vehicles")
    check(st == 404 and "link" in j["message"], "a wrong link: 404")
    st, j = acc(alice, "POST /api/link/new")
    check(st == 200 and pub(token, "vehicles")[0] == 404 and pub(j["url"].split("share=")[1], "vehicles")[0] == 200,
          "a new link works, and the old one stops")
    token = j["url"].split("share=")[1]
    acc(alice, "POST /api/link/off")
    check(pub(token, "vehicles")[0] == 404, "switched off: the link stops working")
    st, j = acc(alice, "POST /api/link/new")
    token = j["url"].split("share=")[1]
    A._mfa_cache["boss"] = (True, time.time() + 999)
    st, j = acc(boss, "POST /api/admin/accounts/suspend", {"sub": "alice"})
    check(pub(token, "vehicles")[0] == 404, "suspending alice switches her link off")
    # the store keeps only a hash of the link
    check(token not in json.dumps(ddb.scan(TableName="RallyAccounts")["Items"]), "only the link's hash is stored")

shutil.rmtree(work)
print("FAILED %d" % fails if fails else "all passed")
sys.exit(1 if fails else 0)
