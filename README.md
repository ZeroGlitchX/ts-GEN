# ts-GEN · Sega Genesis / Mega Drive

A Sega Genesis / Mega Drive emulator in development, with a strict TypeScript core and an offline browser preview. [Sega calls the North American Mega Drive the Genesis](https://www.sega.jp/history/hard/megadrive/index.html). Both belong in one emulator, with explicit hardware settings for each region.

**Milestone 3 · Native video.** The 68000 and Z80 run alongside a Mode 5 video display processor (VDP). A generated cartridge draws this scene at 256 × 224 and 320 × 224 through the emulated video ports. The [browser preview](index.html) still opens without a build. Audio synthesis and browser gameplay are next.

![Signal Point, a lighthouse at sunset rendered by ts-GEN in 320 × 224 mode](docs/signal-point.png)

## Run the diagnostics

Use Node.js 22 and npm in the project directory.

```sh
npm ci
npm run typecheck
npm test
npm run trace
npm run handoff
npm run timing
npm run video
```

These diagnostics generate their cartridges in memory. No game files are required.

**`npm run video`** boots [Signal Point](scripts/video-cartridge.mjs) in both widths. Open `dist/frames/signal-point-256.png` and `dist/frames/signal-point-320.png` to see frame 2 before any display filters. The command prints a SHA-256 hash of each raw RGBA buffer. The [video tests](tests/render.test.mjs) also switch widths in both directions during vertical blanking and check individual pixels, including a bird that crosses the window boundary.

**`npm run handoff`** prints the Z80 bus timeline. Look for `$5A $A5 $01` at the end. The first byte comes from the Z80 routine, the second from cartridge address `$8123` through the bank window, and the last tells the 68000 the routine finished. The [handoff tests](tests/sound.test.mjs) repeat this exchange with different time slices and replay it from a partially loaded bank register.

**`npm run timing`** compares the same exchange with and without a scheduled 700-tick DMA hold. The Z80 can pause between transfers of a single instruction. Both CPUs wait when they need the shared bus. The diagnostic also reruns both schedules one master tick at a time and checks every transaction. [Timing assumptions and limits](docs/TECHNICAL.md#bus-timing-and-arbitration) explain which delays are modeled.

**`npm run trace`** runs the first 16 KiB cartridge in both raw and interleaved form. Each should have the same SHA-256 digest and leave `$1234` at `$FF0000` and its mirror `$E00000`. The next instruction address should be `$000208` after **30 CPU clocks** (210 master ticks), excluding reset and waits. [See the instruction bytes and timing](docs/TECHNICAL.md#first-cpu-test).

The [optional processor suites](docs/TECHNICAL.md#processor-vector-results) passed all 317,500 MC68000 cases and 1,604,000 Z80 cases at the pinned revisions. The next milestone is [playable cartridges in the browser](docs/PLAN.md#4-make-a-cartridge-playable).

## Try the preview

Select **Load ROM**, click the screen or drop a non-empty `.md`, `.bin` or `.smd` file. The preview uses only the name and size. Pause, Resume, Reset and Eject change the preview state. Start is a controller input.

| Control | Keyboard |
| --- | --- |
| D-pad | Arrow keys |
| A / B / C | Z / X / C |
| Start | Enter |
| Pause or resume the preview | Space |

Slide across the D-pad or hold two directions and an action together. The buttons and keyboard guide light up together. Standard gamepads use the D-pad or left stick, face buttons 0–2 and Start. Tab moves focus between controls. Enter and Space activate a focused button.

Try the **Pixel**, **Smooth** and **CRT** filters. Short button tones demonstrate volume and mute. The browser remembers the theme, display mode, volume and mute setting when local storage is available.

## Start here

| If you want to… | Read |
| --- | --- |
| See what comes next | [Milestones and acceptance tests](docs/PLAN.md) |
| Trace a chip to a source and a test | [Hardware references](docs/TECHNICAL.md#hardware-references) and [machine design](docs/TECHNICAL.md#machine-design) |
| Build the first test cartridge | [68000 reset and first program](docs/TECHNICAL.md#first-cpu-test) |
| Investigate a game that behaves differently | [Comparison procedure](docs/PLAN.md#how-to-investigate-a-difference) |

## First playable target

Start with a North American NTSC Model 1 configuration, direct cartridge startup, a three-button pad and ordinary cartridges up to 4 MiB. The 68000 runs the game. The Z80 can run a sound driver while the video display processor draws two scrolling planes, a window and sprites. The YM2612 and PSG supply the soundtrack.

A playable build must reach gameplay, respond to controls, keep audio in time and reproduce the same run from power-on with recorded inputs. PAL timing, six-button controllers and additional cartridge hardware follow the first playable build. Sega CD, 32X and Master System compatibility are outside the initial scope.

## The console

The graphite case, red power lamp and companion panel carry forward the ts-NES, ts-GBC and ts-SMS designs. The Genesis adds a gold **16-BIT** badge, round rocker and curved A/B/C row. The [original standby artwork](assets/standby.png) is 320 × 224 pixels and scales to 640 × 448 on large screens. A future six-button layout can extend the control deck downward to fit X/Y/Z above A/B/C while keeping the screen size. The eventual download should be one self-contained HTML file that works offline.

## Local cartridges

Keep game files in `roms/`. For an optional local check, run `npm run inspect` or `npm run inspect -- /path/to/roms`. This reads headers, computes normalized hashes and loads the 68000 reset vectors and initial prefetch words. It stops before the first instruction. The loader detects raw and interleaved data from the bytes of `.md`, `.bin` and `.smd` files. Equivalent layouts share a cartridge identity.

Git ignores local cartridges, firmware, saves, states, traces and builds. Since `.md` also names a ROM format, put new Markdown guides under `docs/`. Keep private files out of examples and releases.

## Check a change

Run `node --check mock.js`. Open the preview at 1280 × 720, 1024 × 768 and 390 × 844 in both themes. Check a held diagonal plus B, pointer cancellation, focus loss, keyboard navigation and mute. Try a rejected file while another is selected, then eject and load the same file again. No commercial cartridges are needed for these checks.

[Press Start 2P](assets/press-start-2p.woff2) is bundled under the [SIL Open Font License](assets/press-start-2p-LICENSE.txt).
