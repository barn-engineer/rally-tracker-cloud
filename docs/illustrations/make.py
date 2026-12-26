"""Draws the stage analysis illustrations for the marketing pages, from a made-up stage (no real car's data).

  python docs/illustrations/make.py <folder for the html files>

It writes one html page per picture; a headless browser takes the picture (see README.md here). Replace them with
real screenshots once the analysis page exists.
"""
import math
import os
import random
import sys

random.seed(51)
HERE = os.path.dirname(os.path.abspath(__file__))
FONTS = "file:///" + os.path.join(HERE, "..", "..", "tracker", "app", "fonts").replace("\\", "/")
BG, INK, SOFT, MUTED, RULE = "#0f0b06", "#fff4dc", "#d9cbb0", "#a8977a", "#33270f"
AMBER, BLUE = "#c98500", "#3987e5"
G, DS, LENGTH = 9.81, 5, 8200
N = LENGTH // DS + 1
# corners: where, how long (m), how far round (degrees, + left)
CORNERS = [(350, 90, 70), (800, 60, -85), (1250, 160, -50), (1700, 50, 95), (2150, 120, -60), (2650, 60, -100),
           (3050, 200, 65), (3600, 80, 60), (4200, 40, -95), (4700, 150, -55), (5150, 70, 80), (6000, 60, 75),
           (6750, 130, -80), (7250, 50, -70), (7700, 120, 60)]
# jumps: where, seconds in the air, landing g, and where its label goes (clear of the road)
JUMPS = [(1480, .3, 2.1, 60, -66, "end"), (3380, .4, 2.6, -26, 24, "end"), (5700, .7, 4.1, -26, 14, "end"), (6380, .5, 3.4, 0, 48, "start")]


def drive(grip=.72, brake=.75, power=1.0, coast=True):
    """Speed (m/s) and g along the stage: as fast as the corners, the brakes and the engine allow."""
    k = [0.0] * N
    for at, ln, deg in CORNERS:
        for i in range(N):
            x = (i * DS - at) / ln
            if 0 <= x <= 1:
                k[i] = math.radians(deg) / ln * (1 - math.cos(2 * math.pi * x))
    v = [min(42, math.sqrt(grip * G / max(abs(c), 1e-4))) for c in k]
    v[0] = 3
    for i in range(1, N):
        a = min(4.2, 95 * power / max(v[i - 1], 5)) - .004 * v[i - 1] ** 2 * .5
        v[i] = min(v[i], math.sqrt(max(9, v[i - 1] ** 2 + 2 * a * DS)))
    for i in range(N - 2, -1, -1):
        b = brake * G * (.55 if coast and 4080 <= i * DS < 4150 else 1)
        v[i] = min(v[i], math.sqrt(v[i + 1] ** 2 + 2 * b * DS))
    lon = [(v[min(i + 1, N - 1)] ** 2 - v[max(i - 1, 0)] ** 2) / (4 * DS * G) for i in range(N)]
    lat = [v[i] ** 2 * k[i] / G for i in range(N)]
    return k, smooth(v, 2), smooth(lon, 2), smooth(lat, 2)


def smooth(a, n):
    return [sum(a[max(0, i - n):i + n + 1]) / len(a[max(0, i - n):i + n + 1]) for i in range(len(a))]


def path(k):
    x = y = 0
    h, out = math.radians(20), []
    for c in k:
        out.append((x, y))
        h += c * DS
        x += math.cos(h) * DS
        y -= math.sin(h) * DS
    return out


def fit(pts, x, y, w, h):
    xs, ys = [p[0] for p in pts], [p[1] for p in pts]
    s = min(w / (max(xs) - min(xs)), h / (max(ys) - min(ys)))
    ox, oy = x + (w - s * (max(xs) - min(xs))) / 2, y + (h - s * (max(ys) - min(ys))) / 2
    return [(ox + (a - min(xs)) * s, oy + (b - min(ys)) * s) for a, b in pts]


def ramp(t):
    """One hue, dark to light: low to high."""
    a, b = (92, 56, 8), (255, 214, 120)
    t = max(0, min(1, t))
    return "#%02x%02x%02x" % tuple(round(p + (q - p) * t) for p, q in zip(a, b))


def text(x, y, s, size=20, fill=SOFT, anchor="start", weight=500):
    # a dark edge, so that it can still be read over a line or dots
    return ('<text x="%.1f" y="%.1f" font-size="%d" fill="%s" text-anchor="%s" font-weight="%d" stroke="%s" stroke-width="5"'
            ' stroke-linejoin="round" paint-order="stroke">%s</text>') % (x, y, size, fill, anchor, weight, BG, s)


def line(pts, stroke, w=2.5, extra=""):
    return '<polyline points="%s" fill="none" stroke="%s" stroke-width="%.1f" stroke-linejoin="round" stroke-linecap="round" %s/>' % (
        " ".join("%.1f,%.1f" % p for p in pts), stroke, w, extra)


def coloured(pts, vals, w=9):
    step = 4
    return "".join(line(pts[i:i + step + 1], ramp(vals[i]), w) for i in range(0, len(pts) - 1, step))


def scale(x, y, w, lo, hi, label):
    g = "".join('<rect x="%.1f" y="%.1f" width="%.1f" height="10" fill="%s"/>' % (x + i * w / 40, y, w / 40 + .5, ramp(i / 39)) for i in range(40))
    return text(x, y - 12, label, 19) + g + text(x, y + 32, lo, 18, MUTED) + text(x + w, y + 32, hi, 18, MUTED, "end")


def ends(pts):
    out = ""
    for (px, py), s, dx, dy in ((pts[0], "Start", -14, -20), (pts[-1], "Finish", 16, 7)):
        out += '<circle cx="%.1f" cy="%.1f" r="8" fill="%s" stroke="%s" stroke-width="3"/>' % (px, py, INK, BG) + text(px + dx, py + dy, s, 20, INK, weight=600)
    return out


def page(name, w, h, title, body):
    svg = '<svg xmlns="http://www.w3.org/2000/svg" width="%d" height="%d" font-family="BC">' % (w, h)
    svg += '<rect width="100%%" height="100%%" fill="%s"/>' % BG + text(40, 56, title, 32, INK, weight=600)
    svg += text(w - 40, 54, "Illustration: made-up data", 20, MUTED, "end") + body + "</svg>"
    html = ("<!doctype html><meta charset=utf-8><style>@font-face{font-family:BC;font-weight:500;src:url(%s/barlow-condensed-latin-500-normal.woff2)}"
            "@font-face{font-family:BC;font-weight:600;src:url(%s/barlow-condensed-latin-600-normal.woff2)}body{margin:0;background:%s}svg{display:block}</style>%s") % (FONTS, FONTS, BG, svg)
    with open(os.path.join(sys.argv[1], name + ".html"), "w", encoding="utf-8") as f:
        f.write(html)


k, v, lon, lat = drive()
mph = [a * 2.23694 for a in v]
thr = [0 if a < -.04 else 100 if a > .06 else 45 for a in lon]
for i in range(N):
    m = i * DS
    if 4080 <= m < 4150:
        thr[i] = 0
    if 6790 <= m < 6830:
        thr[i] = 5
thr = smooth(thr, 3)
rpm, gear = [], 1
for a in mph:
    tops = [0, 24, 42, 60, 80, 200]
    while gear < 5 and a > tops[gear]:
        gear += 1
    while gear > 1 and a < tops[gear - 1] * .8:
        gear -= 1
    rpm.append(max(2000, 6900 * a / [0, 25, 43, 62, 82, 104][gear]))
rpm = smooth(rpm, 1)
brk = [max(0, -a) for a in lon]


def traces():
    W, H, cur = 1600, 1000, 4100 // DS
    pts = fit(path(k), 60, 130, 560, 700)
    b = coloured(pts, [(a - 15) / 75 for a in mph]) + ends(pts)
    cx, cy = pts[cur]
    b += '<circle cx="%.1f" cy="%.1f" r="12" fill="none" stroke="%s" stroke-width="4"/>' % (cx, cy, INK) + text(cx - 12, cy - 26, "4.1 km", 22, INK, "middle", 600)
    b += scale(60, 920, 260, "15 mph", "90 mph", "Speed")
    x0, x1 = 740, 1550
    X = lambda i: x0 + (x1 - x0) * i / (N - 1)
    rows = [("Speed", "mph", mph, 0, 100, "%d"), ("Engine speed", "rpm", rpm, 0, 8000, "%d"),
            ("Throttle", "%", thr, 0, 100, "%d"), ("Braking", "g", brk, 0, 1, "%.2f")]
    top, rh = 120, 196
    for r, (n, u, d, lo, hi, f) in enumerate(rows):
        y0, y1 = top + r * rh + 34, top + r * rh + 164
        Y = lambda a: y1 - (y1 - y0) * (a - lo) / (hi - lo)
        for t in (lo, (lo + hi) / 2, hi):
            b += '<line x1="%d" x2="%d" y1="%.1f" y2="%.1f" stroke="%s"/>' % (x0, x1, Y(t), Y(t), RULE)
            b += text(x0 - 12, Y(t) + 6, "%g" % t, 18, MUTED, "end")
        b += text(x0, y0 - 14, "%s (%s)" % (n, u), 21, SOFT, weight=600)
        b += line([(X(i), Y(d[i])) for i in range(N)], "#ffb21a", 2.2)
        b += text(X(cur) + 10, y0 - 14, f % d[cur], 22, INK, weight=600)
        b += '<circle cx="%.1f" cy="%.1f" r="6" fill="%s" stroke="%s" stroke-width="2"/>' % (X(cur), Y(d[cur]), INK, BG)
    bot = top + 4 * rh - 32
    b += '<line x1="%.1f" x2="%.1f" y1="%d" y2="%d" stroke="%s" stroke-width="1.5" opacity=".75"/>' % (X(cur), X(cur), top + 6, bot, INK)
    for km in range(0, 9, 2):
        b += text(X(km * 1000 / DS), bot + 28, "%d km" % km, 18, MUTED, "middle")
    b += text(x0, bot + 66, "Distance along the stage. The line is the same place on every trace and on the map.", 20, MUTED)
    page("analysis-traces", W, H, "One stage, laid out by distance", b)


def gg():
    W, H, cx, cy, R = 1200, 900, 520, 480, 340        # R: 1 g
    b = ""
    for r in (.25, .5, .75, 1):
        b += '<circle cx="%d" cy="%d" r="%.1f" fill="none" stroke="%s"/>' % (cx, cy, r * R, RULE)
    b += '<line x1="%d" x2="%d" y1="%d" y2="%d" stroke="%s"/><line x1="%d" x2="%d" y1="%d" y2="%d" stroke="%s"/>' % (
        cx - R, cx + R, cy, cy, RULE, cx, cx, cy - R, cy + R, RULE)
    runs = [("First run", BLUE, .6, .62), ("Second run", AMBER, .74, .8)]
    for n, (name, c, gr, br) in enumerate(runs):
        _, _, lo, la = drive(gr, br, coast=False)
        P = []
        for i in range(0, N, 3):
            a, l = lo[i], la[i]
            if n and a < -.2 and abs(l) < .1:         # the second run brakes on into the corner
                l = random.choice((-1, 1)) * random.uniform(0, .5)
                a *= math.sqrt(max(.1, 1 - (l / .76) ** 2))
            P.append((l + random.gauss(0, .035), a + random.gauss(0, .035)))
        env = []
        for s in range(48):
            t = 2 * math.pi * s / 48
            d = sorted(math.hypot(*p) for p in P if abs(math.atan2(math.sin(math.atan2(p[1], p[0]) - t), math.cos(math.atan2(p[1], p[0]) - t))) < .3)
            env.append(d[int(.95 * (len(d) - 1))] if d else .1)
        env = [(env[i - 1] + env[i] + env[(i + 1) % 48]) / 3 for i in range(48)]
        b += "".join('<circle cx="%.1f" cy="%.1f" r="4" fill="%s" opacity=".5"/>' % (cx - p[0] * R, cy - p[1] * R, c) for p in P)
        e = [(cx - env[s] * math.cos(2 * math.pi * s / 48) * R, cy - env[s] * math.sin(2 * math.pi * s / 48) * R) for s in range(48)]
        b += line(e + e[:1], c, 3.5, 'stroke-dasharray="%s"' % ("12 9" if n == 0 else "none"))
        y = 200 + n * 44
        b += line([(930, y - 7), (985, y - 7)], c, 4, 'stroke-dasharray="%s"' % ("12 9" if n == 0 else "none")) + text(1000, y, name, 24, INK, weight=600)
    for i, s in enumerate(("Each dot is a moment on", "the stage. The outline is", "95% of the grip used in", "that direction.")):
        b += text(930, 310 + i * 28, s, 21)
    for r in (.25, .5, .75, 1):                       # to one side of the dots, and over them
        b += text(cx + 46, cy - math.sqrt((r * R) ** 2 - 46 ** 2) - 6, "%g g" % r, 18, SOFT)
    b += text(cx, cy - R - 32, "Accelerating", 22, SOFT, "middle", 600) + text(cx, cy + R + 36, "Braking", 22, SOFT, "middle", 600)
    b += text(cx - R - 14, cy + 7, "Left", 22, SOFT, "end", 600) + text(cx + R + 14, cy + 7, "Right", 22, SOFT, weight=600)
    page("analysis-gg", W, H, "Grip used: braking, cornering, accelerating", b)


def road():
    W, H = 1200, 900
    rough = []
    for i in range(N):
        m = i * DS
        rough.append(.15 + .75 * math.exp(-((m - 2500) / 330) ** 2) + .85 * math.exp(-((m - 5600) / 420) ** 2) + .4 * math.exp(-((m - 7300) / 250) ** 2)
                     + .07 * math.sin(m / 90) + random.uniform(-.05, .05))
    pts = fit(path(k), 90, 140, 900, 610)
    b = coloured(pts, smooth(rough, 6), 11) + ends(pts)
    for at, air, land, dx, dy, side in JUMPS:
        x, y = pts[at // DS]
        b += '<path d="M%.1f %.1f l13 22 h-26 z" fill="%s" stroke="%s" stroke-width="3"/>' % (x, y - 13, INK, BG)
        b += text(x + dx, y + dy, "%.1f s in the air" % air, 21, INK, side, 600) + text(x + dx, y + dy + 24, "%.1f g landing" % land, 20, SOFT, side)
    b += scale(60, 830, 260, "Smooth", "Rough", "How rough the road is")
    b += '<path d="M420 822 l12 20 h-24 z" fill="%s"/>' % INK + text(444, 841, "Jump", 21)
    page("analysis-road", W, H, "The road, measured by the car", b)


traces(), gg(), road()
