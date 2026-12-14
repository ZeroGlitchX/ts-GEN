# ts-GEN technical design

[README](../README.md) · [Implementation plan](PLAN.md) · [First CPU test](#first-cpu-test)

**Status** — Milestone 1 implements cartridge loading, part of the 68000 bus, direct reset and two instruction forms in Node. The browser remains a separate preview. The later device descriptions and timing targets guide future work.

## What exists today

[The page](../index.html) shows [original 320 × 224 standby art](../assets/standby.png) inside the handheld. [The stylesheet](../styles.css) implements the responsive shell, display filters and two themes. [The preview script](../mock.js) manages file metadata, button tones, preferences and held inputs from keyboard, pointer and gamepad. It leaves the file contents untouched. The page does not import the core yet.

| Implemented module | Scope and limits |
| --- | --- |
| [cartridge.ts](../src/cartridge.ts) | Owns the normalized payload, header, reset checks, warnings and SHA-256 identity. Extra memory is metadata only. |
| [bus.ts](../src/bus.ts) | Big-endian byte and word access, paired reads, 24-bit addresses, linear ROM and mirrored work RAM. Misaligned words, ROM writes and unmapped devices stop with diagnostics. |
| [m68k.ts](../src/m68k.ts) | Loads A7 and PC through four bus reads. Implements `MOVE.W #imm,(absolute).L` and `BRA.S` with nonzero byte displacement. Other instructions stop at the faulting PC. |
| [genesis.ts](../src/genesis.ts) | Builds a candidate machine before replacing the active one and converts CPU clocks to master ticks. |

After `npm run build`, a Node caller can use the core directly.

```js
import { Genesis } from "./dist/genesis.js";
import { testCartridge } from "./scripts/fixture.mjs";

const machine = new Genesis(testCartridge(), { trace: event => console.log(event) });
machine.step();
machine.step();
console.log(machine.cpu.pc, machine.bus.peek16(0xe00000), machine.masterTicks);
```

Each successful bus transaction reports its kind, width, physical address and value. Instruction events follow their accesses and include the starting PC, opcode, next PC, instruction cost and cumulative CPU clocks. Debugger peeks are silent. Timing is per instruction. Prefetch, individual bus phases, external waits and vector 3 exception dispatch remain open. Faults stay latched until reset or cartridge replacement.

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
| `src/genesis.ts`, `src/clock.ts` | Profile, power, events and device synchronization | Splitting an interval into small steps gives identical state |
| `src/cartridge.ts` | Normalize bytes, inspect header, select board and hash payload | One payload across four file variants |
| `src/m68k.ts`, `src/bus.ts` | Registers, decoder, exceptions, byte lanes and wait states | Vector reads, word store and RAM alias |
| `src/z80.ts`, `src/soundBus.ts` | Sound program execution, bus ownership and bank mapping | Upload, exchange signatures and halt |
| `src/vdp.ts` | Ports, beam, IRQs, DMA and frame composition | One pattern written through the data port |
| `src/ym2612.ts`, `src/psg.ts`, `src/mixer.ts` | Timed chip writes and stereo output | Separate channel recordings and a DAC ramp |
| `src/io.ts` | Version register, pin directions and controller protocols | Read one held button in each TH phase |
| `src/state.ts`, `src/replay.ts` | Versioned snapshots, cartridge identity and input timestamps | Restore mid-frame and repeat the next 120 frames |

The core takes bytes, a hardware profile and timestamped input. It returns native pixels, audio and optional trace events. Node and the browser must use the same core. Keep file access, DOM APIs, wall time and storage in the host. Provide a side-effect-free debugger peek so inspecting the VDP cannot consume a read or clear a flag.

**What carries over from ts-SMS** — Evaluate `z80.ts`, `z80Flags.ts` and their tests with a Genesis bus adapter. The current SMS PSG combines tone generation with SMS timing and optional YM2413 audio. Isolate the tone and noise logic and verify it independently. The Genesis needs a new YM2612, a new Mode 5 video path, a different cartridge bus and a 68000. Keep the new repo buildable without a sibling checkout.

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

| 68000 address | Planned behavior |
| --- | --- |
| `$000000–$3FFFFF` | Up to 4 MiB of linear ROM. Any smaller-ROM mirrors and save overlays belong to the cartridge board. |
| `$A00000–$A0FFFF` | Z80 address window, gated by bus ownership and reset. Decode individual devices on the sound bus. |
| `$A10001` | Version. Bit 7 selects overseas, bit 6 PAL, low nibble hardware version. Start with overseas NTSC, revision zero. |
| `$A10003 / $A10005` | Data ports 1 and 2. Direction registers at `$A10009 / $A1000B`. |
| `$A11100 / $A11200` | Z80 bus request and reset. Word bit 8 corresponds to bit 0 of the even-addressed byte. |
| `$C00000 / $C00004 / $C00008` | VDP data, control or status, and H/V counter. Decode mirrors and byte behavior per port. |
| `$C00011` | PSG byte write |
| `$E00000–$FFFFFF` | 64 KiB work RAM, indexed by the low 16 address bits. See [RAM mapping](https://github.com/ekeeke/Genesis-Plus-GX/blob/2499cd3e3d1d8b7d0130d8b2825adb4cc608b2c0/core/genesis.c#L101-L113). |

This map lists the first supported devices. Keep open bus, ignored writes and stalled accesses distinct. During development, trace an unresolved address with the bus owner, PC, width and tick. Avoid making every unmapped read return zero.

Cold power-on selects a board and loads the initial supervisor stack pointer and program counter from cartridge offsets `$0` and `$4`. Separate power-on from the console Reset button and the privileged 68000 RESET instruction. Reserve a later TMSS profile for firmware mapping, version detection and VDP unlock tests. The first profile needs no boot ROM.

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

[Motorola’s timing tables](https://www.nxp.com/docs/en/reference-manual/MC68000UM.pdf#page=118) 8-2 and 8-9 give 20 and 10 CPU clocks respectively. The test budget is **30 clocks, or 210 master ticks**, excluding reset, initial prefetch setup and external waits. Repeat with an odd destination and verify a vector 3 address error and unchanged RAM once exception handling is available.

## Processor and time

Use one integer master clock. The initial values below follow the [Genesis Plus GX clock constants](https://github.com/ekeeke/Genesis-Plus-GX/blob/2499cd3e3d1d8b7d0130d8b2825adb4cc608b2c0/core/system.h#L61-L66), [FM clock](https://github.com/ekeeke/Genesis-Plus-GX/blob/2499cd3e3d1d8b7d0130d8b2825adb4cc608b2c0/core/sound/sound.c#L43-L44), [PSG divider](https://github.com/ekeeke/Genesis-Plus-GX/blob/2499cd3e3d1d8b7d0130d8b2825adb4cc608b2c0/core/sound/psg.c#L47) and Sega’s display modes. They describe the standard non-interlaced NTSC target. Treat exact phase relationships as a measurement task.

| Event | Master ticks or frequency |
| --- | --- |
| NTSC master | 53,693,175 Hz |
| 68000 and YM2612 input | 7 ticks per clock, approximately 7.67045 MHz |
| Z80 and PSG input | 15 ticks per clock, 3.579545 MHz |
| Standard scanline | 3,420 ticks, 228 Z80 T-states and a fractional 68000 budget |
| Frame | 262 lines, 896,040 ticks, approximately 59.92274 Hz |

Advance each device to the timestamp of an observable access. Keep divider remainders across lines and frames. A DMA bus hold can delay the 68000 while the beam and sound continue. Model bus request, grant, transfer completion and interrupt sampling as separate events. Record how events at the same tick are ordered. Test one whole frame against the same interval sliced at arbitrary ticks, including the middle of a transfer.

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

**Handoff test** — Generate a 64 KiB cartridge with `$A5` at offset `$8123`. The uploaded Z80 program writes one followed by eight zeroes to the bank register, reads `$8123` and stores the result at `$1FFE`. Write a ready flag last and halt. After reacquiring the bus, the 68000 should see `$A5` at `$A01FFE`. Log grants and stalls. A snapshot taken after the fourth bank write must reproduce the same result.

## Video

Start with Mode 5, 64 KiB VRAM, 64 color words in 128 bytes of CRAM and 40 vertical scroll words in 80 bytes of VSRAM. Track the two-word command latch, read buffer, auto-increment, four-word FIFO and H/V counters independently. Synchronize reads and writes with the beam. The fifth queued write must wait if no slot has drained.

| Mode | Visible pixels | Sprite entries | Sprites per line | Sprite dots per line |
| --- | --- | --- | --- | --- |
| H32 | 256 × 224 | 64 | 16 | 256 |
| H40 | 320 × 224 | 80 | 20 | 320 |

Decode 8 × 8 tiles at four bits per pixel. Combine plane B, plane A with its window replacement, linked sprites and backdrop using priority, flips, transparency and palette selection. Budget sprite count and fetched width separately. Test both limits with narrow and wide sprites. Verify collision, overflow and masking before expanding to shadow/highlight and interlace.

Model memory-to-VDP DMA, VRAM fill and VRAM copy separately. Track source, destination, remaining count, increment, busy flag and transfer slots. Only a transfer using the main bus needs to take it from the 68000. Test active and blanked display, wraparound and a busy status read between two writes.

Use 68000 autovectors at levels 6 for vertical, 4 for horizontal and later 2 for external interrupts. Keep the Z80 vertical interrupt separate. Check reload timing, simultaneous requests, masking and acknowledgement. Log the exact line and tick of the first mismatch.

**First frame test** — Upload one asymmetric tile and two palette entries through VDP ports. Draw normal and flipped copies with a sprite crossing a window boundary. Put different colors behind transparent pixels. Check selected raw pixels and a complete frame hash before the browser applies scaling or filters.

## Controllers

Configure TH as an output with bit 6 of the control register. Combine driven outputs with active-low input pins. For the basic pad, sample the low six bits after each TH transition as described in [the controller tables](https://www.plutiedev.com/controllers).

| TH | D5 | D4 | D3 | D2 | D1 | D0 | Idle mask |
| --- | --- | --- | --- | --- | --- | --- | --- |
| High | C | B | Right | Left | Down | Up | `$3F` |
| Low | Start | A | 0 | 0 | Down | Up | `$33` |

Hold Right and A together. Expect `$37` high and `$23` low after masking by `$3F`. Test both ports independently. The six-button profile must count TH transitions in emulated time, identify the extended pad, expose Mode / X / Y / Z and return to the normal phase after timeout.

Host Pause suspends emulated time. Start is a pad input. Reset acts on the machine. Eject flushes pending battery data, stops playback and returns to standby. Route physical keys, gamepads and pointers through one held-button state. Releasing one source must leave another held source active.

## Sound

Timestamp every port write from either processor. Advance the chip to the write time before applying the new value.

- **YM2612** — Six FM channels, four operators each, algorithms, feedback, envelopes, LFO, panning, timer flags, busy timing and channel 3 special mode. Route DAC samples through channel 6 when enabled. Compare a keyed note, a timed release, a left-only tone, timer overflow and a DAC ramp.
- **PSG** — Three square-wave channels and a noise channel. Verify latch/data writes, attenuation, divider behavior and the noise shift register. Compare a known period and a fixed-length noise sequence.
- **Mixer** — Combine stereo FM and centered PSG with headroom. Accumulate fractional sample time using the actual output rate. Compare pre-volume sample hashes and sample counts at 44.1 and 48 kHz. Mute and volume only affect output gain.

The browser should unlock audio on user interaction, queue bounded blocks and discard stale samples after pause, reset, restore or eject. Drive emulation from elapsed master ticks. The refresh rate of the host display must never set the console speed.

## Persistence and repeatability

Keep battery data separate from snapshots. Validate SRAM start, end, capacity and connected byte lanes before mapping. Model EEPROM protocols and larger banked cartridges as separate board types. Avoid identifying a board by filename.

Key battery data by normalized cartridge hash and board. Include a format version, profile, cartridge and optional firmware hashes in each save slot. Serialize both CPUs, RAM, VDP memories, buffered commands, FIFO, beam, DMA, IRQs, bus ownership, bank latch, sound phases and timers, controller phases and clock remainders. Exclude the DOM, Web Audio queue and display filters.

Decode a restore into a candidate machine. Reject corrupt, incompatible or wrong-game data before replacing the running session. Keep a failed battery write recoverable. Bind every asynchronous save to the original session so a late completion cannot overwrite another cartridge. Verify restore with an input replay and compare state, raw pixels and pre-volume audio at each frame.
