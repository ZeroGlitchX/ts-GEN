import { test } from "node:test";
import assert from "node:assert/strict";
import { Genesis } from "../dist/genesis.js";
import { interleave, testCartridge } from "../scripts/fixture.mjs";

const base = 0x200000, control = 0xa130f1;

function parallel(type, start, end, size = 0x4000) {
    const rom = testCartridge(size);
    const header = new DataView(rom.buffer);
    rom.set(Buffer.from("RA"), 0x1b0);
    header.setUint16(0x1b2, type);
    header.setUint32(0x1b4, start);
    header.setUint32(0x1b8, end);
    return rom;
}

test("a byte store enables the odd SRAM lane and a word store can write-protect it", () => {
    const rom = parallel(0xf820, base + 1, base + 0x3ff, base);
    rom.set([0x13, 0xfc, 0, 1, 0, 0xa1, 0x30, 0xf1], 0x200); // MOVE.B #1,($A130F1).L
    const machine = new Genesis(interleave(rom));
    const { bus } = machine;
    bus.write8(control, 0);
    bus.write8(base + 1, 0x42);
    assert.equal(bus.read16(base), 0xff); // mirrored reset vector
    machine.step();
    assert.equal(machine.cpu.pc, 0x208);
    assert.equal(bus.read16(base), 0xffff);
    bus.write16(base, 0x1234);
    bus.write8(base, 0x56);
    bus.write8(base + 0x3ff, 0xaa);
    assert.equal(bus.read16(base), 0xff34);
    assert.equal(bus.read16(base + 0x3fe), 0xffaa);
    bus.write16(control - 1, 3);
    bus.write16(base, 0xabcd);
    assert.equal(bus.read16(base), 0xff34);
    bus.write8(control, 0);
    assert.equal(bus.read16(base), 0xff);
    bus.write8(control, 1);
    assert.equal(bus.read16(base), 0xff34);
    assert.throws(() => bus.write8(base + 0x401, 1), /Unmapped write/);
    machine.loadROM(rom);
    assert.equal(machine.bus.read16(base), 0xffff);
});

test("SRAM overlay leaves a larger ROM intact and follows Z80 bank accesses", () => {
    const rom = parallel(0xe020, base, base + 0x1fff, 0x300000);
    rom.set([0xab, 0xcd], base);
    const { bus } = new Genesis(rom);
    assert.equal(bus.read16(base), 0xabcd);
    bus.write16(control - 1, 1);
    bus.write16(base, 0x1234);
    const bank = base >>> 15;
    for (let i = 0; i < 9; i++) bus.sound.write(0x6000, (bank >>> i) & 1);
    assert.equal(bus.sound.read(0x8000), 0x12);
    bus.sound.write(0x8001, 0x56);
    assert.equal(bus.read16(base), 0x1256);
    bus.write8(control, 0);
    assert.equal(bus.read16(base), 0xabcd);
    assert.equal(bus.sound.read(0x8001), 0xcd);
});

test("even-only RAM starts enabled beyond the cartridge and ignores the low lane", () => {
    const { bus } = new Genesis(parallel(0xf020, base, base + 2));
    bus.write16(base, 0x1234);
    bus.write8(base + 1, 0);
    bus.write8(base + 2, 0x56);
    assert.equal(bus.read32(base), 0x12ff56ff);
});

test("unsupported wiring and invalid descriptors leave ordinary bus diagnostics intact", () => {
    for (const [type, start, end] of [
        [0xe840, base, base + 1], [0xe820, base, base + 1], [0xf820, base, base + 1],
        [0xe020, 0, 0xff], [0xe020, base + 2, base + 1], [0xe020, base, base + 0x10001],
        [0xe020, 0x400000, 0x400001]
    ]) {
        const { bus } = new Genesis(parallel(type, start, end));
        assert.throws(() => bus.write8(control, 1), /Unmapped write/);
        assert.throws(() => bus.write16(base, 1), /Unmapped write/);
    }
});

test("an empty lock-on connector hides only the upper ROM mirror of an unpaired board", () => {
    const rom = testCartridge(base);
    const ordinary = new Genesis(rom).bus;
    assert.equal(ordinary.peek16(base + 0x100), 0x5345);
    assert.throws(() => ordinary.write8(control, 0), /Unmapped write/);
    rom.set(Buffer.from("GM MK-1563 -00"), 0x180);
    const { bus } = new Genesis(rom);
    for (const value of [0, 1]) {
        bus.write8(control, value);
        assert.equal(bus.read16(0x100), 0x5345);
        assert.equal(bus.read16(base + 0x100), 0xffff);
        assert.equal(bus.read16(0x3ffffe), 0xffff);
    }
    assert.throws(() => bus.write8(control + 2, 0), /Unmapped write/);
    const full = testCartridge(0x400000);
    full.set(rom);
    full[base] = 0x5a;
    assert.equal(new Genesis(full).bus.read8(base), 0x5a);
});
