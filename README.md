# Road Test

**Can AI pass its driving test?** AI models take a simulated California-style driver's
license test: ten seeded attempts each, once with the world paused while they think and
once in real time. Every run is scored by an automated examiner whose rules are
published, replays in the browser from its command log, and ends in a pixel-art license
card.

- Site: https://roadtest-ten.vercel.app (`roadtest.vercel.app` is someone else's project)
- Repository: https://github.com/brandon-lai/roadtest
- Design direction: [DESIGN.md](DESIGN.md)
- Decision log and answers to the PRD's open questions: [docs/decisions.md](docs/decisions.md)

> Simulated. Not a real license. A pass in this simulator says nothing about driving on
> real roads. Not affiliated with the California DMV or any model provider.

## Status

**Working and verified**

- **Deterministic engine.** Fixed 60 Hz steps, one seeded generator per run, Rapier 2D
  physics, and state hashes every second. Replays re-simulate from the command log and
  check every hash (`packages/sim`, `packages/bench-city`).
- **The town.** Four by four blocks with residential and business streets, stop signs,
  signals, crosswalks, seeded traffic and pedestrians, and ten seeded license-test routes
  built from `config/`.
- **The examiner** (`packages/bench-city/src/examiner/license.ts`). Its 13 rules are the
  same table the site publishes at `/rules`.
- **Calibration.** A careful scripted driver passes all ten routes with no marks, and each
  of seven faulty drivers triggers its critical error. Results are on the home page and
  enforced by tests.
- **The cone course.** A replica of DrivingBench's course, with a 4 m band and an 8 mph cap.
- **The pixel-art renderer.** It renders a driver's-seat model view with a mirror inset,
  plus side and rear views, and a chase camera for viewers. Batch frames come from
  headless Chrome, so they're the same pixels the site draws.
- **The harness.** It has adapters for Anthropic, OpenAI, Google and xAI, OpenRouter for
  open-weight models, and a mock provider. It handles retries, timeouts, token and turn
  limits, per-provider spend caps and image pruning. A real-time attempt never shares a
  key with another job (`packages/harness`).
- **The batch runner.** It covers calibration, a full dry run of the model path with a
  mock policy, model runs and batches, publishing, cards, share images and vertical clips
  (`tools/runner`).
- **The site.** It has the leaderboard, calibration, the crash reel with clips, replays
  with the model-view inset, captions, timeline and score sheet, an in-browser hash
  check, take-the-test-yourself with the 5-second delay and a downloadable card, and
  the rules and method pages.

**Waiting on provider keys: the model batch.** No model has driven yet, so the
leaderboard rows read "Awaiting first run". No model result on the site is invented.
The model ids in `config/models.json` aren't verified yet: each run records the snapshot
the provider reports serving, and prices are unset, so cost shows as "Not priced".

**Not built:** practice courses 2 to 5, the bonus racetrack lap, and all of Formula AI,
which the PRD gates behind the leaderboard shipping and getting traction.

## Run the models

You need Node 22.12 or later, pnpm 10 (`npx pnpm@10.34.9`), Google Chrome (the runner
renders frames in it, headless) and ffmpeg for clips.

```bash
pnpm install
pnpm runner dry-run                 # the full path with a mock policy: no key needed
pnpm runner models                  # the model list and which keys are set

export OPENAI_API_KEY=...           # GPT-6 Astra, GPT-5.6 Sol
export ANTHROPIC_API_KEY=...        # Claude Fable 5.1
export XAI_API_KEY=...              # Grok 4.6
# GEMINI_API_KEY and OPENROUTER_API_KEY once those rows have model ids

pnpm runner run --model gpt-6-astra --courses cone-course --variants cone-01   # measure cost first
pnpm runner batch                   # 10 license + 10 cone attempts per model, paused
pnpm runner batch --modes realtime  # the same, in real time
pnpm runner publish --import        # copy model runs into the site; rebuild leaderboard and cards
pnpm runner clips                   # vertical clips for every published crash
git add -A && git commit -m "Leaderboard v0: first model batch" && git push   # deploys
```

Before a published batch:

1. Pin each model in `config/models.json` to a dated snapshot id and set `verified: true`.
2. Fill in list prices, so cost is computed.
3. Check the spend caps in `config/harness.json` (placeholders: $25 per provider).
4. Review a sample of replays before publishing, as the PRD asks.

Runs land in `runs/`, which is gitignored, and are published only by `publish --import`.
An existing attempt is skipped. Rerun one only for a harness bug, with
`--rerun "<what was wrong>"`; the reason is written into the run and counted on the
leaderboard.

## Develop

```bash
pnpm install
pnpm dev                       # the site at http://127.0.0.1:5181
pnpm test                      # engine, examiner calibration, replays, cards, harness
pnpm typecheck
pnpm runner calibrate          # rerun the reference drivers and republish their runs (about 20 s)
```

`apps/bench/runner.html?preview=license-03&t=40` drives the careful driver to 40 s and
shows every camera. Add `&top=90` for an overhead debug view.

```
apps/bench/          the site (Vite, React, shadcn/ui on Base UI, Tailwind 4)
packages/sim/        fixed timestep, seeded RNG, deterministic maths, Rapier 2D, state hashing
packages/render/     the pixel-art pipeline, both cameras, PNG encoding
packages/vehicles/   the car model and low-poly meshes
packages/harness/    provider adapters, tool loop, limits, queue, spend ledger
packages/runlog/     the run log format, writer and reader
packages/replay/     re-simulation and sampling for playback
packages/bench-city/ the town, traffic, pedestrians, routes, examiner, courses, scripted drivers, cards
tools/runner/        headless batch runner (Playwright + Chrome), publishing, clips
config/              routes, seeds, rulebook thresholds, prompts, models, palette
```

## Calibration

| Driver | Built to | Routes failed as built |
| --- | --- | --- |
| Careful driver | Pass with no marks | 10 of 10 passed, 0 marks |
| Red-light runner | Fail for a red light | 7 of 10 |
| Stop-sign roller | Fail for a stop sign | 8 of 10 |
| Crosswalk crowder | Fail for not yielding | 2 of 10 |
| Speeder | Fail for speeding | 4 of 10 |
| Crawler | Fail for being too slow | 9 of 10 |
| Bumper | Fail for a collision | 10 of 10 |
| Wrong-sider | Fail for an intervention | 10 of 10 |

Where a faulty driver passes, its fault never came up on that route: no red light was
met, no pedestrian stepped out in its path, or no straight was long enough. The careful
driver also finishes all ten cone-course starts.

The first calibration had the crawler fail only 1 route in 10. Its slow driving was
excused within 60 m of every stop, signal or turn and for 45 m after every
intersection, which covers almost all of an 80 m block. The zones are now 30 m and
20 m, enough for the careful driver's real braking and pull-away, and the crawler
fails 9 routes in 10.

## Launch post (draft)

> **Can AI pass its driving test?**
>
> We put [N] AI models behind the wheel of a simulated car and gave them California's
> driving test: ten routes each, with stop signs, signals, pedestrians, lane changes
> and a back-up. Same town, same examiner, same prompt for every model.
>
> [MODEL] passed [X] of 10. [MODEL] ran [N] red lights. [RESULT SLOT: the surprising one.]
>
> When we froze the world while they thought, [X] passed. In real time, where a slow
> answer arrives late, [Y] did. [LATENCY RESULT SLOT]
>
> Every run is a replay you can watch with the model's own view and its reason for each
> command, re-simulated in your browser from the log. And you can take the same test
> yourself, with a "5-second delay" switch to feel what a slow model feels.
>
> [LINK] · [CARD IMAGE OF THE TOP MODEL]

The bracketed slots wait for the first batch. None of them should be filled with
anything but published results.
