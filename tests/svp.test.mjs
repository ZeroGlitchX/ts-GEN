import assert from "node:assert/strict";
import { test } from "node:test";
import { Genesis } from "../dist/genesis.js";
import { Ssp1601 } from "../dist/ssp1601.js";
import { interleave, testCartridge } from "../scripts/fixture.mjs";

// Assemble a synthetic cartridge with a short DSP program and a terminal loop.
function cartridge(...instructions) {
    const rom = testCartridge(0x200000);
    const view = new DataView(rom.buffer);
    view.setUint16(0x1c8, 0x5356);
    const halt = 0x400 + instructions.length;
    instructions.push(0x4c00, halt);
    instructions.forEach((word, i) => view.setUint16(0x800 + 2 * i, word));
    return rom;
}

const bind = (address, mode, write) => [0x08e0, address, 0x08e0, mode, write ? 0x00c0 : 0x000c];

test("only an SV header selects the coprocessor, including after SMD decoding", () => {
    const machine = new Genesis(interleave(cartridge()));
    assert.equal(machine.cartridge.mapper, "svp");
    machine.bus.write16(0x30fe08, 5);
    assert.throws(() => machine.loadROM(cartridge().subarray(0, 0x100000)), /2 MiB SVP/);
    assert.equal(machine.bus.read16(0x30fe08), 5);
    machine.loadROM(cartridge());
    assert.equal(machine.bus.read16(0x30fe08), 0);
    machine.loadROM(testCartridge(0x200000), { filename: "Virtua Racing.md" });
    assert.equal(machine.cartridge.mapper, "linear");
    assert.throws(() => machine.bus.write16(0x30fe08, 1), /Unmapped write/);
    assert.throws(() => machine.bus.write16(0xa15000, 1), /Unmapped write/);
});

test("a 68000 job write is consumed by the running DSP and answered in shared RAM", () => {
    const rom = cartridge(
        ...bind(0x7f04, 0x0018, false), // read the same job word until nonzero
        0x003c, 0x7800, 0x4d50, 0x0405, // A = PM4, compare zero, branch if equal
        ...bind(0x7f04, 0x8818, true), // write with post-decrement
        0x08c0, 0, 0x9801, 0x00c3     // acknowledge, add one and store the answer
    );
    rom.set([0x33, 0xfc, 0x12, 0x34, 0, 0x30, 0xfe, 0x08], 0x200);
    const machine = new Genesis(rom);
    machine.step();
    machine.runTicks(500);
    assert.equal(machine.bus.read16(0x30fe08), 0);
    assert.equal(machine.bus.read16(0x30fe06), 0x1235);
});

test("message flags acknowledge each direction independently and peeks stay silent", () => {
    const machine = new Genesis(cartridge(
        0x0038, 0xb802, 0x4d50, 0x0400, // poll PM0 for host data
        0x003b, 0xf8ff, 0x00b3           // read XST, toggle the low byte, reply
    ));
    const { bus } = machine;
    for (const address of [0xa15000, 0xa15002]) {
        bus.write16(address, 0x1234);
        assert.equal(bus.peek16(0xa15004), 2);
        machine.runTicks(500);
        assert.equal(bus.peek16(0xa15004), 1);
        assert.equal(bus.read16(0xa15000), 0x12cb);
        assert.equal(bus.read8(0xa15005), 1);
        assert.equal(bus.read16(0xa15004), 0);
        bus.resetDevices();
    }
    assert.throws(() => bus.write16(0xa1500a, 0), /Unmapped write/);
});

test("DRAM is big endian and cell views transpose the corresponding address bits", () => {
    const { bus } = new Genesis(cartridge());
    bus.write16(0x300100, 0xabcd);
    bus.write8(0x300100, 0xf1);
    bus.write8(0x300101, 0x23);
    assert.equal(bus.read16(0x390004), 0xf123);
    assert.equal(bus.read16(0x3a0004), 0xf123);
    bus.write16(0x300004, 0x55aa);
    assert.equal(bus.read16(0x390080), 0x55aa);
    assert.equal(bus.read16(0x3a0040), 0x55aa);
    bus.write16(0x31fffe, 0x9876);
    assert.equal(bus.read16(0x31fffe), 0x9876);
    assert.throws(() => bus.write16(0x320000, 0), /Unmapped write/);
});

test("PM4 streams across a ROM bank boundary into cells, preserving transparent pixels", () => {
    const rom = cartridge(
        ...bind(0xffff, 0x0801, false),
        ...bind(0, 0x4418, true),
        0x00cc, 0x00cc, 0x00cc
    );
    rom.set([0x10, 0x30, 0x45, 0x67, 0x89, 0xab], 0x3fffe);
    const machine = new Genesis(rom);
    machine.bus.write16(0x300000, 0xface);
    machine.runTicks(500);
    assert.equal(machine.bus.read32(0x300000), 0x1a3e4567);
    assert.equal(machine.bus.read16(0x300040), 0x89ab);
});

test("the DSP can upload code to instruction RAM and call it through the hardware stack", () => {
    const machine = new Genesis(cartridge(
        ...bind(0x100, 0x081c, true),
        0x08c0, 0x0830, 0x08c0, 0x1234, 0x08c0, 0x0065, // load A and return
        0x4800, 0x0100, 0x00b3
    ));
    machine.runTicks(500);
    assert.equal(machine.bus.read16(0xa15000), 0x1234);
});

test("multiply-accumulate uses signed operands and the previous product across tick slices", () => {
    const program = new Uint16Array(0x10000);
    program.set([
        0x0c03, 0xfffd, 0x0d03, 5, // RAM0[0] = -3, RAM1[0] = 5
        0xb633, 0x9633,             // load factors and accumulate -30
        0x00b3, 0x00bf              // send both halves
    ], 0x400);
    const values = [];
    const dsp = new Ssp1601(program, {
        access(port, status, data) { if (port === 3) values.push(data); return 0; }
    });
    for (let cycle = 1; cycle <= 8; cycle++) dsp.runUntil(cycle);
    assert.deepEqual(values, [0xffff, 0xffe2]);
});

test("only SVP cartridge DMA has a one-word delay and the VDP still counts the entire transfer", () => {
    const machine = new Genesis(cartridge());
    const { bus, vdp } = machine;
    function copy(sourceBank) {
        for (const word of [0x8114, 0x8f02, 0x9303, 0x9400, 0x9500, 0x9600, 0x9700 | sourceBank, 0x4000, 0x0080]) {
            vdp.write(4, word);
        }
        machine.runTicks(1000);
        assert.equal(vdp.remaining, 0);
        assert.equal(vdp.registers[21], 3);
        return [...vdp.vram.slice(0, 6)];
    }
    vdp.vram.fill(0xaa, 0, 6);
    bus.write16(0x300000, 0x1234);
    bus.write16(0x300002, 0x5678);
    bus.write16(0x300004, 0x9abc);
    assert.deepEqual(copy(0x18), [0xaa, 0xaa, 0x12, 0x34, 0x56, 0x78]);
    assert.deepEqual(copy(0), [0xaa, 0xaa, 0, 0xff, 0xff, 0xfc]);
    bus.write16(0xe00004, 0xabcd);
    assert.deepEqual(copy(0x70), [0x12, 0x34, 0, 0, 0xab, 0xcd]);
});

test("SVP restores a partially configured memory port, the DSP timeline and shared memory", () => {
    const machine = new Genesis(cartridge(
        ...Array(30).fill(0), ...bind(0x7f04, 0x0018, true), 0x08c0, 0x573a
    ));
    machine.bus.write16(0x310000, 0x1234);
    machine.runTicks(100); // 32 DSP cycles, between the address and mode writes
    const saved = machine.saveState();
    assert.ok(saved.length < 300000);
    machine.runTicks(500);
    const final = machine.saveState();
    machine.bus.write16(0x310000, 0xabcd);
    machine.loadState(saved);
    machine.runTicks(500);
    assert.equal(machine.bus.read16(0x30fe08), 0x573a);
    assert.equal(machine.bus.read16(0x310000), 0x1234);
    assert.deepEqual(machine.saveState(), final);
});
