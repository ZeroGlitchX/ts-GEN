import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { parseCartridge } from "../dist/cartridge.js";
import { Genesis } from "../dist/genesis.js";
import { interleave, testCartridge } from "../scripts/fixture.mjs";

test("two independent SMD blocks and misleading file extensions preserve the raw payload", () => {
    const rom = testCartridge(0x8000);
    rom.set([1, 2, 3, 4], 0x3ffe);
    rom.set([5, 6], 0x7ffe);
    const smd = interleave(rom);
    const id = createHash("sha256").update(rom).digest("hex");
    for (const [filename, bytes, layout] of [
        ["test.md", rom.buffer, "raw"], ["test.bin", rom, "raw"],
        ["test.smd", rom, "raw"], ["test.SMD", smd, "smd"], ["test.bin", smd, "smd"]
    ]) {
        const result = parseCartridge(bytes, { filename });
        assert.equal(result.info.layout, layout);
        assert.equal(result.info.filename, filename);
        assert.equal(result.info.sizeBytes, rom.length);
        assert.equal(result.info.sha256, id);
        assert.deepEqual(result.rom, rom);
    }
    smd[255] ^= 1;
    assert.equal(parseCartridge(smd).info.sha256, id);
    smd[512 + 0x4000] ^= 1;
    assert.notEqual(parseCartridge(smd).info.sha256, id);
});

test("nonzero-offset Node Buffer views are not mutated or retained by the loader", () => {
    const rom = testCartridge();
    const padded = Buffer.concat([Buffer.alloc(3), rom, Buffer.alloc(5)]);
    const input = padded.subarray(3, -5);
    const result = parseCartridge(input);
    assert.deepEqual(new Uint8Array(input), rom);
    input.fill(0);
    assert.deepEqual(result.rom, rom);
});

test("header metadata keeps the product and extra-memory descriptor separate", () => {
    const rom = testCartridge();
    const view = new DataView(rom.buffer);
    rom.set(Buffer.from("SEGA MEGA DRIVE "), 0x100);
    rom.set(Buffer.from("Domestic   "), 0x120);
    rom.set(Buffer.from("Overseas"), 0x150);
    rom.set(Buffer.from("GM 12345678-00"), 0x180);
    rom.set([0x52, 0x41, 0xf8, 0x20], 0x1b0);
    view.setUint32(0x1b4, 0x200001);
    view.setUint32(0x1b8, 0x20ffff);
    const { info } = parseCartridge(interleave(rom));
    assert.deepEqual(info.header, {
        system: "SEGA MEGA DRIVE", domesticTitle: "Domestic", exportTitle: "Overseas",
        product: "GM 12345678-00", region: "U", checksum: 0xa82d,
        romStart: 0, romEnd: 0x3fff, extraMemory: { type: 0xf820, start: 0x200001, end: 0x20ffff }
    });
    assert.deepEqual(info.warnings, []);
});

test("checksum uses actual image length and wraps at 16 bits, with nonfatal diagnostics", () => {
    const rom = testCartridge();
    const view = new DataView(rom.buffer);
    view.setUint32(0x1a4, 0x1fff);
    view.setUint16(0x3ffe, 0xffff);
    const { info } = parseCartridge(rom);
    assert.equal(info.calculatedChecksum, 0xa82c);
    assert.equal(info.sizeBytes, 0x4000);
    assert.deepEqual(info.warnings, ["Image extends beyond declared ROM range", "ROM checksum mismatch"]);
});

test("reject empty images, incomplete words, missing signatures and partial SMD blocks", () => {
    const packed = interleave(testCartridge(0x8000));
    assert.throws(() => parseCartridge(new Uint8Array()), /Empty/);
    assert.throws(() => parseCartridge(testCartridge().subarray(0, 0x201)), /incomplete word/);
    assert.throws(() => parseCartridge(testCartridge().subarray(0, 0x110)), /Truncated/);
    assert.throws(() => parseCartridge(packed.subarray(0, -2)), /Truncated SMD/);
    assert.throws(() => parseCartridge(packed.subarray(0, -0x4000)), /Truncated ROM/);
    const falseHeader = new Uint8Array(0x4200);
    falseHeader.set([0xaa, 0xbb, 6], 8);
    assert.throws(() => parseCartridge(falseHeader, { filename: "false.smd" }), /Missing Sega/);
    packed.set(Buffer.from("SEGA GENESIS    "), 0x100);
    assert.throws(() => parseCartridge(packed), /Ambiguous/);
});

test("headerless programs require explicit opt-in and still undergo vector validation", () => {
    const program = Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 8, 0x60, 0xfe);
    assert.throws(() => parseCartridge(program), /Missing Sega/);
    const machine = new Genesis(program, { allowHeaderless: true });
    assert.equal(machine.cartridge.header, null);
    assert.equal(machine.step(), 10);
    assert.equal(machine.cpu.pc, 8);
    program[7] = 1;
    assert.throws(() => parseCartridge(program, { allowHeaderless: true }), /Reset PC/);
});

test("unsupported boards, incompatible headers and impossible ROM ranges stop loading", () => {
    const rom = testCartridge();
    const view = new DataView(rom.buffer);
    view.setUint32(0x1a4, 0xffffffff);
    assert.throws(() => parseCartridge(rom), /Truncated ROM/);
    view.setUint32(0x1a0, 0x200);
    assert.throws(() => parseCartridge(rom), /Invalid linear ROM range/);
    rom.set(Buffer.from("SEGA 32X        "), 0x100);
    assert.throws(() => parseCartridge(rom, { allowHeaderless: true }), /Unsupported cartridge system/);
    assert.throws(() => parseCartridge(new Uint8Array(0x400201)), /4 MiB/);
    assert.throws(() => parseCartridge(testCartridge(0x400002)), /4 MiB/);
});

test("SSP must be even and the reset PC must reference an aligned word in the image", () => {
    const rom = testCartridge();
    const view = new DataView(rom.buffer);
    view.setUint32(0, 0xffffff);
    assert.throws(() => parseCartridge(rom), /stack pointer/);
    view.setUint32(0, 0);
    assert.equal(parseCartridge(rom).info.initialSSP, 0);
    for (const pc of [0, 0x201, 0x4000, 0xff0000]) {
        view.setUint32(4, pc);
        assert.throws(() => parseCartridge(rom), /Reset PC/);
    }
});

test("a rejected replacement leaves the previous machine and its RAM live", () => {
    const events = [];
    const machine = new Genesis(testCartridge(), { trace: event => events.push(event) });
    machine.step();
    const { bus, cpu, cartridge } = machine;
    const count = events.length;
    assert.throws(() => machine.loadROM(interleave(testCartridge()).subarray(0, -1)), /Truncated/);
    assert.equal(machine.bus, bus);
    assert.equal(machine.cpu, cpu);
    assert.equal(machine.cartridge, cartridge);
    assert.equal(events.length, count);
    assert.equal(machine.bus.peek16(0xff0000), 0x1234);
    assert.equal(machine.step(), 10);
    assert.equal(machine.cpu.clocks, 30);
    machine.loadROM(interleave(testCartridge()));
    assert.equal(machine.cartridge.sha256, cartridge.sha256);
    assert.equal(machine.cartridge.layout, "smd");
    assert.equal(machine.cpu.clocks, 0);
    assert.equal(machine.bus.peek16(0xff0000), 0);
});
