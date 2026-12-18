# ts-GEN · Sega Genesis / Mega Drive

A Sega Genesis / Mega Drive emulator in development, with a strict TypeScript core and browser app. [Sega calls the North American Mega Drive the Genesis](https://www.sega.jp/history/hard/megadrive/index.html). Both belong in one emulator, with explicit hardware settings for each region.

**Milestone 5 · Save states and offline play.** Keep nine states per game, make a quick save or use the cartridge’s built-in saves. The build also produces a portable single HTML file. See [verification results](docs/PLAN.md#5-protect-progress-and-package-the-emulator).

![ts-GEN in standby with a starfighter above a planet and the six-button Genesis controls](docs/console.png)

## Play a cartridge

Download [**ts-GEN.html**](https://github.com/ZeroGlitchX/ts-GEN/releases/latest/download/ts-GEN.html) and open it directly in a browser. The single file includes the emulator, artwork and font. It works offline. Supply your own cartridges.

Click **Load ROM**, click the standby screen or drop a local `.md`, `.bin` or `.smd` file onto the page. Everything runs locally.

The cartridge panel shows **PAL** or **NTSC** after loading. European games such as Thunder Force IV and The Hyperstone Heist use PAL automatically. Games that also support the US region default to NTSC. Detection uses the cartridge header, so renaming a file has no effect.

## Build from source

The [release page](https://github.com/ZeroGlitchX/ts-GEN/releases/latest) also provides the source as ZIP and tar.gz archives. With Node.js 22 and npm, run the following from the extracted directory.

```sh
npm ci
npm run typecheck
npm run build:preview
```

Open [index.html](index.html) directly in your browser. Repeat `npm run build:preview` after editing [src/](src/). The build compiles [main.ts](src/main.ts) and its imports, then bundles the emitted modules into `dist/app.js`.

The standalone packager and diagnostic tools live in local `scripts/` and `tests/` directories outside the source archives. With those tools installed, `npm run build` also creates `dist/ts-GEN.html`. To try the display without a game, run `npm run video` and load `dist/signal-point.bin`. This original test cartridge switches from 256 to 320 pixels wide and displays the following image.

![Signal Point, a lighthouse at sunset rendered by ts-GEN in 320 × 224 mode](docs/signal-point.png)

### Standby artwork

Edit the 320 × 224 [PNG master](assets/standby.png) and export [standby.webp](assets/standby.webp) at the same dimensions. You can choose your own compression in an image editor. For a lossless export, `npm run build:art` uses ImageMagick 7 with WebP support. It checks the dimensions and pixels before replacing the WebP.

Reload `index.html` to see an edited WebP. The preview reads it directly and the local standalone packager embeds its bytes unchanged. Normal builds leave both assets untouched.

## Save and load

Use **State** in the companion panel. Pick a slot and choose **Save** or **Load** during play or while paused. A check mark identifies occupied slots. Saving to an occupied slot replaces that state.

| Shortcut | Action |
| --- | --- |
| Shift + 1–9 | Save to that numbered slot |
| 1–9 | Load that numbered slot |
| F5 / F8 | Quick save / quick load |

The quick state lasts until you eject the cartridge, switch games or reload the page. Numbered slots are saved in IndexedDB. In-game saves for supported SRAM and EEPROM cartridges such as Sonic 3 and NBA Jam use separate browser storage. Loading an older state keeps the current cartridge memory.

Keep the same browser profile and page location. Storage belongs to the browser and stays outside the HTML file. Moving the file or clearing site data can make saves unavailable. A storage warning means the current save may only last in this tab. Renaming a ROM is fine. Identical raw and interleaved cartridges share saves. Snapshots require the same game, save format, region and audio sample rate.

## Run the diagnostics

With the local diagnostic tools installed, run the core checks from the project directory.

```sh
npm run typecheck
npm test
npm run trace
npm run handoff
npm run timing
npm run video
```

These diagnostics generate their cartridges in memory. No game files are required.

**`npm run video`** boots Signal Point in both widths. Open `dist/frames/signal-point-256.png` and `dist/frames/signal-point-320.png` to see frame 2 before any display filters. The command prints a SHA-256 hash of each raw RGBA buffer. The video tests also switch widths in both directions during vertical blanking and check individual pixels, including a bird that crosses the window boundary.

**`npm run handoff`** prints the Z80 bus timeline. Look for `$5A $A5 $01` at the end. The first byte comes from the Z80 routine, the second from cartridge address `$8123` through the bank window, and the last tells the 68000 the routine finished. The handoff tests repeat this exchange with different time slices and replay it from a partially loaded bank register.

**`npm run timing`** compares the same exchange with and without a scheduled 700-tick DMA hold. The Z80 can pause between transfers of a single instruction. Both CPUs wait when they need the shared bus. The diagnostic also reruns both schedules one master tick at a time and checks every transaction. [Timing assumptions and limits](docs/TECHNICAL.md#bus-timing-and-arbitration) explain which delays are modeled.

**`npm run trace`** runs the first 16 KiB cartridge in both raw and interleaved form. Each should have the same SHA-256 digest and leave `$1234` at `$FF0000` and its mirror `$E00000`. The next instruction address should be `$000208` after **30 CPU clocks** (210 master ticks), excluding reset and waits. [See the instruction bytes and timing](docs/TECHNICAL.md#first-cpu-test).

The [optional processor suites](docs/TECHNICAL.md#processor-vector-results) passed all 317,500 MC68000 cases and 1,604,000 Z80 cases at the pinned revisions. To check a restore with your own game, run `npm run compare-state -- "roms/example.md" 900`. The [comparison report](docs/TECHNICAL.md#persistence-and-repeatability) checks 120 frames after a mid-frame save.

## Controls

Start is a controller input. **Pause** suspends the machine and clears queued audio. Click **Resume** or tap the paused display to continue. Leaving the window releases held controls and pauses playback. A rejected file leaves the current cartridge available.

| Control | Keyboard |
| --- | --- |
| D-pad | Arrow keys |
| A / B / C | Z / X / C |
| X / Y / Z (six-button mode) | A / S / D |
| Mode (six-button mode) | M |
| Start | Enter |
| Pause or resume | Space |

Slide across the D-pad or hold two directions and an action together. The buttons and keyboard guide light up together. Tab moves focus between controls. Enter and Space activate a focused button.

Try the **Pixel**, **Smooth** and **CRT** filters. Mute silences the output and preserves the volume setting. The browser remembers the theme, display mode, volume and mute setting when local storage is available.

### Gamepad setup

Press a button on each pad while the page has focus. Choose **Gamepad → Set up**. Setup pauses a running game while you test the controls.

1. Pick **3 buttons** or **6 buttons** (default). The second option adds X, Y, Z and Mode to the console and keyboard guide.
2. Leave **Automatic** selected to follow the last pad used, or pin one controller to Player 1. A generic USB adapter may appear as **USB Gamepad**. A pinned controller stays selected through a disconnect.
3. Choose **Test buttons** for a guided check. Press and release each control in order. Use **Back** to redo a step and **Skip** for missing buttons. Review the results, then apply the three- or six-button layout. **Cancel** leaves the saved profile alone.
4. To change one assignment, select its slot and press a control. Already assigned inputs trade places. The test reports the two shoulders separately. You can assign either to a Genesis control here.
5. Choose **Done**. The browser remembers the pad type, selection and controller mappings when storage is available. **Restore defaults** resets the current controller's assignments.

**Forgotten Worlds** starts in three-button mode because the six-button protocol triggers Game Over after the opening scene. Reset selects three buttons again. Eject or load another cartridge to return to your saved layout. You can keep the same physical controller connected.

Both layouts use A/B/C on B1/B0/B4 and Start on B9. Six-button mode adds X/Y/Z on B3/B2/B5 and Mode on B8. The USB Gamepad uses B12–B15 for Up/Down/Left/Right when available. Raw devices without D-pad buttons use axes. Shoulders B6 and B7 are available for custom assignments. Saved mappings take priority. Use **Restore defaults** to apply the preset. Raw pad layouts vary. If a pad is missing, try the local file, localhost or HTTPS and press a button again. See [browser gamepad detection](https://developer.mozilla.org/en-US/docs/Web/API/Gamepad_API/Using_the_Gamepad_API).

## Inside ts-GEN

![The 68000 and Z80 coordinate bus access with video DMA. The VDP produces scanlines and the mixer combines FM, DAC and PSG audio.](assets/gen-architecture.svg)

The 68000, the Z80 and video DMA can all request the main bus. The [bus arbiter](src/arbiter.ts) tracks who owns it and how long each transfer waits. The [technical design](docs/TECHNICAL.md) covers region timing and cartridge boards.

## Start here

| If you want to… | Read |
| --- | --- |
| See what comes next | [Milestones and acceptance tests](docs/PLAN.md) |
| Trace a chip to a source and a test | [Hardware references](docs/TECHNICAL.md#hardware-references) and [machine design](docs/TECHNICAL.md#machine-design) |
| Build the first test cartridge | [68000 reset and first program](docs/TECHNICAL.md#first-cpu-test) |
| Investigate a game that behaves differently | [Comparison procedure](docs/PLAN.md#how-to-investigate-a-difference) |

## Supported hardware

The emulator supports export NTSC and PAL [timing profiles](docs/TECHNICAL.md#region-selection), direct cartridge startup, a three- or six-button pad and linear ROMs up to 4 MiB. The Mode 5 renderer supports 256 × 224 and 320 × 224, plus 240 visible lines on PAL. Games can enable [Shadow/Highlight](docs/TECHNICAL.md#native-frames) for lighting effects. The renderer also displays 448-line interlace mode 2, used in Sonic 2’s split-screen demo, within the same screen area. Audio combines six FM channels, DAC samples and PSG tones and noise. The [sound model](docs/TECHNICAL.md#sound) approximates chip behavior and the [video model](docs/TECHNICAL.md#video) renders one scanline at a time.

[Super Street Fighter II](docs/TECHNICAL.md#super-street-fighter-ii) uses bank switching. Load the complete 5 MiB image through the same file picker or drop it onto the console. The emulator selects the board automatically from the cartridge header.

[Virtua Racing](docs/TECHNICAL.md#sega-virtua-processor) runs with its cartridge processor enabled automatically. Load the original 2 MiB Genesis image. No extra firmware is required. In the default controls, hold **B** (keyboard **X**) to accelerate.

[Parallel RAM and standalone lock-on support](docs/TECHNICAL.md#parallel-ram-and-lock-on) cover cartridges with supported SRAM headers and Sonic & Knuckles with its top slot empty. The [Acclaim boards](docs/TECHNICAL.md#acclaim-cartridges) provide serial memory for both NBA Jam games. Pairing two cartridges and additional boards remain open. Sega CD, 32X and Master System compatibility are outside the initial scope.

## The console

The graphite case, red power lamp and companion panel carry forward the ts-NES, ts-GBC and ts-SMS designs. The Genesis adds a gold **16-BIT** badge, round rocker and curved A/B/C row. The [standby artwork](assets/standby.webp) is 320 × 224 pixels and scales to 640 × 448 on large screens. Six-button mode extends the deck below the display with a smaller row of buttons above A/B/C. The offline build embeds the same controls and artwork.

## Local cartridges

Keep game files in `roms/`. For an optional local check, run `npm run inspect` or `npm run inspect -- /path/to/roms`. This reads headers, computes normalized hashes and loads the 68000 reset vectors and initial prefetch words. It stops before the first instruction. The loader detects raw and interleaved data from the bytes of `.md`, `.bin` and `.smd` files. Equivalent layouts share a cartridge identity.

Run `npm run smoke` for a longer startup check on the entire local folder. The default runs 360 frames per file with scripted Start presses and checks for a picture. Use `npm run smoke -- /path/to/roms 600` for another frame count. The command continues after errors and exits with a failure status if any file stops early. An image or a logo alone cannot confirm gameplay.

For a [deterministic gameplay check](docs/TECHNICAL.md#gameplay-replay), run `npm run replay -- "roms/example.bin"` with your own file. This boots twice, supplies a fixed input sequence and compares the resulting video, audio and timing. A matching replay alone cannot establish playability.

Keep local cartridges, firmware, saves, states, traces and builds out of Git. Since `.md` also names a ROM format, put new Markdown guides under `docs/`. Keep private files out of examples and releases.

## Check a change

Run `npm run typecheck` to check the entire app and verify that the core compiles without browser types. With the local tools installed, run `npm test` as well. Open the built page at 1280 × 720, 1024 × 768 and 390 × 844 in both themes. Check a held diagonal plus B, pointer cancellation, focus loss, keyboard navigation and mute. Try a rejected file while another is selected, then eject and load the same file again. No commercial cartridges are needed for these checks.

[Press Start 2P](assets/press-start-2p.woff2) is bundled under the [SIL Open Font License](assets/press-start-2p-LICENSE.txt).
