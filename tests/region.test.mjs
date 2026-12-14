import { test } from "node:test";
import assert from "node:assert/strict";
import { Genesis } from "../dist/genesis.js";
import { NTSC, PAL, selectTiming } from "../dist/region.js";
import { Vdp } from "../dist/vdp.js";
import { LINE_TICKS as line } from "../dist/videoTiming.js";
import { interleave, testCartridge } from "../scripts/fixture.mjs";

function cartridge(region) {
    const rom = testCartridge();
    rom.set(Buffer.from(region), 0x1f0);
    return rom;
}

test("automatic region selection accepts European fields and preserves the US default", () => {
    for (const code of ["E", "e", "EUR", "Europe", "PAL", "JE", "8", "08", "A", "\x08"]) {
        assert.equal(selectTiming(code), PAL, code);
    }
    for (const code of [undefined, "", "U", "J", "UE", "JUE", "U E", "4", "C", "F", "0xE", "UNKNOWN"]) {
        assert.equal(selectTiming(code), NTSC, code);
    }
});

test("the same normalized cartridge selects PAL on both ports before its first instruction", () => {
    const rom = cartridge("E");
    rom.set([
        0x10, 0x39, 0x00, 0xa1, 0x00, 0x01, // MOVE.B ($A10001).L,D0
        0x32, 0x39, 0x00, 0xc0, 0x00, 0x04  // MOVE.W ($C00004).L,D1
    ], 0x200);
    for (const image of [rom, interleave(rom)]) {
        const m = new Genesis(image, { filename: "unrelated (USA).md" });
        assert.equal(m.timing.masterHz, 53_203_424);
        m.step();
        m.step();
        assert.equal(m.cpu.d[0], 0xe0);
        assert.equal(m.cpu.d[1] & 1, 1);
    }
});

test("timing is per machine and each load can override or redetect the standard", () => {
    const europe = cartridge("E"), us = cartridge("U");
    const m = new Genesis(us, { region: "pal" });
    const other = new Genesis(europe, { region: "ntsc" });
    assert.equal(m.bus.read8(0xa10001), 0xe0);
    assert.equal(other.bus.read8(0xa10001), 0xa0);
    assert.equal(other.vdp.read(4) & 1, 0);
    assert.throws(() => m.loadROM(new Uint8Array(), { region: "ntsc" }));
    assert.equal(m.timing, PAL);
    m.loadROM(us);
    assert.equal(m.timing, NTSC);
    m.loadROM(europe);
    assert.equal(m.timing, PAL);
    assert.equal(other.timing, NTSC);
});

for (const height of [224, 240]) {
    test(`PAL ${height} lines place VBlank, both interrupts and the V counter in a 313-line field`, () => {
        const pulse = [];
        const v = new Vdp({ zIRQ: level => pulse.push([v.tick, level]) }, PAL);
        v.write(4, height === 240 ? 0x816c : 0x8164);
        v.sync(height * line - 1);
        assert.equal(v.peek(4) & 9, 1);
        assert.equal(v.frame, undefined);
        v.sync(height * line);
        assert.equal(v.peek(4) & 9, 9);
        assert.equal(v.frame.height, height);
        assert.equal(v.frame.pixels.length, 256 * height * 4);
        assert.equal(v.frame.pixels.at(-1), 255);
        v.sync(height * line + 769);
        assert.equal(v.interrupt, 0);
        v.sync(height * line + 770);
        assert.equal(v.interrupt, 6);
        v.acknowledge(6);
        const last = height === 240 ? 266 : 258;
        const sample = n => { v.sync(n * line); return v.read(8) >>> 8; };
        assert.deepEqual([255, 256, last, last + 1, 312, 313].map(sample),
            [0xff, 0, last & 255, height === 240 ? 0xd2 : 0xca, 255, 0]);
        assert.deepEqual(pulse, [[height * line + 770, true], [(height + 1) * line, false]]);
        assert.equal(v.peek(4) & 9, 1);
        v.sync((313 + height) * line);
        assert.equal(v.frame.number, 2);
        assert.equal(v.frame.tick, (313 + height) * line);
    });
}

test("PAL can switch between 224 and 240 lines without truncating an existing frame", () => {
    const v = new Vdp({}, PAL);
    v.write(4, 0x8144);
    v.sync(224 * line);
    const first = v.frame;
    v.write(4, 0x814c);
    v.write(4, 0x8c87);
    v.sync((313 + 240) * line);
    assert.equal(v.frame.height, 480);
    assert.equal(v.frame.pixels.length, 320 * 480 * 4);
    assert.equal(first.height, 224);
    v.write(4, 0x8144);
    v.write(4, 0x8c81);
    v.sync((626 + 224) * line);
    assert.equal(v.frame.height, 224);
});

test("PAL frame cadence and audio sample count follow the cartridge clock", () => {
    const m = new Genesis(cartridge("E"), { sampleRate: 44100 });
    const first = m.runFrame();
    for (let i = 1; i <= 6; i++) {
        const frame = m.runFrame();
        assert.equal(frame.tick - first.tick, i * 1_070_460);
        assert.equal(m.audio.frames, Math.floor(m.masterTicks * 44100 / 53_203_424));
    }
    assert.equal(m.audio.drain().length, m.audio.frames * 2);
});
