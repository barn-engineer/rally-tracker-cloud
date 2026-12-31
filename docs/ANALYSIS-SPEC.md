# RallyDash Analysis: specification

**For:** Claude Code, working on `rallydash-cloud` (most of the work) and `rallydash-android` (small changes).
**Owner:** Mike. Read both `CLAUDE.md` files first. Their rules apply: a new version and changelog entry for every
change, one change at a time, cloud first when both sides change, and ask before deploying or publishing.
**Status:** written 25 Dec 2026; the owner's decisions added 26 Dec 2026 (section 7). The recording side (section 3) is
built, in Android 2.20.0. **The cloud side waits for a real drive recorded by the app**: most of it depends on limits
that have to come from real logs. Items marked **(owner)** below are answered in section 7, unless it says otherwise.

Start a session with both repositories:

```powershell
cd C:\Users\mike\code\rallydash-cloud
claude --add-dir ..\rallydash-android
```

This is the only copy: specs that cover both projects live here, in rallydash-cloud.

---

## 1. What we're building

After a stage, the crew opens Rally Tracker and sees **what happened, and what to try next time**:

1. **Stage analysis page.** Traces against distance (speed, rpm, throttle, AFR, g), a map with a linked cursor
   whose line is coloured by any channel, a g-g diagram, histograms, and a summary per stage.
2. **Run comparison.** The same road driven twice, for example two loops, last year, or recce against stage. The
   runs are lined up by distance along the route, with a time-gained/lost trace.
3. **Road and car map.** Roughness, jumps (with airtime and landing g), and hard landings, coloured on the map.
4. **Findings.** A rules engine that turns patterns into findings about driving technique and setup, each one with
   its evidence (where on the stage, which traces) and a suggestion to try.
5. **Setup log.** What the car's setup was for each event or test, so the effect of a change can be measured
   (the "test loop").
6. **Debrief (optional, later).** A short written debrief made from the findings by Claude via the API.

Positioning: a data logger shows you the traces; RallyDash also tells you what they mean.

## 2. What already exists (checked in the code at Android 2.17.0 / cloud 1.44.0)

Build on these; don't duplicate them.

- **Motion log:** `Motion.java` writes every sample (`motion_hz`, default 100, range 10–200) to
  `motion-<run>.csv`. Columns: `time,t_ms,ax,ay,az,gx_dps,gy_dps,gz_dps,long_g,lat_g,vert_g,roll_dps,pitch_dps,yaw_dps`.
  Car axes once calibrated: long_g + accelerating / − braking, lat_g + left-hand bend, vert_g 1.0 at rest,
  yaw + turning left. Calibration happens automatically (`motion_auto`): levels when stopped, learns forward from
  GPS. Motion pauses while the phone is handled or has moved in its holder (`mounted`).
- **Engine log:** `pidash-<run>.csv` with `DataLogger.COLS` (rpm, map_kpa, tps_pct, afr, afr_target, ego_corr_pct,
  ve_pct, pw1_ms, inj_duty_pct, advance_deg, dwell_ms, clt_c, iat_c, battery_v, baro_kpa, …, gear, vss, oil_pressure,
  fuel_pressure, fuel_temp_c), plus `OBD_COLS` for an OBD car.
- **GPS log:** `gps-<run>.csv`: `time,t_ms,gps_ms,lat,long,speed_mph,course,alt,sats,hdop,used`.
- Every row has `t_ms` (UTC milliseconds), so the three logs line up.
- **Upload:** `Uploader.java` sends gzip parts to S3 within a minute or two of a connection:
  `rallydash/<thing>/<run>/engine-0001.csv.gz`, `gps-0001.csv.gz`, `motion-0001.csv.gz`, … in bucket
  `rallydash-logs-<account>`, using the IoT credentials provider (role alias `rallydash-logs`). The parts of a file,
  joined in order, make the whole CSV (gzip parts can be concatenated).
- **Live events:** `MotionEvents.java` already finds brake, corner, jump, impact, spin, stop, possible_off,
  resumed, crew_ok and session_end, and sends them in the tracking message. `control.js` shows them in the
  Control Centre. Reuse its thresholds and definitions so live and after-the-stage numbers agree.
- **Stage state:** the controller knows the trip's stage (`Engine.java`: name, state, elapsed_s, len_m), but it
  is **not written to the logs**. See A1.
- **Recce:** `Recce.java` exists (the pacenote recce mode). Keep it in mind for run comparison: a recce run is
  just another run of the same road.
- **Replay:** the tracker has recorded sessions and replay (`sessions.js`). The analysis page should link to and
  from replay at the same time.

**Constraints that still apply:**
- Customer data must **not** be visible to the admin.
- Cars can't move between accounts.
- No secrets in the repository.
- `clear-test-data` keeps car "1" and touches only `veh-*`.

## 3. Android changes (rallydash-android, 2.20.0: built)

A1 and A2 are done. A3 needs the owner's phone. The cloud side must still work without them (see C2, stage detection
from GPS).

As built: `t_ms` in the stage log is on the phone's clock, as in the other logs, and is when the thing happened. A stage
armed before the run began, or already running when a new run begins, is written at the start of the new run's log, so
a start can be earlier than the run's first row, and the same start can be in two runs.

- **A1. Stage marks in the logs.** Write `stage-<run>.csv` alongside the other logs. One row per change of stage
  state: `time,t_ms,event,stage_name,len_m,elapsed_s,dist_m`. `event` is one of: armed, start, finish, cleared,
  edited. Upload it as kind `stage` (`stage-0001.csv.gz`), which needs `Uploader` to recognise it. This is a
  contract change: note it in both changelogs and both `CLAUDE.md` "where this meets" sections.
- **A2. Mounted flag in the motion log.** Add a `mounted` column (1/0) at the end of `motion-<run>.csv`. Analysis
  must ignore samples where it's 0. Older logs without the column count as mounted. Change `Motion.HEAD` in step
  with the cloud parser.
- **A3. Check the rates on a real device.** Log what `motion_hz` actually delivers on the owner's controller phone
  (`rateHz` in Motion's status). If a phone gives much less than 100, say so. Don't raise the default above
  100 without asking the owner (file size and battery).
- Tests in `devtest`: the new file's header and rows, and `Uploader` kind detection for `stage-`.

## 4. Cloud changes (rallydash-cloud)

Two things in today's code to allow for:
- Give the analysis its own schedule: the accounts function treats every scheduled event as "charge the renewals".
- Cancelling: ending Tracking stops Data logging, but wouldn't reach Analysis, which is one step further on.

### C1. Processing pipeline

- **A new Lambda, `rallydash-analysis`**, in Python 3.12, standard library only if possible (as the existing
  Lambdas are). A stage of about 10 minutes at 100 Hz is about 60,000 motion rows, which plain Python handles in a
  few seconds. If it proves too slow, ask the owner before adding numpy (a Lambda layer).
- **Trigger:**
  - An S3 ObjectCreated notification on `rallydash/` marks the run as changed (cheap).
  - An EventBridge schedule every 5 minutes processes runs that haven't changed for 10 minutes.
  - A run that gets more parts later (it uploaded when signal came back) is processed again.
  - Processing must be idempotent.
- **Steps for a run:**
  1. Join the parts of each kind and parse them. Tolerate truncated last parts and missing columns (old app versions).
  2. Line up the logs by `t_ms`, and resample to a common 50 Hz time base for traces. Keep the 100 Hz motion data
     for jumps, landings, impacts and roughness.
  3. Compute distance along the route from GPS. Where GPS is weak (hdop high, or `used`=0), smooth speed with
     long_g (a simple complementary filter), and say so in the output.
  4. Split into stages (C2).
  5. Compute per-stage metrics (C3) and events (reusing `MotionEvents`' definitions).
  6. Write the results (C4).
- **Output:** private keys under `analysis/<thing>/<run>/` in the logs bucket, deleted
  after 1 year (keep the bucket's other rules):
  - `run.json`: the run's summary and list of stages.
  - `stage-<n>.json`: the detailed data for one stage, with traces decimated for the browser (about 10 Hz along
    distance) and full-rate windows around events.
  - `findings.json`: the rules engine's output (C6).
- **Permissions:** read `rallydash/*` and write `analysis/*` only.
- **Tests:** moto tests in the style of `track/test_track.py`. Synthetic runs come from the Android `SimDrive`
  (or a Python equivalent) plus at least one real log from the owner (ask for one; keep it out of git, in a
  `scratch/` folder that git ignores).

### C2. Finding the stages

1. **If `stage-<run>.csv` exists (A1):** use the start and finish marks.
2. **Otherwise (older apps), from GPS:** a stage starts when the car moves off after being stopped for 20 s or
   more, and ends when it slows to a stop after a sustained competitive section (thresholds to be set from real
   logs). Label these "Stage (detected)".
3. **The owner can rename stages, merge them, split them, or mark a segment as "not a stage"** on the page.
   Store these edits in DynamoDB (a new table, `RallyAnalysis`) so
   reprocessing keeps them.

### C3. Metrics for each stage

- Distance, time, average and top speed.
- Time at full throttle (tps ≥ 95 %).
- Time braking, coasting (no throttle, no braking g) and cornering.
- Peak and 95th percentile of braking, cornering and acceleration g.
- Count and length of jumps, with peak landing g.
- A roughness index: the RMS of vert_g after a high-pass filter at about 2 Hz, for every 50 m.
- Rpm histogram by gear, and the share of time inside the power band **(owner sets the band per car)**.
- At full throttle: minimum, mean and maximum AFR, with the time against target.
- Peak coolant and IAT, and minimum battery voltage.
- Possible engine faults: AFR at full throttle running lean while rpm stalls, plus the misfire signature seen on
  car 1 at Preston (see §8).

### C4. API and access

- New routes in `accounts/api.py` (or a new module, `analysis.py`):
  - `GET /api/analysis/runs?car=…`
  - `GET /api/analysis/run?car=…&run=…`
  - `GET /api/analysis/stage?…`: returns a **pre-signed URL** to the stage JSON, not the data itself.
  - `POST /api/analysis/stage-edit`
  - the setup routes (C7).
- **Access: only the account that owns the car.** No sharing for now, and nothing on the public link; keep the check in
  one function so that sharing can be added. **The admin gets no access to analysis data**: the same rule as tracking data. Write a
  test that proves the admin is refused.
- It's a new paid service for each car, which needs Data logging. The owner sets the price. Don't put it on sale until
  the page works on real data.

### C5. The analysis page

- `tracker/app/stages.html` (`analysis.html` is the marketing page, since 1.47.0) with its own `js/analysis.js`, styled like the rest of the tracker (`css/dash.css`).
  Add links from the Control Centre, the map's car panel and replay.
- **Layout:**
  1. Run and stage picker.
  2. Summary tiles (time, average speed, top speed, full throttle %, peak g, jumps).
  3. A map whose line is coloured by a chosen channel: speed, throttle, long_g, lat_g or roughness.
  4. Stacked traces against distance: speed, rpm, throttle with brake g, AFR with target, lat_g. A shared cursor
     links the traces and the map in both directions.
  5. A g-g diagram. Points coloured by speed; the 95 % envelope drawn; click a point to jump the cursor there.
  6. Histograms (rpm by gear, throttle, AFR at full throttle).
  7. The findings list (C6). Clicking a finding moves the cursor and highlights the stretch.
- **Comparison mode:** choose a second run of the same road. Project both onto the reference run's line
  to get distance along the route, then draw both traces and a delta-time trace (+ time lost / − time gained).
  Offer runs whose GPS lines overlap by 80 % or more. A reversed stage isn't the same road for comparison; say so
  rather than compare it.
- **Phones:** traces stack vertically and the map collapses; it must work on a phone at the service halt.
- Draw with canvas or SVG, without heavy chart libraries. If one is needed, ask the owner. Load it from
  cdnjs/jsdelivr and pin the version.
- Check the page in a headless browser with the API faked, as the other pages are.

### C6. Rules engine: findings

`accounts/analysis_rules.py` (or inside the analysis Lambda). Each rule is a function over the stage data that
returns zero or more findings:

```json
{"rule": "coasting", "kind": "driving", "stage": 3, "from_m": 4120, "to_m": 4390,
 "metric": {"coast_s": 2.4}, "evidence": ["tps_pct", "long_g"],
 "title": "Coasting before the junction", "suggest": "Brake later and firmer, or stay on the throttle longer.",
 "confidence": "medium"}
```

**Starting rules.** The thresholds are starting points: put them in one table and tune them from real logs.

| Rule | Kind | Detects | Suggestion (wording to keep) |
|---|---|---|---|
| `square_braking` | driving | Braking g drops to ~0 before lat_g rises (the g-g shape at corner entries), on 3 or more corners | Try carrying some brake into the turn-in (trail braking). |
| `late_short_brake` | driving | Peak braking g high and duration short, compared with the stage median | Brake a little earlier and less hard; smoother on gravel. |
| `coasting` | driving | tps < 5 % and \|long_g\| < 0.1 for 1.5 s or more above 30 mph | Brake later, or commit to the throttle earlier. |
| `mid_corner_lift` | driving | Throttle off then back on while \|lat_g\| stays high | Entry speed was too high: slower in, faster out. |
| `exit_wheelspin` | driving / setup | Rpm rising faster than GPS speed allows in that gear, with long_g low | Feed the throttle in; or look at the diff or gearing. |
| `slow_corner` | driving | Corner peak lat_g well below similar corners on the same stage | Check the pacenote and line for this corner. |
| `harsh_ride` | setup | High roughness index with low speed through rough sections, compared with the car's other runs | Dampers may be too stiff for this surface; try softer bump or lower tyre pressures. |
| `float` | setup | vert_g keeps oscillating for more than 2 cycles after a bump | Not enough rebound damping. |
| `bottoming` | setup | Landing or compression spikes over the threshold, repeated | Not enough ride height or bump travel, or springs too soft. |
| `understeer` | setup | yaw rate ÷ speed lower than lat_g ÷ speed² predicts at corner entry (no steering sensor, so confidence low) | Front grip: front damping or roll stiffness, pressures, toe. |
| `rpm_band` | setup | Much time below or above the power band in a gear | Gearing for this kind of stage. |
| `afr_lean_wot` | engine | AFR leaner than target by more than 0.7 at full throttle for 2 s | Check fuelling, then look for a misfire (see §8). |
| `engine_temp` | engine | Coolant over the owner's limit, or rising stage on stage | Cooling check. |

**Wording rules** (put them in the code as a comment, and test them):
- Talk about **technique and setup**, never "go faster here". Never suggest more speed where the data shows the
  road was rough, a jump or a crest, or where the crew pressed a warning.
- When two causes look the same in the data (soft tyres or soft dampers; caution or a bad pacenote), give both
  with `confidence: low`.
- Every finding needs evidence the page can show. A rule that can't point to a stretch of road doesn't ship.
- Label findings as suggestions to try, not instructions.

### C7. Setup log and test loop (with C6)

- A **"Car setup"** page on the account site (`manage.html` area) for each car. Each entry has a date it applies
  from and holds:
  - dampers (bump and rebound clicks, front and rear), springs, ride height;
  - tyres (make, compound) and pressures (cold);
  - diff;
  - gearing (final drive, gear set);
  - ECU map name or version;
  - notes.
  Older entries are kept, never overwritten.
- A run is linked to the setup entry in force at its start time.
- **Test loop:** when two runs of the same road have different setups, the comparison shows what changed in the
  setup next to what changed in the data (roughness, landing g, corner g, time).

### C8. Debrief by Claude (optional, later, **(owner)**)

- Opt-in per account. The input is `run.json`, `findings.json` and the setup entry, **never raw logs**. The output
  is three things to try at the next event, each citing its finding.
- The API key lives in AWS Secrets Manager; it's never in the repository and never shown in chat.
- The owner sets a monthly spend cap. Cache the result per run: make it once, not on every page view.
- The page says it was written by AI from the findings.
- The model and cost per debrief are for the owner to approve before this is built.

## 5. Later (not in this spec's versions)

- **Video sync:** depends on the camera recordings in S3 (the existing next job). Link the analysis cursor to the
  video position via GPS time.
- **Weather** for each stage from a historical weather API.
- **Official times:** import the results so the summary shows time allowed, lateness and the class position.
- **Engine vibration:** an experiment to detect a misfire from motion data at 100–200 Hz (an engine-order
  analysis). Research only; don't claim it in marketing.
- **Pacenote corner grading** from radius = v² ÷ lat_g, or turn rate ÷ speed, for the pacenote generator idea.

## 6. Versions and order

| Version | Repository | Content |
|---|---|---|
| 2.20.0 | android | A1 stage marks, A2 mounted column, tests (A3 is a device check). **Built** |
| 1.47.0 | cloud | This spec brought up to date, and the "Coming soon" marketing pages. **Built** |
| - | - | *Wait for a real drive recorded by the app* |
| 1.49.0 | cloud | A trial page for the admin: bends, rough road and two runs compared, worked out in the browser from downloaded files. **Built.** Its sums (`accounts/site/analysis-sums.js`) are the start of C3 and the comparison |
| next free | cloud | C1 pipeline, C2 stages, C3 metrics, C4 API (read-only), tests |
| next free | cloud | C5 analysis page (single run) |
| next free | cloud | C6 rules engine and C7 setup log |
| next free | cloud | Comparison mode |
| next free | cloud | C8 debrief (if the owner approves) |

Each version:
- gets a changelog entry with its `Deploy:` line;
- is tested;
- is committed and pushed;
- is deployed by the owner (`deploy.ps1`, `publish-apks.ps1`).

If a version proves too big, split it and use the next version number. Never reuse a number.

## 7. The owner's decisions (26 Dec 2026)

1. **Plan:** a new paid service for each car, which needs Data logging. Its price is still to be set. Whether the
   debrief costs extra is to be decided later.
2. **Results:** in the logs bucket under `analysis/`, deleted after 1 year. They can be made again from the raw logs.
3. **Stage edits and setup entries:** a new table, `RallyAnalysis`. These are kept.
4. **The Micra's limits:** coolant 105 °C for the warning rule. The power band isn't set, so leave that figure out until
   it is.
5. **A real log:** none for some time. The Preston data is from car 1, recorded by the Raspberry Pi and not the app (see
   section 8). The car 51 and car 57 pictures on the home page are drawn from real tracking data.
6. **Sharing:** the car's owner only, for now.

## 8. Reference: car 1 at Preston (Dec 2026)

Recorded by the Raspberry Pi set-up, not the app. The Pi didn't upload log files: it sent each GPS fix, with the raw
engine reply, to the tracker, so the run should be in the tracker's table under car 1 (not checked yet). It had **no
motion sensors**, so it can help with distance, speed, finding stages and the misfire, but not with g-forces, jumps or
roughness.

What was seen:
- A sudden misfire on cylinder 3 at about 00:40.
- The "lean" AFR readings after that were a **symptom** of the misfire, not its cause.
- Before it, the full-throttle AFR was 12.6–13.4 against a 13.6 target.
- `afr_lean_wot` must not blame the fuelling when rpm and pull show a misfire. The finding should say
  "possible misfire" and point to the start of the change.
