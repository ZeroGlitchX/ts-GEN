# ts-GEN technical design

[README](../README.md) · [Implementation plan](PLAN.md) · [First CPU test](#first-cpu-test)

**Status** — Milestone 4 runs the same Genesis core in Node and the browser. It supports live video, audio and three- or six-button input. Persistent saves and the single-file release are planned.

## What exists today

[The page](../index.html) shows [original 320 × 224 standby art](../assets/standby.png) until a cartridge is loaded. The [browser host](../app.js) draws the VDP canvas and sends stereo samples to Web Audio. The [stylesheet](../styles.css) implements the console, filters and two themes.

| Implemented module | Scope and limits |
| --- | --- |
| [cartridge.ts](../src/cartridge.ts) | Owns the normalized payload, header, reset checks, warnings and SHA-256 identity. Parses the `RA` memory descriptor. |
| [boards.ts](../src/boards.ts) | Selects the cartridge decoder, validates parallel RAM wiring and handles an empty lock-on slot. |
| [eeprom.ts](../src/eeprom.ts) | Acclaim 16M and 32M serial boards, page writes and sequential reads. Each cartridge load creates fresh memory. |
| [bus.ts](../src/bus.ts) | Big-endian byte and word access, paired reads, 24-bit addresses, linear ROM and mirrored work RAM. Misaligned words and unmapped devices stop with diagnostics. CPU stores to linear ROM leave its bytes intact. |
| [m68k.ts](../src/m68k.ts), [m68kTiming.ts](../src/m68kTiming.ts) | Original 68000 instruction families, addressing, flags, prefetch, user and supervisor stacks, exceptions and autovectored interrupts. |
| [z80.ts](../src/z80.ts), [z80Flags.ts](../src/z80Flags.ts) | Resumable Z80 machine cycles, instruction stepping and flags adapted from ts-SMS. |
| [arbiter.ts](../src/arbiter.ts) | Main-bus ownership, CPU phase, refresh, DMA reservations and per-transfer timing. |
| [soundBus.ts](../src/soundBus.ts) | Sound RAM, reset, arbitration, serial bank, cartridge reads, work RAM writes and sound subsystem snapshots. |
| [io.ts](../src/io.ts) | Overseas NTSC version register, data latches, pin direction and two independent three- or six-button ports. |
| [vdp.ts](../src/vdp.ts), [videoTiming.ts](../src/videoTiming.ts) | Video ports, FIFO, read-ahead, DMA, beam counters, interrupts and CPU waits. |
| [mode5.ts](../src/mode5.ts) | Scanline composition of planes, window and sprites in H32 and H40. |
| [ym2612.ts](../src/ym2612.ts), [psg.ts](../src/psg.ts), [mixer.ts](../src/mixer.ts) | Timed FM, DAC, PSG, timer flags and stereo output. |
| [gamepads.ts](../src/gamepads.ts), [controllers.js](../controllers.js) | Browser pad selection, raw and standard inputs, per-device assignments and live testing. |
| [genesis.ts](../src/genesis.ts) | Candidate machine replacement, instruction stepping, master tick budgets and native frames. |

After `npm run build`, a Node caller can use the core directly.

```js
import { Genesis } from "./dist/genesis.js";
import { testCartridge } from "./scripts/fixture.mjs";

const machine = new Genesis(testCartridge(), { trace: event => console.log(event) });
machine.step();
machine.step();
console.log(machine.cpu.pc, machine.bus.peek16(0xe00000), machine.masterTicks);
```

Each successful bus transaction reports its kind, width, physical address and value. Instruction events follow their accesses and include the starting PC, opcode, next PC, instruction cost and cumulative CPU clocks. Debugger peeks are silent. The CPU keeps two prefetched words. The PC between instructions points to the first word. A speculative fetch exactly past the final ROM word reads `$FFFF`. An odd word access from the CPU raises vector 3. A device can raise `BusError` for vector 2. Host diagnostics such as a read from an unmapped expansion address stay latched until reset or cartridge replacement.

## Hardware references

[Sega’s Mega Drive history](https://www.sega.jp/history/hard/megadrive/index.html) identifies the Genesis as the North American model and lists the processors, memory sizes and sound channels. Start implementation with the following **Sega-authored** manuals. The [Exodus documentation archive](https://techdocs.exodusemulator.com/Console/SegaMegaDrive/Documentation.html) catalogs the scans, their editions, technical bulletins and service manuals. Page numbers below are printed page numbers within each document.

| Source | Sections to open | Engineering use |
| --- | --- | --- |
| [Genesis Software Manual, Feb 1992](https://drive.google.com/file/d/1wcpCpxszzCYjdhlHMcmoiA3XU9FLeKwV/view) | I, pp. 1–4 and IV, pp. 72–77 | CPU address spaces, I/O, version bits, Z80 bus request and reset |
| Same manual, II, VDP 315-5313 | pp. 5–17, 18–25 and 26–34 | Modes, IRQs, ports, register fields, RAM access, beam counters and three DMA operations |
| Same manual, II, sections I–N | pp. 35–51, 52–60 and 61–70 | Scrolling, window, sprites, priority, palette and interlace. See p. 57 for sprite limits. |
| [Genesis Sound Software Manual, Feb 1992](https://drive.google.com/file/d/1v7H1rwjmYNSpvxWAp74wVIU15RyR0Dry/view) | Z80 mapping and 68K control, FM register overview and PSG | Bank selection, shared sound ports, timers, operator settings and tone commands |
| [Genesis Software Development Manual, Complement v2.0, July 1991](https://drive.google.com/file/d/1_4O8oPKuCazQQL6Gd4MbLHqGGYOrJLU_/view) | pp. 1–5, 8–13, 14–19 and 20–22 | Cartridge ID, startup, checksum, pad reads, bus hazards, PAL and backup RAM |
| [Software Production Specifications for Mega Drive 6-Button Control Pad, May 1993](https://drive.google.com/file/d/16D03QAgdcN-spuuL2jYoeq87Nimq1zPw/view) | Extended pad communication | TH transitions, identification and compatibility behavior |

The chip manuals cover details that the console programmer’s guide assumes.

- Motorola’s [M68000 User’s Manual](https://www.nxp.com/docs/en/reference-manual/MC68000UM.pdf) covers [reset](https://www.nxp.com/docs/en/reference-manual/MC68000UM.pdf#page=75), bus cycles, section 6 exceptions and section 8 timing. Pair it with the [M68000 Family Programmer’s Reference Manual](https://www.nxp.com/docs/en/reference-manual/M68000PRM.pdf) for effective addresses, opcodes and flags. Select features of the **original MC68000** only.
- Zilog’s [Z80 CPU User Manual, UM008011-0816](https://www.ballyalley.com/ml/z80_docs/Z80%20Family%20CPU%20User%20Manual%20%28Aug%202016%29%28Zilog%29%28UM008011-0816%29.pdf) covers bus signals, T-states, instruction groups and interrupt modes. The console owns the memory map and bus arbitration.
- For audio, the Sega sound guide establishes the register interface. Use [Nuked-OPN2](https://github.com/nukeykt/Nuked-OPN2) to examine FM behavior, including its YM2612 option. It derives from a YM3438 die study. Validate the discrete YM2612 output separately.

### Independent checks

| Reference | What to compare | Limit |
| --- | --- | --- |
| [BlastEm](https://www.retrodev.com/blastem/) | Timing-sensitive VDP effects and game behavior on a second implementation | Record build, region and settings for each run |
| [Genesis Plus GX](https://github.com/ekeeke/Genesis-Plus-GX/blob/2499cd3e3d1d8b7d0130d8b2825adb4cc608b2c0/core/genesis.c) | Address decoding, Z80 handoff, bank selection and clock ratios | Links in this guide pin one source revision. Use it to form testable hypotheses. |
| Kega Fusion | Gameplay, animation and audio at the same point in a run | Visual and listening checks cannot establish cycle timing |
| [SingleStepTests for 68000](https://github.com/SingleStepTests/m68000) and [Z80](https://github.com/SingleStepTests/z80) | Registers, flags, memory changes and bus events | The 68000 set uses MAME’s microcoded core. Keep vector provenance and exclusions with results. |
| [240p Test Suite](https://github.com/ArtemioUrbina/240pTestSuite) | Geometry, scroll, color patterns and sound checks on a console and in the browser | Complements deterministic tests of individual devices |

Use documented behavior as the starting point. When sources disagree, reduce the question to one observable event on the target board. Save the result, board revision, inputs and measurement method. Treat unresolved cases as provisional. Keep reference implementations and test collections separate from the shipped app.

### Processor vector results

The optional runners read external data from the `v1` directory of each pinned checkout. They verify a SHA-256 digest over the sorted input names and contents and report results per group. The data stays outside the build. `npm test` uses local fixtures only.

| Processor and revision | Groups | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: | ---: |
| [MC68000 · 64b2531](https://github.com/SingleStepTests/m68000/tree/64b253116a3de04aaac4346c43680960dc9b67e5) | 127 files | 317,500 | 0 | 0 |
| [Z80 · ebe1875](https://github.com/SingleStepTests/z80/tree/ebe1875d48f374bcfd4b505d8eb8ee751568b5f7) | 7 prefix groups, 1,604 files | 1,604,000 | 0 | 0 |

Download the linked revisions or use existing checkouts. The default roots are `.cache/m68000` and `.cache/z80`. With other locations, point each variable at the directory containing `v1`.

```sh
M68K_TESTS=/path/to/m68000 npm run test:m68k
Z80_TESTS=/path/to/z80 npm run test:z80
```

The [68000 runner](../tests/m68k-vectors.mjs) checks registers, USP, SSP, SR, PC, both prefetch words, memory, total clocks and the order, addresses, lanes and values of completed transfers. It translates the reference prefetch address to the instruction PC. Address-error attempts have no committed transfer and are checked through the resulting exception frame. Individual bus phase lengths and function-code pins remain unverified. The [upstream notes](https://github.com/SingleStepTests/m68000/blob/64b253116a3de04aaac4346c43680960dc9b67e5/README.md) flag TAS timing and TRAPV generation. Both groups ran and passed against that data. Hardware confirmation remains open.

The [Z80 runner](../tests/z80-vectors.mjs) checks registers, flags, RAM, T-states and memory and port transactions. Both external suites isolate the processor on a test bus. [Z80 integration tests](../tests/z80.test.mjs) exercise flags, interrupt entry, refresh and block transfers through the Genesis RAM map.

## Machine design

Use an early US Genesis Model 1 profile with an original 68000, Z80, Mode 5 VDP, discrete YM2612 and Sega’s SN76489-family PSG. Choose NTSC, export I/O, direct cartridge reset without TMSS and a three-button pad on port 1. Leave port 2 disconnected until configured. This combination exercises the base console without requiring a firmware dump.

```text
Browser host ── input, canvas, audio queue, storage
      │
   Genesis ◄──── Node fixtures, traces and replays
      │
      ├── master clock ── beam events, bus grants, interrupts, samples
      ├── MC68000 ── main bus ── cartridge, work RAM, I/O, VDP
      │                   ↕       DMA reads from the main bus
      │               arbiter
      │                   ↕
      └── Z80 ────── sound bus ── sound RAM, YM2612, PSG, bank window
```

| Proposed module | Responsibility | First independent check |
| --- | --- | --- |
| `src/genesis.ts`, `src/arbiter.ts` | Profile, power, events and device synchronization | Splitting an interval into small steps gives identical state |
| `src/cartridge.ts` | Normalize bytes, inspect header, select board and hash payload | One payload across four file variants |
| `src/m68k.ts`, `src/bus.ts` | Registers, decoder, exceptions, byte lanes and wait states | Vector reads, word store and RAM alias |
| `src/z80.ts`, `src/soundBus.ts` | Sound program execution, bus ownership and bank mapping | Upload, exchange signatures and halt |
| `src/vdp.ts`, `src/videoTiming.ts`, `src/mode5.ts` | Ports, beam, IRQs, DMA and frame composition | Render the same generated cartridge at both widths |
| `src/ym2612.ts`, `src/psg.ts`, `src/mixer.ts` | Timed chip writes and stereo output | Separate channel recordings and a DAC ramp |
| `src/io.ts` | Version register, pin directions and controller protocols | Read one held button in each TH phase |
| `src/state.ts`, `src/replay.ts` | Versioned snapshots, cartridge identity and input timestamps | Restore mid-frame and repeat the next 120 frames |

The current core takes cartridge bytes and pad state with an NTSC hardware profile. It returns native pixels, audio and optional trace events. Keep file access, DOM APIs, wall time and storage in the host. Provide a side-effect-free debugger peek so inspecting the VDP cannot consume a read or clear a flag.

**What carries over from ts-SMS** — The Z80 core, flags and processor tests use a Genesis bus adapter. Mode 5 video, PSG timing and FM sound are implemented here. Builds need no sibling checkout.

## Cartridge loading

The raw byte stream is big-endian. A file named `.smd` may already be linear. File extension and file length alone are insufficient to choose a transformation.

1. Keep the input immutable. Evaluate a linear candidate first. Inspect the vectors and `SEGA` at `$100`, check the entry point and compare header ranges to the actual file length. Only explicit `allowHeaderless: true` accepts a linear test program without a Sega signature. The initial stack pointer must be even and may be zero. The low 24 bits of the reset PC must point to a complete aligned word after the reset vectors.
2. For a possible Super Magic Drive dump, require a 512-byte prefix followed by whole 16 KiB blocks. In each block place the first 8 KiB at odd byte offsets and the second 8 KiB at even offsets. Recheck the reconstructed header and vectors. See [the block permutation in Genesis Plus GX](https://github.com/ekeeke/Genesis-Plus-GX/blob/2499cd3e3d1d8b7d0130d8b2825adb4cc608b2c0/core/loadrom.c#L217-L233).
3. Reject ambiguous transformations, incomplete blocks, unsupported add-ons and oversized boards with a reason. Reject a declared range longer than the supplied image. Surface a smaller declared range or a checksum mismatch as a warning. A header is metadata and cannot dictate an allocation size.
4. Hash the normalized bytes with SHA-256 before parsing save data. Keep the filename and original layout as display metadata. Only swap machines after all validation and pending save work have succeeded.

Use the [cartridge ID table](https://www.plutiedev.com/rom-header) with the Sega Complement, pp. 1–5. Read domestic and export titles at `$120` and `$150`, product at `$180`, checksum at `$18E`, ROM range at `$1A0`, extra memory at `$1B0` and region at `$1F0`. Compute the low 16 bits of the sum of big-endian words from `$200` to the actual end of an even-sized image. Treat country codes as hints and keep the selected hardware profile explicit.

**A useful cross-check** — The text extraction of one copy of the Complement (part 1, item 3) gives `$180` as the external RAM offset. The full header table places the product code there. Use `$1B0` for the `RA` descriptor and `$1B4` for its address pair. Test a synthetic cartridge with both fields present to catch this mistake.

**[Loader tests](../tests/cartridge.test.mjs)** — Generate a two-block image with distinct boundary bytes. Encode it as raw `.md`, raw `.bin`, raw `.smd` and interleaved `.smd`. Expect byte-identical payloads and hashes. Include a broken second block, a false header, an out-of-range entry point and an invalid replacement during play. Never write back to the selected file.

## Main bus and startup

Use the low 24 bits of a 68000 bus address. Keep full-width CPU registers internally. The external bus transfers 16 bits at a time. An even byte uses the upper lane, an odd byte the lower lane. A longword needs two transfers in the order specified for the instruction. An odd word or longword must cause an address error before the device is modified.

| 68000 address | Current behavior |
| --- | --- |
| `$000000–$3FFFFF` | Up to 4 MiB of linear ROM. 68000 data reads mirror power-of-two ROMs in the cartridge range. Active cartridge overlays take priority over ROM reads. |
| `$A00000–$A0FFFF` | Z80 address window, gated by bus ownership and reset. Decode individual devices on the sound bus. |
| `$A10001` | Version. Bit 7 selects overseas, bit 6 PAL, low nibble hardware version. Start with overseas NTSC, revision zero. |
| `$A10003 / $A10005` | Data ports 1 and 2. Direction registers at `$A10009 / $A1000B`. |
| `$A1000F–$A1001F` | Idle serial ports with transmit and control latches. No serial peer. |
| `$A11100 / $A11200` | Z80 bus request and reset. Word bit 8 corresponds to bit 0 of the even-addressed byte. |
| `$A130F1` | Cartridge control on [supported boards](#parallel-ram-and-lock-on). A word store to `$A130F0` drives the same low byte. |
| `$C00000 / $C00004 / $C00008` | VDP data, control or status, and H/V counter. Decode mirrors and byte behavior per port. |
| `$C00011` | PSG byte write |
| `$E00000–$FFFFFF` | 64 KiB work RAM, indexed by the low 16 address bits. See [RAM mapping](https://github.com/ekeeke/Genesis-Plus-GX/blob/2499cd3e3d1d8b7d0130d8b2825adb4cc608b2c0/core/genesis.c#L101-L113). |

This map lists the first supported devices. Keep open bus, ignored writes and stalled accesses distinct. During development, trace an unresolved address with the bus owner, PC, width and tick. Avoid making every unmapped read return zero.

**Double Dragon startup** — The 68000 issues word stores whose low 24 address bits land in cartridge ROM. The bus charges and traces these transfers, leaving ROM intact. Direct host edits still raise a diagnostic. The game then tests the entire high byte of `$A11100`. Only D8 carries BUSACK. During a CPU read we approximate the other bits with the prefetched instruction word. Returning zero for those bits made the program loop while it already owned the bus. See the [regression tests](../tests/machine.test.mjs) and [jgenesis open-bus notes](https://github.com/jsgroth/jgenesis/blob/master/CHANGELOG.md).

Cold power-on selects a board and loads the initial supervisor stack pointer and program counter from cartridge offsets `$0` and `$4`. Separate power-on from the console Reset button and the privileged 68000 RESET instruction. Reserve a later TMSS profile for firmware mapping, version detection and VDP unlock tests. The first profile needs no boot ROM.

### Parallel RAM and lock-on

The [board decoder](../src/boards.ts) checks known serial boards first. It accepts parallel RAM descriptors in the upper 2 MiB of the cartridge window with an address span of at most 64 KiB. The start and end must match the [declared byte lanes](https://github.com/ekeeke/Genesis-Plus-GX/blob/2499cd3e3d1d8b7d0130d8b2825adb4cc608b2c0/core/cart_hw/sram.c#L45-L62). Both lanes, even bytes only and odd bytes only are supported. An unconnected lane reads as `$FF`. The 68000, Z80 bank window and video DMA share this mapping.

Sonic 3 writes `$01` to `$A130F1` at `$00B63C`. Its header declares 512 bytes on odd addresses from `$200001` through `$2003FF`. RAM starts selected when it lies beyond ROM. Where RAM overlaps ROM, as in Phantasy Star IV, ROM is initially visible. In the [control register](https://github.com/ekeeke/Genesis-Plus-GX/blob/2499cd3e3d1d8b7d0130d8b2825adb4cc608b2c0/core/cart_hw/md_cart.c#L1221-L1261), bit 0 selects RAM and bit 1 protects it from writes. Deselecting RAM restores the ROM mapping and keeps the bytes until the cartridge session ends. A new session starts with `$FF` in every byte.

The 2 MiB Sonic & Knuckles board (`MK-1563`) accepts control writes and checks for another cartridge above `$200000`. An [empty connector](https://github.com/ekeeke/Genesis-Plus-GX/blob/2499cd3e3d1d8b7d0130d8b2825adb4cc608b2c0/core/cart_hw/md_cart.c#L326-L344) reads as `$FF` across the upper 2 MiB. Mirroring the base ROM there would supply a false second Sega header. Pairing cartridges is outside this implementation. The [board tests](../tests/boards.test.mjs) use generated images and retain diagnostics for unknown mappings.

### Acclaim cartridges

NBA Jam Rev 1 executes `MOVE.W #1,($200000).L` at `$13FA88` after 196,124,896 CPU clocks. It drives the serial memory pins. The normalized header product code selects the board. The filename and the instruction address play no part in address decoding. See the [board identifiers](https://github.com/ekeeke/Genesis-Plus-GX/blob/2499cd3e3d1d8b7d0130d8b2825adb4cc608b2c0/core/cart_hw/eeprom_i2c.c#L140-L143), [device sizes](https://github.com/ekeeke/Genesis-Plus-GX/blob/2499cd3e3d1d8b7d0130d8b2825adb4cc608b2c0/core/cart_hw/eeprom_i2c.c#L65-L98) and [wiring in Genesis Plus GX](https://github.com/ekeeke/Genesis-Plus-GX/blob/2499cd3e3d1d8b7d0130d8b2825adb4cc608b2c0/core/cart_hw/eeprom_i2c.c#L717-L810).

| Product | Chip and pages | 68000 port |
| --- | --- | --- |
| NBA Jam (`T-081326` or `T-81033`) | X24C02, 256 bytes, 4-byte pages | `$200000–$3FFFFF`. Write clock on D1 and data on D0. Read data on D1. |
| Tournament Edition (`T-81406`) | 24C04, 512 bytes, 16-byte pages | `$200000–$2FFFFF`. Word writes select ROM (D0 high, power-on default) or serial reads (D0 low). Byte writes drive clock on the even lane and data on the odd lane. Read data on D0. |

The 68000 and the Z80 bank window share a chip. Rising clock edges sample data. Falling edges prepare the next bit or acknowledgment so a game can sample before raising the clock. Peeking at the port never advances the chip. A repeated START retains the address. Writes wrap within the current page and commit on STOP. Sequential reads wrap across the whole chip. The [generated cartridge tests](../tests/eeprom.test.mjs) drive these pins without a game file.

Memory starts at `$FF` on each load. There is no modeled write-cycle busy interval or persistent storage yet. The frontend creates a new machine on Reset.

### First CPU test

Run `npm run trace` for the [generated program](../scripts/fixture.mjs) and `npm test` for the [exact bus and instruction assertions](../tests/machine.test.mjs). The fixture starts with a zero-filled 16 KiB cartridge. Set a padded `SEGA GENESIS` field at `$100`, the inclusive ROM range `$00000000–$00003FFF` at `$1A0`, and `U` at `$1F0`. Write these bytes in file order.

```text
Offset   Bytes                     Purpose
000000   00 FF FF FC               initial SSP = $00FFFFFC
000004   00 00 02 00               initial PC  = $00000200
00018E   A8 2D                     checksum of the following program and zero padding
000200   33 FC 12 34 00 FF 00 00   MOVE.W #$1234,($00FF0000).L
000208   60 FE                     BRA.S  $000208
```

1. Observe the four reset-vector word reads at `$0`, `$2`, `$4` and `$6`. Check supervisor mode, interrupt mask 7 and the two loaded addresses.
2. Step the MOVE. It must write one word to `$FF0000`, leaving bytes `$12` and `$34` at `$FF0000` and `$FF0001`. Read `$1234` back through `$E00000`. The next instruction starts at `$208`.
3. Step the branch once. The signed displacement `$FE` is −2 from `$20A`. The next instruction address remains `$208`, with no second write. Stop after these two instructions.

[Motorola’s timing tables](https://www.nxp.com/docs/en/reference-manual/MC68000UM.pdf#page=118) 8-2 and 8-9 give 20 and 10 CPU clocks respectively. The test budget is **30 clocks, or 210 master ticks**, excluding reset, initial prefetch setup and external waits. The odd-destination case checks the vector 3 frame and verifies the destination stays unchanged.

## Processor and time

Use one integer master clock. The initial values below follow the [Genesis Plus GX clock constants](https://github.com/ekeeke/Genesis-Plus-GX/blob/2499cd3e3d1d8b7d0130d8b2825adb4cc608b2c0/core/system.h#L61-L66), [FM clock](https://github.com/ekeeke/Genesis-Plus-GX/blob/2499cd3e3d1d8b7d0130d8b2825adb4cc608b2c0/core/sound/sound.c#L43-L44), [PSG divider](https://github.com/ekeeke/Genesis-Plus-GX/blob/2499cd3e3d1d8b7d0130d8b2825adb4cc608b2c0/core/sound/psg.c#L47) and Sega’s display modes. They describe the standard non-interlaced NTSC target. Treat exact phase relationships as a measurement task.

| Event | Master ticks or frequency |
| --- | --- |
| NTSC master | 53,693,175 Hz |
| 68000 and YM2612 input | 7 ticks per clock, approximately 7.67045 MHz |
| Z80 and PSG input | 15 ticks per clock, 3.579545 MHz |
| Standard scanline | 3,420 ticks, 228 Z80 T-states and a fractional 68000 budget |
| Frame | 262 lines, 896,040 ticks, approximately 59.92274 Hz |

`Genesis.step()` runs one 68000 instruction, exception entry or stopped interval. `Genesis.runTicks(n)` accumulates a master tick deadline, finishing any instruction already started and charging the overshoot against the next slice. Calling `step()` explicitly starts a fresh budget at the resulting boundary. Each 68000 bus access synchronizes the Z80 and VDP before it starts and again at completion. Instruction ends synchronize any remaining internal time. At the same tick, a finishing Z80 transfer precedes a main CPU line change, which precedes the next Z80 cycle.

### Bus timing and arbitration

The [timing tests](../tests/timing.test.mjs) use integer master ticks. `transferTrace` reports the owner, access type, width, address, value, start, completion tick and extra wait ticks for CPU transactions. A Z80 window access also reports the mapped address. The four reset-vector reads and two initial prefetch reads occupy negative ticks ending at zero. This convention excludes reset setup from program execution budgets. Debugger peeks and direct host accesses consume no ticks.

- **Z80 handoff.** The [Zilog CPU manual, Figure 8](https://www.zilog.com/docs/z80/z80cpu_um.pdf#page=33) describes BUSREQ sampling on the rising edge of the final T-state of a machine cycle. The Z80 decoder yields each bus operation and receives data when the transfer finishes. A request present at the sample and held through completion can pause an instruction before its next operand. Release aligns the next cycle to the 15-tick grid. Releasing reset with a pending request grants immediately in this profile.
- **Sound window.** An owned `$A0xxxx` byte or word transfer costs the 68000 one extra clock. This follows the [Genesis Plus GX read and write handlers](https://github.com/ekeeke/Genesis-Plus-GX/blob/2499cd3e3d1d8b7d0130d8b2825adb4cc608b2c0/core/mem68k.c#L141-L182).
- **Shared bus.** The timing model follows [Kabuto’s Model 1 measurements](https://www.plutiedev.com/mirror/kabuto-hardware-notes), “The bus system” and note 1. A banked request allows an active 68000 transfer to finish. The arbiter accounts for grant, transfer, phase within a seven-tick clock and the distinct release edges seen by each CPU. It also charges two clocks on the first transfer starting after each 128-clock refresh boundary. In a sweep across 28 relative offsets of an ordinary word cycle, the modeled costs span 2–4 Z80 T-states and 10–12 main CPU clocks. `sound.waitStates` counts completed Z80 waits separately from the decoder’s `tStates`.
- **Memory DMA.** The VDP schedules a main-bus reservation after pending FIFO entries and in-flight bus accesses, using the [video transfer slots](#video) to compute its end. Local Z80 transactions continue. Both CPUs defer shared transfers that would cross the window. VRAM fill and copy stay inside the VDP. For synthetic timing tests, `machine.scheduleDMA(start, ticks)` takes ordered, nonoverlapping intervals that include their start and exclude their end.

Run `npm run timing` for a direct comparison. The generated cartridge now releases BUSREQ at tick 9,457. Without DMA, the final request at 13,937 waits 43 ticks. The second run reserves ticks 11,760 through 12,459. All times below are model outputs.

| Event | Normal | With DMA reservation |
| --- | ---: | ---: |
| Z80 cartridge read completes | 11,925 | 12,570 |
| Z80 wait on that read | 45 | 690 |
| Total 68000 wait | 644 | 1,386 |
| Final BUSACK | 13,980 | 14,745 |
| Local, banked, ready | `$5A $A5 $01` | `$5A $A5 $01` |

**Limits.** Board-level timing remains provisional. The scheduler models bus transfers and internal instruction delays, with no per-pin waveform simulation. An idle main bus uses the next clock edge for arbitration. Near-future 68000 accesses, refresh phase at power-on, board-specific DMA corruption, and VDP FIFO stalls still need comparison. The 68000 finishes an instruction even when the host asks for a shorter slice. A deterministic replay proves repeatability within this model.

On the 68000, preserve X separately from C, distinct user and supervisor stacks, the interrupt mask, pending interrupts and prefetch state. Cover the original addressing modes, PC-relative displacements, MOVEM ordering, read-modify-write operations and variable multiply/divide timings. Exercise privilege, illegal instruction, divide-by-zero, address error, STOP wake and RTE paths. An unimplemented legal instruction must be distinguishable from an illegal opcode.

### Z80 ownership and banking

Use Sega’s system I/O section with [Plutiedev’s Z80 startup sequence](https://www.plutiedev.com/using-the-z80) and the [bus controller implementation](https://github.com/ekeeke/Genesis-Plus-GX/blob/2499cd3e3d1d8b7d0130d8b2825adb4cc608b2c0/core/genesis.c#L462-L564). For a test upload, assert reset with `$0000` at `$A11200`, request the bus with `$0100` at `$A11100` and release reset with `$0100` at `$A11200`. Check that BUSREQ read bit 8 is clear before writing sound RAM by byte. Pulse reset with sufficient time for the sound hardware, release reset, then clear the request so the Z80 can run. Exercise the running and reset-held cases separately.

| Z80 address | Device |
| --- | --- |
| `$0000–$1FFF`, `$2000–$3FFF` | 8 KiB sound RAM and its mirror |
| `$4000–$4003` | YM2612 address and data pairs for two register banks |
| `$6000` | Serial bank register. Shift in bit 0 of each write. |
| `$7F00–$7FFF` | VDP ports, including PSG at `$7F11` |
| `$8000–$FFFF` | 32 KiB window into the 68000 address space, with access restrictions |

For each bank write, compute `bank = (bank >>> 1) | ((data & 1) << 8)`. Nine writes, least significant bit first, select address bits A15–A23. Resolve a window access to `(bank << 15) | (address & 0x7fff)`. Use [Z80-specific decoding](https://github.com/ekeeke/Genesis-Plus-GX/blob/2499cd3e3d1d8b7d0130d8b2825adb4cc608b2c0/core/memz80.c#L115-L218) so reads and writes can have different permissions.

**[Handoff test](../tests/sound.test.mjs)** — Run `npm run handoff` to see the event timeline. Generate a 64 KiB cartridge with `$A5` at offset `$8123`. The uploaded Z80 program writes one followed by eight zeroes to the bank register, reads `$8123` and stores the result at `$1FFE`. Write a ready flag last and halt. After reacquiring the bus, the 68000 should see `$A5` at `$A01FFE`. The [fixture](../scripts/fixture.mjs) also stores `$5A` at `$1FFC` and `$01` at `$1FFF`. The 68000 copies these three bytes to the corresponding offsets of `$FF0000`. The test restores sound RAM, CPU state, timing, bank and line state after the fourth bank write. A suspended instruction is reconstructed by feeding its completed inputs back into the decoder without repeating external writes. Restore this sound-only snapshot alongside the same 68000 and DMA timeline.

Without a grant the main CPU reads `$FF` from the sound window and writes have no effect. Z80 bus cycles to the VDP use the same ports and FIFO as the 68000. The FM address and data ports share the mixer with the 68000. Banked work RAM is write-only in this model. These cases need hardware comparison as the device map expands.

## Video

The first profile implements NTSC Mode 5 with progressive output and double-resolution interlace. For register fields and memory formats, see the [Genesis Software Manual, part II](#hardware-references) and the [VDP command reference](https://www.plutiedev.com/vdp-commands). The numbers below describe the current timing model. Confirmation on a physical console remains open.

### Ports and transfers

The [VDP](../src/vdp.ts) owns 64 KiB of VRAM, 64 color words in CRAM and 40 vertical scroll words in VSRAM. Writes to `$C00004` select a register or assemble a two-word command. The data port at `$C00000` uses the selected address and the auto-increment in register 15. A byte write drives both lanes. The Z80 can access these ports through `$7F00`. A status read clears the half-command latch and sprite flags. Debugger peeks preserve them.

Each of the four FIFO entries retains its destination, command and data until serviced. A VRAM word needs two slots. A CRAM or VSRAM word needs one. A read command starts a prefetch and each data read schedules the next one. In the H32 [CPU tests](../tests/vdp.test.mjs), the fifth VRAM write waits 399 ticks and completes at tick 511. A read behind a queued write waits 889 ticks and completes at tick 973.

| Mode | Active slots per line | Blanked VRAM slots | Blanked CRAM/VSRAM memory DMA words |
| --- | --- | --- | --- |
| H32 | 16 | 166 | 161 |
| H40 | 18 | 204 | 198 |

[Video timing](../src/videoTiming.ts) uses the [active slot positions and blanked rates](https://github.com/ekeeke/Genesis-Plus-GX/blob/2499cd3e3d1d8b7d0130d8b2825adb4cc608b2c0/core/vdp_ctrl.c#L170-L194) from Genesis Plus GX. Blanked slots are evenly spaced approximations. Display disable and vertical blanking both use the blanked rates.

- **Memory DMA** reads words from cartridge or work RAM, holds the main bus and writes to the selected video memory. The low 16 source word bits wrap within the bank.
- **VRAM fill** queues the initial CPU word. Subsequent slots write its high byte at the incremented destination with address bit zero inverted.
- **VRAM copy** spends two slots per byte on the source and destination. Both VRAM-only modes leave the main bus available.

Length zero represents 65,536 units. The [transfer tests](../tests/vdp.test.mjs) check busy status, wraparound, destination contents and completion for both widths. See also the [DMA implementation reference](https://github.com/ekeeke/Genesis-Plus-GX/blob/2499cd3e3d1d8b7d0130d8b2825adb4cc608b2c0/core/vdp_ctrl.c#L3167-L3258).

### Beam and interrupts

A frame has 262 lines of 3,420 master ticks. Line 0 starts at tick 0. The horizontal interrupt counter reloads from register 10 and counts down through line 224. After the final blank line reloads the counter, the next frame includes line zero. Register 10 set to zero generates 225 requests per complete frame with prompt acknowledgement. Register 0 enables level 4. The VDP publishes the completed image at line 224, tick 766,080 within the frame. The vertical request follows at offset 770 in H32 or 788 in H40. Register 1 enables level 6. Acknowledging level 6 exposes a pending level 4. The independent Z80 interrupt runs from the vertical request until line 225 even if the 68000 interrupt is masked.

The H/V port at `$C00008` follows the [counter discontinuities](https://github.com/ekeeke/Genesis-Plus-GX/blob/2499cd3e3d1d8b7d0130d8b2825adb4cc608b2c0/core/hvc.h#L144-L177) and can be frozen with register 0. Width changes take effect for draw and vertical interrupt timing on the next line. The tests check the [blanking edges](https://github.com/ekeeke/Genesis-Plus-GX/blob/2499cd3e3d1d8b7d0130d8b2825adb4cc608b2c0/core/vdp_ctrl.c#L57-L64), [Z80 pulse](https://github.com/ekeeke/Genesis-Plus-GX/blob/2499cd3e3d1d8b7d0130d8b2825adb4cc608b2c0/core/system.c#L491-L525), STOP wakeup and interrupt return. Pass `videoTrace` to `Genesis` to record frame, DMA, stall and interrupt events with their line and tick.

### Native frames

The [renderer](../src/mode5.ts) samples a line at the end of horizontal blanking, offset 860 in H32 or 872 in H40. In progressive mode it decodes 8 × 8 four-bit tiles, flips and palettes. Plane A and B scroll independently, horizontally by screen, tile row or line and vertically by screen or 16-pixel column. The window replaces plane A without scrolling. A zero color index lets the next layer show through. Equal priorities favor sprites, then A or the window, then B, with the backdrop last.

| Mode | Visible pixels | Sprite entries | Sprites per line | Sprite dots per line |
| --- | --- | --- | --- | --- |
| H32 | 256 × 224 | 64 | 16 | 256 |
| H40 | 320 × 224 | 80 | 20 | 320 |

Linked sprites use column-major tiles. Clipped and transparent sprites spend fetch bandwidth. The [rendering tests](../tests/render.test.mjs) separate dot exhaustion from count overflow and cover zero-X masking, overlap, collision and priority. The renderer reads the sprite table directly. Hardware sprite caching, mid-line effects and shadow/highlight remain open.

**Interlace mode 2** — When register 12 bits 2 and 1 are both set, [planes and the window](https://github.com/ekeeke/Genesis-Plus-GX/blob/2499cd3e3d1d8b7d0130d8b2825adb4cc608b2c0/core/vdp_render.c#L2161-L2225) use 8 × 16 patterns with ten-bit indices. The horizontal scroll table still advances once per field line. [Sprites](https://github.com/ekeeke/Genesis-Plus-GX/blob/2499cd3e3d1d8b7d0130d8b2825adb4cc608b2c0/core/vdp_render.c#L4575-L4600) use ten-bit Y coordinates biased by 256. The [vertical counter](https://github.com/ekeeke/Genesis-Plus-GX/blob/2499cd3e3d1d8b7d0130d8b2825adb4cc608b2c0/core/vdp_ctrl.c#L1463-L1473) doubles the line number and exposes V8 on V0. Status bit 4 identifies the odd field.

The scheduler retains 224 active lines per field and the same interrupt and audio cadence. For each line the renderer samples both rows at the current scroll position to avoid combing during movement. Only the active field sets sprite status. The browser displays the resulting 256 × 448 or 320 × 448 image at the same aspect ratio and returns to 224 rows when the mode clears. This approximates the display without modeling half-line timing.

`Genesis.runFrame()` returns the latest completed image at an instruction boundary. Each image has a fresh row-major RGBA buffer with three-bit channels expanded to 0–255 and alpha 255. Run `npm run video` to boot [Signal Point](../scripts/video-cartridge.mjs). The cartridge uploads [original artwork](../scripts/coast.mjs) through VDP ports with the display blank, then enables it for frame 2. The SHA-256 covers only the unscaled pixel bytes.

| Image | RGBA SHA-256 |
| --- | --- |
| 256 × 224 | `aa51721327d6f29311280f2806cfca9ac7776978c87e0333b4035092f3338d04` |
| [320 × 224](signal-point.png) | `b22bf12daa28dfc85a63f72eda4b166273769e5b0422ef3f2d6345e066e87a29` |

The width-switching test cartridge handles a vertical interrupt, changes register 12 and uploads a window map with the new stride. Frame 3 must match the other width’s hash while the retained frame 2 stays unchanged. These hashes detect regressions in the emulator and fixture. They are generated locally.

## Controllers

Configure TH as an output with bit 6 of the control register. Combine driven outputs with active-low input pins. For the basic pad, sample the low six bits after each TH transition as described in [the controller tables](https://www.plutiedev.com/controllers).

| TH | D5 | D4 | D3 | D2 | D1 | D0 | Idle mask |
| --- | --- | --- | --- | --- | --- | --- | --- |
| High | C | B | Right | Left | Down | Up | `$3F` |
| Low | Start | A | 0 | 0 | Down | Up | `$33` |

Use `machine.bus.io.setPad(1, { right: true, a: true })` or pass `null` to disconnect. Port 1 starts connected and port 2 starts disconnected. Hold Right and A together. Expect `$37` high and `$23` low after masking by `$3F`. Test both ports independently. Enable the extended protocol with `machine.bus.io.setSixButton(1, true)`. Both ports count rising edges independently in emulated time. Holding a button or refreshing input does not reset the counter.

| Six-button handshake | D5–D0 |
| --- | --- |
| Third TH low | Start, A, 0, 0, 0, 0 |
| Next TH high | C, B, Mode, X, Y, Z |
| Fourth TH low | Start, A, 1, 1, 1, 1 |
| Following high | Normal high response |

The pad returns to the initial phase after approximately 1.5 ms without a rising edge. This timeout is a model parameter. For the sequence see [Sega’s six-button specification](#hardware-references), [Genesis Plus GX controller logic](https://github.com/ekeeke/Genesis-Plus-GX/blob/2499cd3e3d1d8b7d0130d8b2825adb4cc608b2c0/core/input_hw/gamepad.c#L128-L175) and [our controller tests](../tests/io.test.mjs).

The [browser adapter](../controllers.js) polls focused pages for new presses, including controllers with an empty mapping string. The profile key uses the browser’s controller ID, mapping type and button/axis counts. Identical devices presenting the same ID and shape share a profile. Automatic selection follows the last active controller. Pinned selection waits for the matching profile. Physical button order depends on the device and browser. The [setup guide](../README.md#gamepad-setup) lists the browser defaults for both layouts. A stored profile takes priority. The [mapping tests](../tests/gamepads.test.mjs) also replay the different button order from a live Linux joystick test on a raw `0079:0011` device.

The guided button test locks to the current controller, waits for release between steps and rejects simultaneous or duplicate inputs. A disconnect, focus loss or cancellation discards the draft. Applying a complete layout updates the profile and pad type. L/R have no dedicated Genesis lines and remain available for manual assignment.

Host Pause suspends emulated time. Start is a pad input. Reset acts on the machine. Eject stops playback and returns to standby. Battery storage is pending. Route physical keys, gamepads and pointers through one held-button state. Releasing one source must leave another held source active.

## Sound

Writes from either CPU advance the [mixer](../src/mixer.ts) to the bus completion tick before changing a chip register. `Genesis.step()`, `runTicks()` and `runFrame()` finish any remaining interval. Call `machine.audio.drain()` to obtain interleaved left/right `Float32Array` samples before volume and mute. The default output rate is 48 kHz. Set `sampleRate` in the constructor to match the host.

### YM2612

The [FM model](../src/ym2612.ts) follows the [Sega sound manual](#hardware-references) and the [YM2612 register guide](https://www.plutiedev.com/ym2612-registers). Z80 ports `$4000/1` and `$4002/3` access the two register banks. The 68000 sees the same ports through `$A04000–03` while it owns the sound bus. Writing the frequency low byte commits the upper pitch bits. Each of six channels has four operators, a feedback path, one of eight routing algorithms and independent left/right enables. Channel 3 can use per-operator pitch. Register `$2B` switches channel 6 to the unsigned 8-bit DAC at `$2A`.

The internal sample period is 1,008 master ticks. Timer A counts `1024 − A` periods. Timer B counts `16 × (256 − B)`. Register `$27` independently starts and stops each counter, gates flag generation and clears flags. Status polls also report a modeled 1,344-tick busy interval after data writes. Resetting the sound processor resets the FM chip.

This is a sample-based approximation. Envelope rates, detune, feedback, LFO modulation, SSG envelopes and busy timing still need comparison against hardware. CSM key pulses, analog filtering, DAC nonlinearity and operator pipeline delays are outside this model.

### PSG and mixing

The [PSG](../src/psg.ts) accepts latch and continuation writes through `$C00011` or `$7F11`. It has three square channels and a 16-bit shift register with periodic and white noise modes. Tone 2 can supply the noise rate. Divider steps take 240 master ticks. See the [PSG programming guide](https://www.plutiedev.com/psg) for channel selection, attenuation and period fields.

The mixer advances FM in native periods and takes the latest stereo sample at each output boundary. It centers PSG output, reserves headroom and carries fractional sample time between calls using integer arithmetic. An undrained queue retains the most recent second. The [audio tests](../tests/audio.test.mjs) check divider periods, noise states, keyed pitches and release, routing, panning, special mode, timers, DAC output, both processors and pre-volume hashes for 44,100 and 48,000 Hz. The hashes check repeatability within this model.

### Browser playback

`npm run build` compiles the strict core for Node and bundles [app.js](../app.js) and the same TypeScript sources into `dist/app.js` with esbuild. The classic script works on `file://`. Cartridge bytes stay in memory. A replacement must pass parsing, reset and its first frame before replacing the session. A selection token prevents an older read completing after a new selection, reset or eject. Later runtime faults stop the machine and show the failing access.

Elapsed animation timestamps supply master ticks. A callback catches up by at most 65 ms after a stall. The host displays the latest completed frame at the existing screen aspect ratio. It queues Web Audio buffers with a 45 ms starting lead, discards an excessive backlog above 150 ms and changes volume through a gain node. Leaving the window, pausing, replacing, resetting and ejecting clear queued sound and held controls. Heavy host load can still interrupt audio.

### Gameplay replay

The [local replay command](../scripts/replay.mjs) takes a cartridge path, frame count and mode. The example paths are placeholders for local files.

```sh
npm run replay -- "roms/example.bin" 1320 repeat
npm run replay -- "roms/example.bin" 1320 idle
npm run replay -- "roms/example.bin" 17978 once
npm run replay -- "roms/diagnostic.bin" 1080 diagnostic
```

The default input schedule uses zero-based frame indices. It presses Start on 145–155 and 610–624, holds Right from 850 and presses C for the first 15 frames of each 90-frame interval beginning at 900. `idle` retains just the Start presses. `repeat` reboots and compares both complete streams by SHA-256, sample count, peak, writes and master ticks. `once` uses the same input without the second run.

A Sonic run of 17,978 frames produced 14,400,826 stereo sample pairs at 48 kHz over 16,108,877,197 master ticks. At each frame boundary, the ideal sample count minus the actual count was at least zero and less than one. This measures emulated time only. See the [Milestone 4 checks](PLAN.md#4-make-a-cartridge-playable) for the scope of browser testing.

`diagnostic` navigates to Automatic Tests in [Retro Regen v0.1.9](https://retroregen.com/test-suites/retro-regen-sega-genesis-test-suite/). The verified ROM SHA-256 is `77d3c93a9aa15105923b839131332b299ff618dd4f2839a011901ea949eb1aa7`. The final report was read from the rendered screen. The replay prints hashes and measurements without interpreting the report. The cartridge is external.

## Persistence and repeatability

Keep battery data separate from snapshots. Validate SRAM start, end, capacity and connected byte lanes before mapping. Model EEPROM protocols and larger banked cartridges as separate board types. Avoid identifying a board by filename.

Key battery data by normalized cartridge hash and board. Include a format version, profile, cartridge and optional firmware hashes in each save slot. Serialize both CPUs, RAM, VDP memories, buffered commands, FIFO, beam, DMA, IRQs, bus ownership, bank latch, sound phases and timers, controller phases and clock remainders. Exclude the DOM, Web Audio queue and display filters.

Decode a restore into a candidate machine. Reject corrupt, incompatible or wrong-game data before replacing the running session. Keep a failed battery write recoverable. Bind every asynchronous save to the original session so a late completion cannot overwrite another cartridge. Verify restore with an input replay and compare state, raw pixels and pre-volume audio at each frame.
