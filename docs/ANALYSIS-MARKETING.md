# RallyDash Analysis: marketing text

Written to match the existing rally-tracker.co.uk pages: the same voice, British spelling, and plain claims.
The images are **illustrations made from synthetic data**, drawn by `illustrations/make.py`. Replace them with real screenshots once the
analysis page exists.

> **Before it's live:** use the "Coming soon" lines, and don't describe a feature as available until it's
> deployed. 1.47.0 put a "Coming soon" version on the site: `/analysis.html`, and a section each on the home page and
> How it works. The debrief needs the owner's go-ahead (spec C8), so leave it out until then.

---

## Headline options

1. **Know where the time went.**
2. **Every stage, explained.**
3. **Your data, turned into your next setup.**

Eyebrow (small amber line above): **Stage analysis**

## Sub-heading

RallyDash already records every stage: the engine, the GPS and the car's motion. Now it
shows you what happened, and what to try next time.

## Home page section (about 100 words)

**From traces to answers**

After the stage, open Rally Tracker and the run is waiting. Speed, rpm, throttle, air-fuel and g-forces are laid
out against distance, linked to the map, so you can see exactly where you braked, where you lifted, and where the
car went light over a crest. Drive the same road twice and RallyDash lines the runs up and shows where you gained
and lost time. It reads the patterns too: square braking, coasting, wheelspin out of hairpins, a harsh ride,
hard landings. Each one comes with its evidence and a suggestion to try.

## Feature cards (for the grid, about 30 words each)

**Stage traces**
Speed, rpm, throttle, AFR and g against distance, with a cursor that follows you along the map. See every braking
point and every lift.

**Run against run**
Two loops of the same stage, or this year against last. The runs are lined up by distance, with a trace of time
gained and lost.

**Grip, used**
A g-g diagram for every stage shows how much of the car's grip you use when braking, turning and accelerating,
and how you blend them.

**The road, measured**
Roughness, jumps, airtime and landing g, coloured on the map. See where the road broke up on the second loop.

**Setup that's tested**
Log your damper clicks, pressures and gearing. When you change something, RallyDash shows what changed in the
data, not just how it felt.

**Engine health**
Full-throttle air-fuel, temperatures and the signs of a misfire, picked out on the stage, so a problem shows up in
the data before it shows up in the results.

## Findings: example lines (for an image caption or the how-it-works page)

- *Coasting for 2.4 s before the junction at 4.1 km.* Brake later and firmer, or stay on the throttle longer.
- *Throttle lifted mid-corner at 6.8 km.* Entry speed was too high: slower in, faster out.
- *Hard landings on 2 of 4 jumps (peak 4.1 g at 5.7 km).* Check ride height and bump travel.

## How-it-works page paragraph

**How the analysis works.** The controller phone already logs the engine (from the ECU), the GPS and its own
motion sensors for every run, and uploads the logs whenever it has signal. After a stage, Rally Tracker joins
them up, finds the stages, and works out the numbers: times, speeds, g-forces, time at full throttle, roughness
and jumps. A set of checks then looks for familiar patterns in the driving and the car's behaviour, and points to
the exact stretch of road. The suggestions are things to try and test, not instructions: you know the road and
the car; RallyDash shows you the evidence.

## Short post (social media or a newsletter)

New on RallyDash: stage analysis. Every run's engine, GPS and motion data laid out against distance and linked to
the map, with run-against-run comparison, a g-g diagram, a road roughness map, and findings that point to where
the time went. If you already run RallyDash, your logs are already there.

## Optional, once the debrief is approved (spec C8)

**Your debrief, written for you.** After the event, RallyDash can write a short debrief from the findings: three
things to try at the next event, each with the evidence behind it. *Written by AI from your car's data.*

## Claims to avoid

- Don't say everything is recorded a hundred times a second. Only the motion sensors are; the engine is about 10 times a
  second, and the GPS depends on the phone or receiver.
- Don't say "AI coach" or "makes you faster". Say "shows where the time went" and "suggestions to try".
- Don't claim misfire detection from vibration: that's still an experiment (spec §5).
- Don't compare RallyDash with AiM or other brands by name on the site.
- The accelerometer can't replace steering, brake-pressure or suspension sensors. Say "from the car's motion",
  not "suspension data".

## Image alt text

- `analysis-traces.png`: "Stage analysis: a map of the stage coloured by speed beside traces of speed, rpm,
  throttle and braking g against distance, with a cursor linking the two"
- `analysis-gg.png`: "A g-g diagram: braking, cornering and acceleration forces for two runs of the same stage,
  showing how much of the car's grip was used"
- `analysis-road.png`: "A road roughness map: the stage line coloured from smooth to rough, with jumps marked by
  airtime and landing g"
- `analysis-findings.png`: "Findings after a stage: coasting, a mid-corner lift and hard landings, each with the
  distance into the stage and a suggestion to try"
