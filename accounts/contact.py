"""The Contact us form (1.42.0): POST /api/contact, no sign-in.

The message is checked, then emailed to RallyDash through SNS (CONTACT_TOPIC, set up by setup-accounts.ps1 with the
deploy's ContactEmail; ADMIN_TOPIC if there isn't one), with the sender's address first so it's easy to reply.

Against spam, without a puzzle for people:
  - a field people can't see ("website") that only bots fill in: such a message is "sent", and dropped;
  - the form must have been on screen a few seconds (its page says how long, "ms");
  - at most a few messages from one address in ten minutes, and a cap for the whole function each hour;
  - lengths are limited, and a message that is mostly links is refused.
"""
import json
import os
import re
import time
from datetime import datetime, timezone

import boto3
from botocore.exceptions import ClientError

REGION = os.environ.get("AWS_REGION", "eu-west-1")
TOPIC = os.environ.get("CONTACT_TOPIC", "") or os.environ.get("ADMIN_TOPIC", "")
sns = boto3.client("sns", region_name=REGION)

TOPICS = {
    "general": "A question",
    "buying": "Buying, or billing",
    "setup": "Help setting up",
    "control": "Rally control, or an event",
    "problem": "Something isn't working",
}
PER_IP, IP_WINDOW = 3, 600          # three messages from one address in ten minutes
PER_HOUR = 60                       # all of them, per running copy of the function
MIN_MS = 3000                       # people take more than three seconds to write a message
EMAIL = re.compile(r"^[^@\s<>\"]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,}$")

_seen = {}                          # source address -> times (this copy of the function only)
_hour = []


def reply(status, body):
    return {"statusCode": status, "headers": {"Content-Type": "application/json", "Cache-Control": "no-store"},
            "body": json.dumps(body)}


def clean(v, most):
    """One line of text: no control characters, the spaces tidied, at most `most` characters."""
    v = re.sub(r"[\x00-\x1f\x7f]+", " ", str(v or "")).strip()
    return re.sub(r"\s{2,}", " ", v)[:most]


def text(v, most):
    """The message itself: lines kept, other control characters taken out."""
    v = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", "", str(v or "")).replace("\r\n", "\n").replace("\r", "\n")
    return re.sub(r"\n{4,}", "\n\n\n", v).strip()[:most]


def limited(ip, now):
    global _hour
    _hour = [t for t in _hour if now - t < 3600]
    if len(_hour) >= PER_HOUR:
        return True
    times = [t for t in _seen.get(ip, []) if now - t < IP_WINDOW]
    _seen[ip] = times
    return len(times) >= PER_IP


def handle(event):
    try:
        raw = event.get("body") or ""
        if event.get("isBase64Encoded"):
            import base64
            raw = base64.b64decode(raw).decode()
        if len(raw) > 16384:
            return reply(413, {"ok": False, "message": "That's too long: please keep it under about 5,000 characters."})
        b = json.loads(raw or "{}")
        if not isinstance(b, dict):
            raise ValueError
    except (ValueError, TypeError, UnicodeDecodeError):
        return reply(400, {"ok": False, "message": "That didn't arrive properly: please try again."})

    ip = ((event.get("requestContext") or {}).get("http") or {}).get("sourceIp", "") or "unknown"
    now = time.time()
    # a bot filled in the field people can't see: say it's sent, and drop it
    if str(b.get("website") or "").strip():
        print("contact: dropped (trap field) from", ip)
        return reply(200, {"ok": True, "message": "Thanks: your message has been sent."})

    name, email = clean(b.get("name"), 100), clean(b.get("email"), 254)
    topic = b.get("topic") if b.get("topic") in TOPICS else "general"
    car, msg = clean(b.get("car"), 80), text(b.get("message"), 5000)
    bad = []
    if not name:
        bad.append("your name")
    if not EMAIL.match(email):
        bad.append("an email address we can reply to")
    if len(msg) < 10:
        bad.append("your message")
    if bad:
        return reply(400, {"ok": False, "message": "Please add " + " and ".join(bad) + "."})
    try:
        took = float(b.get("ms") or 0)
    except (TypeError, ValueError):
        took = 0
    if took < MIN_MS:
        return reply(400, {"ok": False, "message": "That was very quick: please check your message and send it again."})
    if len(re.findall(r"https?://|www\.", msg, re.I)) > 5:
        return reply(400, {"ok": False, "message": "Please send fewer links: describe it instead, and we'll ask if we need them."})
    if limited(ip, now):
        return reply(429, {"ok": False, "message": "Lots of messages from here just now: please wait a few minutes, or email us."})
    if not TOPIC:
        print("contact: no topic to send to (CONTACT_TOPIC / ADMIN_TOPIC)")
        return reply(503, {"ok": False, "message": "Messages can't be sent just now: please try again later."})

    when = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    subject = "RallyDash contact: %s, %s" % (TOPICS[topic], name)
    subject = re.sub(r"[^\x20-\x7e]", "?", subject)[:100]          # SNS subjects: one line of plain ASCII, 100 at most
    body = ("Reply to: %s\n\nFrom: %s <%s>\nAbout: %s\n%sSent: %s, from %s\n\n%s\n\n"
            "--\nSent from the Contact us page, https://rally-tracker.co.uk/contact.html. Reply to the address at the "
            "top: this email itself comes from AWS and can't be replied to.\n"
            % (email, name, email, TOPICS[topic], ("Car: %s\n" % car) if car else "", when, ip, msg))
    try:
        sns.publish(TopicArn=TOPIC, Subject=subject, Message=body)
    except ClientError as e:
        print("contact: not sent:", repr(e))
        return reply(502, {"ok": False, "message": "It couldn't be sent just now: please try again in a minute."})
    _seen.setdefault(ip, []).append(now)
    _hour.append(now)
    print("contact: sent (%s) from %s" % (topic, ip))
    return reply(200, {"ok": True, "message": "Thanks %s: your message has been sent. We'll reply to %s." % (name.split(" ")[0], email)})
