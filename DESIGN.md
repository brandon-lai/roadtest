---
version: alpha
name: Road Test
description: A driving-test score sheet for AI models. Highway-sign green on examiner's form paper, Highway Gothic type, and a pixel-art license card as the thing people share.
colors:
  paper: "#f1f4ed"
  raised: "#f8faf5"
  well: "#e6ebe2"
  ink: "#162232"
  ink-muted: "#495766"
  ink-faint: "#6e7c88"
  rule: "#c0d4e3"
  rule-strong: "#87a9c5"
  primary: "#046c46"
  primary-hover: "#005d3a"
  primary-ink: "#f1f9f3"
  primary-well: "#cfeddb"
  pen: "#c02c29"
  pen-well: "#ffdfdc"
  amber: "#f5be36"
  amber-ink: "#462d0b"
  interior: "#14171d"
  interior-raised: "#22272d"
  interior-line: "#323840"
  interior-ink: "#e3e8ee"
  interior-ink-muted: "#9ba6b1"
  focus: "#008856"
typography:
  display:
    fontFamily: Overpass
    fontSize: 72px
    fontWeight: 800
    lineHeight: 1.0
    letterSpacing: -0.03em
  heading:
    fontFamily: Overpass
    fontSize: 33px
    fontWeight: 800
    lineHeight: 1.1
    letterSpacing: -0.02em
  subheading:
    fontFamily: Overpass
    fontSize: 21px
    fontWeight: 800
    lineHeight: 1.25
    letterSpacing: -0.01em
  body:
    fontFamily: Overpass
    fontSize: 17px
    fontWeight: 400
    lineHeight: 1.55
  label:
    fontFamily: Overpass
    fontSize: 14px
    fontWeight: 400
    lineHeight: 1.4
  figure:
    fontFamily: Overpass Mono
    fontSize: 15px
    fontWeight: 400
    lineHeight: 1.4
  figure-large:
    fontFamily: Overpass Mono
    fontSize: 33px
    fontWeight: 700
    lineHeight: 1.0
rounded:
  sm: 4px
  md: 6px
  lg: 10px
spacing:
  "1": 2px
  "2": 4px
  "3": 8px
  "4": 12px
  "5": 16px
  "6": 24px
  "7": 40px
  "8": 64px
  "9": 96px
  "10": 144px
components:
  page:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
  label:
    textColor: "{colors.ink-muted}"
    typography: "{typography.label}"
  form-well:
    backgroundColor: "{colors.well}"
    textColor: "{colors.ink-muted}"
  form-rule:
    backgroundColor: "{colors.rule}"
  form-box:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.ink-muted}"
  icon-quiet:
    textColor: "{colors.ink-faint}"
  form-box-ruled:
    backgroundColor: "{colors.rule-strong}"
  pass-stamp:
    backgroundColor: "{colors.primary-well}"
    textColor: "{colors.primary}"
  fail-stamp:
    backgroundColor: "{colors.pen-well}"
    textColor: "{colors.pen}"
  signal-lamp:
    backgroundColor: "{colors.amber}"
    textColor: "{colors.amber-ink}"
  windshield-bezel:
    backgroundColor: "{colors.interior-raised}"
    textColor: "{colors.interior-ink-muted}"
  windshield-line:
    backgroundColor: "{colors.interior-line}"
  focus-ring:
    backgroundColor: "{colors.focus}"
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.primary-ink}"
    typography: "{typography.label}"
    rounded: "{rounded.md}"
    height: 44px
    padding: 0 18px
  button-primary-hover:
    backgroundColor: "{colors.primary-hover}"
  button-secondary:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    height: 44px
  score-cell:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.ink}"
    typography: "{typography.figure}"
  examiner-mark:
    textColor: "{colors.pen}"
  windshield-frame:
    backgroundColor: "{colors.interior}"
    textColor: "{colors.interior-ink}"
    rounded: "{rounded.lg}"
---

# Road Test design

## Overview

The audience is the AI-curious public and the people at model labs, reading on a laptop
at a desk or a phone on the move, in ordinary daylight. They come to find out one thing:
did the model pass its driving test, and why not? So the site is light, printed and
plain-spoken, like the form an examiner fills in on a clipboard.

**The world.** A US driving test, from the candidate's side: the examiner's score sheet
(off-white form paper, pale blue form rules, blue-black printed ink, red pen marks), the
green highway guide sign, the speed-limit sign and the plastic license card at the end.
The mechanism is "an examiner watches a driver and marks a form", so the form leads:
the leaderboard is a score sheet, a replay ends in a filled-in sheet, and a pass or fail
is a stamp.

**The rut it avoids.** An AI benchmark always ships the same page: a dark dashboard,
neon accent, monospace everything, a bar-chart leaderboard. Road Test is light paper,
sign green and Highway Gothic, with one pixel-art object.

**The signature.** The license card: a pixel-art driver's license drawn in code
(`packages/bench-city/src/card`), with the test car's portrait, the PASSED or FAILED
stamp and, on a fail, the reason ("ran a red light"). It's what people screenshot and
share, and it's also the share image for every run.

**Modes by surface.** The home page persuades: one question, the answer so far, the action
on the first screen. The leaderboard and the runs index are for operating. A replay and
the drive page are experiences, where the pixel view leads and the interface stays out
of the way. The rules and method pages are for reading.

## Colors

Restrained posture: tinted paper and ink, with **road-sign green** as the one accent, under
5% of any screen outside the brand sign and the primary button. Red is the examiner's pen
and only marks errors. It's never decoration. Amber appears only as the turn-signal lamp
and the speed-limit focus. Every neutral is tinted toward the paper's green-grey or the
ink's blue (OKLCH chroma 0.006–0.035), and nothing is pure white or black.

- `paper` oklch(0.962 0.009 125), `raised` oklch(0.982 0.006 125), `well` oklch(0.934 0.013 130).
- `ink` oklch(0.25 0.035 255) is 14:1 on paper. `ink-muted` is 6.7:1 and carries labels and
  secondary text. `ink-faint` (3.8:1) is for icons and large figures only.
- `rule` and `rule-strong` are the form's pale blue lines: table rows, section breaks and
  the drawn boxes around score cells.
- `primary` oklch(0.47 0.105 160), the guide-sign green, is 5.8:1 on paper and 6:1 under
  `primary-ink`. `focus` sits on the same hue.
- `pen` oklch(0.53 0.185 27) is 5.2:1 on paper.
- `interior-*` is the car's cabin around the windshield on the drive page, the one dark
  surface. It's the inside of a car, not a dark theme.

The pixel renderer has its own palette (`config/render.json`). The card's ink, band and
stamp colours are the same values as the site's tokens.

## Typography

**Overpass** is the open-source revival of Highway Gothic, the face on US road signs. It
appears at two weights only, 400 for body and 800 for headings, the brand sign and buttons.
**Overpass Mono** handles figures that get compared (pass rates, error counts, times, cost),
always with tabular numerals. The pixel bitmap font appears only inside rendered pixel art
(cards, clips).

Display is 72px at most. On the page it's fluid, `clamp(2.75rem, 6vw, 4.5rem)`, with
-0.03em tracking and line-height 1.0, balanced. Body is 17px/1.55, with prose capped at
68ch. Labels, table heads and nav are 14px, sentence case and untracked. There are no
tracked-caps eyebrows. Headlines say what's on the screen: "Can AI pass its driving
test?", "Leaderboard", "Calibration", "Crash reel".

## Layout

A 1200px centred container with 24px gutters (40px from 1024px). The spacing tokens are
2, 4, 8, 12, 16, 24, 40, 64, 96 and 144px. The home page is one column of sections separated
by 96px, each headed by its own question or noun. Tables are the main structure, not card
grids. On phones, the leaderboard pins the model column and scrolls the figures, and the
drive page scales the windshield as one object.

## Elevation and depth

The surface ladder stops at the form: whitespace, a 1px `rule`, a `well`. Only two things
float: the license card, with a two-layer soft shadow tinted toward ink, and the windshield
frame. Pixel art itself never gets blur or smoothing. Every pixel canvas and card image uses
`image-rendering: pixelated` at whole-number scales where the layout allows. The share
images draw the card's shadow as a hard pixel offset, because pixel art has no blur. That's
a convention of the medium, not a CSS block shadow, and the CSS never uses one.

## Shapes

Radius 6px on controls and score cells, and 10px on the windshield frame (an outer radius,
concentric with its 4px inner bezel). The license card's corners are three pixels clipped,
as drawn.

## Motion

Motion is decided by frequency:

- Keyboard driving and replay scrubbing never animate; they stream values every frame.
- Hover and press use 120ms colour and a 140ms `scale(.97)` press on `--ease-out`
  (cubic-bezier(0.23, 1, 0.32, 1)). Dialogs take 200ms in and 140ms out.
- **One authored moment:** when a test ends on the drive page, the card arrives and the
  stamp lands (480ms, scale 1.08 to 1 with opacity). Under reduced motion it simply appears.
- The turn-signal lamps blink at the car's own rate (1.3 Hz). They mean something, so
  they keep blinking under reduced motion and stop when the signal is off.

## Components

shadcn/ui on Base UI, re-themed through its variables: button, table, tabs, slider, switch,
tooltip, badge, toggle-group, dialog, kbd, empty and spinner. Built here: `RoadSign` (the
wordmark as a green guide sign with an inset white border), `LicenseCard` (the pixel
card), `SpeedLimitSign` (the regulatory sign on the dash), `Stamp`, `ScoreSheet` (examiner
marks as a filled form) and `PixelCanvas` (a WebGL canvas scaled up with hard edges).

## Do's and Don'ts

- Do write results as the examiner would: "Ran a red light at Main and Oak", "2 maneuver
  errors".
- Do label calibration drivers as calibration and models as models. A model row with no
  runs says "Awaiting first run". Never put a number in it.
- Don't add gradients, glows, glass, neon, emoji or icon-card grids.
- Don't use red for anything except an examiner's mark or a failure.
- Don't smooth pixel art, and don't scale it by fractions where a whole number fits.

## Known lint notes

- sloplint gate 20 (the Hallmark stamp) doesn't apply to this project.
- sloplint gate 62 may flag Base UI's `[data-starting-style]` and `[data-ending-style]`
  selectors. Those attributes only exist while an element animates, so content is never
  hidden at rest.
