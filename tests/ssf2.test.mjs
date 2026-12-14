import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCartridge } from "../dist/cartridge.js";
import { Genesis } from "../dist/genesis.js";
import { interleave, testCartridge } from "../scripts/fixture.mjs";

const page = 0x80000;

function cartridge() {
    const rom = testCartridge(10 * page);
    rom.set(Buffer.from("GM T-12056 -00"), 0x180);
    new DataView(rom.buffer).setUint32(0x1a4, 8 * page - 1);
    return rom;
}

test("SSF2 identifies the full payload across raw and SMD layouts", () => {
    const rom = cartridge();
    const { info } = parseCartridge(rom);
    assert.equal(info.mapper, "ssf2");
    assert.deepEqual(info.warnings, []);
    const smd = parseCartridge(interleave(rom)).info;
    assert.equal(smd.layout, "smd");
    assert.equal(smd.sha256, info.sha256);
    rom[rom.length - 1] = 1;
    const changed = parseCartridge(rom).info;
    assert.notEqual(changed.sha256, info.sha256);
    assert.equal(changed.calculatedChecksum, info.calculatedChecksum + 1);
    assert.deepEqual(changed.warnings, ["ROM checksum mismatch"]);

    rom.fill(0, 0x180, 0x18e);
    rom.set(Buffer.from("SUPER STREET FIGHTER2"), 0x120);
    assert.equal(parseCartridge(rom).info.mapper, "ssf2");
});

test("the 5 MiB exception requires a complete recognized board and a reachable reset vector", () => {
    const rom = cartridge();
    assert.throws(() => parseCartridge(rom.subarray(0, 8 * page)), /complete 5 MiB/);
    new DataView(rom.buffer).setUint32(4, 8 * page);
    assert.throws(() => parseCartridge(rom), /Reset PC/);
    const other = testCartridge(10 * page);
    assert.throws(() => parseCartridge(other, { filename: "Super Street Fighter II.md" }), /4 MiB/);
    other.fill(0, 0x100, 0x110);
    assert.throws(() => parseCartridge(other, { allowHeaderless: true }), /4 MiB/);
});

test("SSF2 switches independent slots, keeps the vector page fixed and restores the boot map", () => {
    const rom = cartridge();
    for (let i = 1; i < 10; i++) {
        rom[i * page] = i;
        rom[(i + 1) * page - 1] = 0x80 | i;
    }
    const machine = new Genesis(rom);
    const { bus } = machine;
    for (let i = 1; i < 8; i++) assert.equal(bus.read8(i * page), i);
    bus.write8(0xa130f1, 8);
    assert.equal(bus.read32(4), 0x200);
    bus.write16(0xa130f2, 0xab08);
    bus.write8(0xa130ff, 0x19);
    assert.equal(bus.read8(page), 8);
    assert.equal(bus.read8(2 * page - 1), 0x88);
    assert.equal(bus.read8(2 * page), 2);
    assert.equal(bus.read8(7 * page), 9);
    assert.equal(bus.read8(8 * page - 1), 0x89);
    assert.throws(() => bus.read8(8 * page), /Unmapped read/);
    bus.write8(0xa130fd, 10);
    assert.equal(bus.read16(6 * page), 0xffff);
    assert.throws(() => machine.loadROM(testCartridge(10 * page)), /4 MiB/);
    assert.equal(machine.bus.read8(page), 8);
    bus.resetDevices();
    for (let i = 1; i < 8; i++) assert.equal(bus.read8(i * page), i);
    bus.write8(0xa130ff, 8);
    machine.loadROM(rom);
    assert.equal(machine.bus.read8(7 * page), 7);
    machine.loadROM(testCartridge());
    assert.throws(() => machine.bus.write8(0xa130ff, 8), /Unmapped write/);
});

test("68000 instruction fetches, Z80 bank reads and VDP DMA see the same SSF2 page", () => {
    const rom = cartridge();
    rom.set([
        0x13, 0xfc, 0, 8, 0, 0xa1, 0x30, 0xf3, // MOVE.B #8,($A130F3).L
        0x4e, 0xf9, 0, 8, 0, 0                  // JMP ($080000).L
    ], 0x200);
    rom.set([0x70, 0x2a, 0x60, 0xfe], 8 * page); // MOVEQ #42,D0 / BRA.S *
    const machine = new Genesis(rom);
    machine.step();
    machine.step();
    machine.step();
    assert.equal(machine.cpu.d[0], 42);

    const { sound, vdp } = machine.bus;
    const bank = page >>> 15;
    for (let i = 0; i < 9; i++) sound.write(0x6000, (bank >>> i) & 1);
    assert.equal(sound.read(0x8001), 42);

    // Transfer one word from $080000 to VRAM offset zero.
    for (const word of [0x8114, 0x8f02, 0x9301, 0x9400, 0x9500, 0x9600, 0x9704, 0x4000, 0x0080]) {
        vdp.write(4, word);
    }
    machine.step();
    assert.deepEqual([...vdp.vram.slice(0, 2)], [0x70, 42]);
});

test("a save restores bank selectors without serializing any ROM pages", () => {
    const rom = cartridge();
    rom[9 * page] = 0x95;
    const machine = new Genesis(rom);
    machine.bus.write8(0xa130ff, 9);
    const saved = machine.saveState();
    assert.ok(saved.length < 160000);
    machine.bus.write8(0xa130ff, 7);
    machine.loadState(saved);
    assert.equal(machine.bus.read8(7 * page), 0x95);
});
