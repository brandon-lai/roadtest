# Decision log

The PRD asks for the simplest choice that keeps runs deterministic wherever a detail
is unspecified, recorded here. Numbers marked as placeholders live in `config/`, not
in code.

## Scope

- **Built: the shared engine and Part 1 through build-plan phase 3, apart from the
  model batch itself.** The model batch needs provider API keys, which this build
  didn't have (see the README). Everything up to it is built and verified: the four
  provider adapters plus OpenRouter, the headless batch runner, ten attempts per model,
  the leaderboard, cards, clips and the launch post draft. That verification used a
  mock provider and the scripted reference drivers.
- **Brought forward from phases 4 and 5:** real-time mode (the session supports it, and
  the leaderboard and runner already report and run both modes), and the take-the-test
  page. Phase 0 asks for keyboard driving anyway, and the 5-second delay toggle is a few
  lines on top.
- **Not built:** practice courses 2 to 5 (parallel park, city block, pedestrian crossing,
  highway merge), the bonus racetrack lap, and all of Part 2. Formula AI starts only
  after the leaderboard ships and gets traction (phases 3 and 8 are gates). `apps/formula`
  and `packages/formula-race` don't exist yet on purpose.

## Open questions in the PRD: the benchmark

| Question | Decision | Why |
| --- | --- | --- |
| Name for the benchmark? | **Road Test** (`roadtest`). | It's what happens and it fits on a license card. The PRD's working title "AI Driving Benchmark" became the description. |
| California's test only, or other states later? | **California only for now.** Other states arrive as separate tracks. | California publishes its score sheet in detail, and the pass rule (no critical errors, at most 15 maneuver errors) is unambiguous. New York publishes categories without point values, so its weights would be ours. That belongs on its own track, not mixed into this pass rate. |
| Default reasoning effort per provider, or maximum? | **Provider defaults, logged on every run.** | The PRD says so, it's what people actually use, and it keeps one setting per model. A maximum-effort run is a separate column if it's ever added, never a silent swap. |
| Add an agent-harness track (Claude Code, Codex, Cursor)? | **Not in v1.** | The plain-API track gives every model the same prompt, tools and harness. An agent track compares products more than models, so it would be a separate leaderboard. |

## Open questions in the PRD: Formula AI (answered now, built later)

| Question | Decision | Why |
| --- | --- | --- |
| Require a license to enter Formula AI? | **No. The license shows as a badge on the car card.** | In Formula AI an autopilot steers and the model makes race decisions, so a driving pass says little about racing. Requiring one could also empty the grid in season one. |
| While designing, rulebook only or a test sim? | **Rulebook and cost tables only for the locked design. Pre-season test laps come after it's locked and inform setup only.** | It mirrors the season format in the PRD, keeps the design a test of engineering judgment rather than search, and caps the cost of the design phase. |

## Unspecified details, decided

### Simulation and determinism

- **Fixed 60 Hz steps.** There's one seeded `sfc32` generator per run, forked per subsystem.
  Physics uses `@dimforge/rapier2d-deterministic-compat`, the deterministic build of the
  PRD's Rapier 2D, which runs the same in Node and the browser.
- **Deterministic trig in the sim.** `Math.sin`, `cos`, `atan2`, `hypot`, `exp` and `pow`
  can differ across engines, so the sim uses its own (`packages/sim/src/dmath.ts`).
  Drivers and the renderer may use `Math` freely, because drivers' outputs are logged
  as commands and rendering never feeds back into the world.
- **State hash every 60 steps (1 s) and at the end.** The hash covers the step, the
  test car, every traffic car and pedestrian, every physics body and the generators'
  state. The replay tests also check that the re-derived examiner result is identical. Replays apply
  each recorded input at its recorded step and compare every hash.
- **One input path.** Model tool calls, keyboard frames and scripted drivers all go
  through `BenchSession.apply()`, stamped with the step they take effect on.
- **Real time on a slow host.** If the host falls more than 30 steps behind the wall
  clock, the world slows rather than jumping, and the run log notes it.

### The car and the tools

- **A kinematic bicycle model about the rear axle** (`config/vehicles.json`). Steering
  moves toward its target at a fixed rate, more slowly at rest. Pedals and targets are
  both supported, so a model sets a target speed and a person presses pedals.
- **`set_motion` duration is clamped to 0.1 to 15 s.** Target speed is capped at 45 mph
  on the license test and 8 mph on the cone course. Above the cap the command is
  rejected, and the previous command keeps running. Reverse is capped at the car's
  reverse speed.
- **Every decision tool requires `reason`.** A call without one is rejected and changes
  nothing.
- **Paused mode** advances only inside `set_motion` or `stop_now`, until the command
  expires, the examiner speaks or the test ends. `observe` and `set_signal` take no time.
- **Frames:** 256 × 144, palette-reduced, upscaled 2× with nearest neighbour and sent
  as PNG. The front view carries an 80 × 20 rearview-mirror inset. Side views look 100°
  left or right; rear looks back through the rear window. The harness keeps the newest
  3 frames in context and prunes in steps of 6, so preserved reasoning and prompt
  caches survive (`config/harness.json`).

### The examiner

- **Directions are given at set distances before each maneuver.** The examiner re-routes
  after a wrong turn (a missed direction, counted) instead of failing the test.
- **Lane changes, pull-away and pull-over need the matching signal for 1.5 s beforehand,
  plus an `observe` of that side within the previous 10 s.** The rearview mirror doesn't
  cover the blind spot. A visitor's shoulder look (A or D) is logged exactly like a
  model's `observe`.
- **"10 mph under without reason"** pauses its clock within 30 m before a stop, signal
  or turn, within 20 m after an intersection, with traffic within 40 m ahead, and while
  changing lanes, pulling away or a pedestrian is crossing. It needs 15 s in total and
  resets whenever the car reaches the limit.
  - The first calibration used 60 m and 45 m, which excused almost every metre of an
    80 m block. A scripted crawler 13 mph under the limit failed only 1 route in 10. At
    30 m and 20 m it fails 9 in 10, and the careful driver, whose braking and
    pull-away fit inside the shorter zones, still passes all ten with no marks.
- **A failed test is named once.** "Collision" and "intervention" use what happened
  when it fits on a card ("hit a parked car", "drove on the wrong side of the road").
  Every other critical error uses its rule's card text. The same words appear on the
  card, the replay, the runs index and in the examiner's last line.
- **Intervention** covers driving on the wrong side for 1.5 s, a closing car or
  pedestrian with under 0.6 s to impact, cutting someone off so they brake harder than
  5.5 m/s², or 90 s without progress.
- **Each route ends with a pull-over at a named spot and a short back-up**, as in
  California's test. Every threshold is a placeholder in `config/examiner.json`.
- **Calibration before any model.** A careful scripted driver must pass all ten routes
  with no marks, and a faulty driver for each critical error must trigger it on at least
  one route. This is enforced by `packages/bench-city/test/calibration.test.ts` and
  published on the site.

### Results and publishing

- **A model's card reads PASSED at 6 or more passes out of 10 paused attempts**
  (`config/bench.json`). Each run also gets its own card.
- **Rankings** go by paused pass rate, then fewer average maneuver errors. The real-time
  rate and the latency gap sit beside it.
- **Refusals count as failed attempts.** The harness nudges twice ("Continue. Use the
  tools to keep driving.") before calling a reply without tool calls a refusal.
- **Reruns overwrite an attempt only with `--rerun "<reason>"`.** The reason is written
  into the run and counted on the leaderboard.
- **Run logs are published with the site** (`apps/bench/public/runs`, steps gzipped)
  instead of on R2 or S3. There was no bucket. The site reads plain files, so pointing
  it at a bucket later is a copy, not a change.
- **Mock-provider runs are never published.** Calibration drivers are always labelled
  calibration.
- **Clips are vertical, 1080 × 1920 and 15 to 30 s**, for X and YouTube Shorts. Each
  covers the run-up to the critical error, or the first turn of a pass. A run shorter
  than 15 s gets a slow-motion replay of its last seconds. Clips are re-simulated,
  never recorded, and a run whose replay doesn't verify is never clipped.

### Naming and legal

- "Road Test" uses no trademarked names. The site says it is not affiliated with the
  California DMV or any model provider, and that a simulated pass is not a license and
  says nothing about real-road safety.
- The PRD's Formula AI naming checks ("Formula AI", "FAI") are still open and need legal
  review before Part 2 starts.
