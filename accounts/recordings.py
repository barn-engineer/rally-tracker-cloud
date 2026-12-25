"""Camera recordings in S3 (1.45.0).

The camera phone records to itself, and sends each finished file when it's on the Wi-Fi its owner chose. It holds no
AWS keys. It asks here for a link that can write one file and nothing else:

  POST /api/video/upload   {"car", "key", "camera": 1 or 2, "start_ms", "size", "md5": base64}
    {"url", "headers", "name"}   PUT the file there, with those headers, within the hour
    {"have": true, "name"}       it's here already (an answer that got lost, say): nothing to send

The key is the car's own, made from the same secret as its live video password, but a different one, so neither can
be used as the other. The car learns it from its car file (car.json > video > upload), and the controller passes it to
its paired cameras. The link is good only for a file of exactly that size and MD5, so S3 refuses a damaged one.

Files: video/<car>/<yyyymmdd>/cam<1 or 2>-<yyyymmdd-hhmmss>Z.mp4 in the log bucket, times in UTC. After 90 days a
rule on the bucket (setup-accounts.ps1) moves them to Glacier Instant Retrieval, where they still play at once.

For the car's owner, signed in: the list, a link to play or download one, and delete. Nobody else: not the holders of
a public link, and not the admin, who sees sizes only.
"""
import base64
import binascii
import hmac
import json
import re
import time

import api as A
import billing as B
import video as V

PREFIX = "video/%s/"
MAX_BYTES = 5 * 1024 ** 3        # the most S3 takes in one PUT
LINK_S = 3600
LIST_MAX = 2000                  # the newest this many are listed; the totals count them all
NAME = re.compile(r"(\d{8})/cam([12])-(\d{8}-\d{6})Z(?:-\d)?\.mp4")


def upload_key(vid, key=None):
    return V._mac(key or V.settings()["key"], "upload:" + vid)[:32]


def car_upload(vid):
    """What goes in the car's file: where its cameras ask, and the car's key."""
    return {"url": A.SITE.rstrip("/") + "/api/video/upload", "key": upload_key(vid)}


def _objects(prefix):
    kw = {"Bucket": A.LOG_BUCKET, "Prefix": prefix}
    while True:
        r = A.s3.list_objects_v2(**kw)
        yield from r.get("Contents", [])
        if not r.get("IsTruncated"):
            return
        kw["ContinuationToken"] = r["NextContinuationToken"]


# ------------------------------------------------------------------ from the camera
def _whole(v, lo, hi, what):
    if isinstance(v, bool) or not isinstance(v, int) or not lo <= v <= hi:
        raise A.Refused(400, "Bad " + what)
    return v


def upload(body):
    vid, key = str(body.get("car") or ""), str(body.get("key") or "")
    v = V.settings(create=False)
    # the same answer for a wrong key and for no such car: it says nothing about which cars there are
    if not v or not vid or not hmac.compare_digest(key.encode(), upload_key(vid, v["key"]).encode()):
        raise A.Refused(403, "This camera isn't known: pair it with the car's controller again")
    if not V.camera_on(vid):
        raise A.Refused(402, "This car hasn't got the Camera service")
    if not A.LOG_BUCKET:
        raise A.Refused(503, "Recordings aren't set up yet")
    cam = _whole(body.get("camera"), 1, 2, "camera")
    size = _whole(body.get("size"), 1, MAX_BYTES, "size")
    start = _whole(body.get("start_ms"), 0, int((time.time() + 86400) * 1000), "start time") // 1000
    md5 = str(body.get("md5") or "")
    try:
        raw = base64.b64decode(md5, validate=True)
    except (binascii.Error, ValueError):
        raw = b""
    if len(raw) != 16:
        raise A.Refused(400, "Bad MD5")
    t = time.gmtime(start)
    stem = "%s/cam%d-%sZ" % (time.strftime("%Y%m%d", t), cam, time.strftime("%Y%m%d-%H%M%S", t))
    have = {o["Key"]: o["ETag"].strip('"') for o in _objects(PREFIX % vid + stem)}
    if raw.hex() in have.values():
        return {"have": True, "name": stem}
    # a different file from the same second (both phones set to camera 1, or a phone with its clock wrong): kept
    # beside the first, never over it
    for n in range(1, 10):
        name = stem + ("" if n == 1 else "-%d" % n) + ".mp4"
        if PREFIX % vid + name not in have:
            break
    else:
        raise A.Refused(409, "Too many recordings with the same start time: check the camera phone's clock")
    url = B.s3v.generate_presigned_url("put_object", ExpiresIn=LINK_S, Params={
        "Bucket": A.LOG_BUCKET, "Key": PREFIX % vid + name, "ContentType": "video/mp4", "ContentLength": size, "ContentMD5": md5})
    return {"url": url, "name": name, "headers": {"Content-Type": "video/mp4", "Content-MD5": md5}}


def upload_hook(event):
    """POST /api/video/upload: no sign-in, the car's key is checked."""
    try:
        raw = event.get("body") or "{}"
        if event.get("isBase64Encoded"):
            raw = base64.b64decode(raw).decode()
        if len(raw) > 2048:
            raise A.Refused(413, "Too big")
        body = json.loads(raw)
        if not isinstance(body, dict):
            raise A.Refused(400, "Bad request")
        return A.reply(200, upload(body))
    except A.Refused as e:
        return A.reply(e.status, {"message": e.message})
    except (ValueError, TypeError):
        return A.reply(400, {"message": "Bad request"})
    except Exception as e:      # noqa: BLE001 - the details go to the log, not the caller
        print("error on video upload:", repr(e))
        return A.reply(500, {"message": "Something went wrong on the server"})


# ------------------------------------------------------------------ for the car's owner
def _own(who, body):
    A.must_be_approved(who)
    vid = str(body.get("vehicle_id") or "")
    A.own_car(who, vid)
    return vid


def _name(body):
    name = str(body.get("name") or "")
    if not NAME.fullmatch(name):
        raise A.Refused(400, "No such recording")
    return name


def listing(who, body):
    """The car's recordings, newest first. Kept viewable after the Camera service ends: they're the owner's."""
    vid = _own(who, body)
    pre, out, total = PREFIX % vid, [], 0
    for o in _objects(pre):
        m = NAME.fullmatch(o["Key"][len(pre):])
        if not m:
            continue
        total += o["Size"]
        out.append({"name": m.group(0), "camera": int(m.group(2)), "bytes": o["Size"], "start": "%s-%s-%sT%s:%s:%sZ" % (
            m.group(3)[:4], m.group(3)[4:6], m.group(3)[6:8], m.group(3)[9:11], m.group(3)[11:13], m.group(3)[13:15])})
    out.sort(key=lambda r: (r["start"], r["camera"], r["name"]), reverse=True)
    return {"recordings": out[:LIST_MAX], "count": len(out), "bytes": total}


def link(who, body):
    """A link to one recording, for an hour: to play in the page, or to download."""
    vid, name = _own(who, body), _name(body)
    p = {"Bucket": A.LOG_BUCKET, "Key": PREFIX % vid + name, "ResponseContentType": "video/mp4"}
    if body.get("download"):
        p["ResponseContentDisposition"] = 'attachment; filename="%s"' % name.rsplit("/", 1)[1]
    return {"url": B.s3v.generate_presigned_url("get_object", ExpiresIn=LINK_S, Params=p), "expires_in": LINK_S}


def delete(who, body):
    vid, name = _own(who, body), _name(body)
    A.s3.delete_object(Bucket=A.LOG_BUCKET, Key=PREFIX % vid + name)
    return {"message": "Deleted"}


ROUTES = {"POST /api/recordings": listing, "POST /api/recordings/link": link, "POST /api/recordings/delete": delete}
