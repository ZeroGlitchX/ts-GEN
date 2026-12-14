import { test } from "node:test";
import assert from "node:assert/strict";
import { Genesis } from "../dist/genesis.js";
import { interleave, testCartridge } from "../scripts/fixture.mjs";

for (const layout of ["raw", "smd"]) {
    test(`${layout} reset, MOVE.W and BRA.S match the reference program and trace`, () => {
        const rom = testCartridge();
        const events = [];
        const machine = new Genesis(layout === "raw" ? rom : interleave(rom), { trace: event => events.push(event) });
        const { cartridge, cpu, bus } = machine;
        assert.equal(cartridge.layout, layout);
        assert.equal(cartridge.calculatedChecksum, 0xa82d);
        assert.equal(cartridge.sha256, "2e7772c6d0944e18c53c0f99bdb746b4a53e4603d667159d226700a37254eef5");
        assert.equal(cpu.a[7], 0x00fffffc);
        assert.equal(cpu.pc, 0x200);
        assert.equal(cpu.sr, 0x2700);
        assert.equal(cpu.clocks, 0);
        assert.equal(machine.step(), 20);
        assert.equal(cpu.pc, 0x208);
        assert.equal(bus.peek8(0xff0000), 0x12);
        assert.equal(bus.peek8(0xff0001), 0x34);
        assert.equal(bus.peek16(0xe00000), 0x1234);
        assert.equal(machine.step(), 10);
        assert.equal(cpu.pc, 0x208);
        assert.equal(cpu.clocks, 30);
        assert.equal(machine.masterTicks, 210);

        const word = (access, address, value) => ({ type: "bus", access, width: 16, address, value });
        assert.deepEqual(events, [
            word("vector", 0, 0xff), word("vector", 2, 0xfffc),
            word("vector", 4, 0), word("vector", 6, 0x200),
            word("fetch", 0x200, 0x33fc), word("fetch", 0x202, 0x1234),
            word("fetch", 0x204, 0xff), word("fetch", 0x206, 0),
            word("fetch", 0x208, 0x60fe), word("write", 0xff0000, 0x1234),
            word("fetch", 0x20a, 0),
            { type: "instruction", pc: 0x200, opcode: 0x33fc, nextPC: 0x208, clocks: 20, elapsed: 20 },
            word("fetch", 0x208, 0x60fe), word("fetch", 0x20a, 0),
            { type: "instruction", pc: 0x208, opcode: 0x60fe, nextPC: 0x208, clocks: 10, elapsed: 30 }
        ]);
    });
}

test("24-bit byte lanes and all 32 work RAM mirrors share a single 64 KiB store", () => {
    const events = [];
    const { bus } = new Genesis(testCartridge(), { trace: event => events.push(event) });
    events.length = 0;
    bus.write8(0xffff0002, 0x1ab);
    bus.write8(0xe00003, 0xcd);
    assert.equal(bus.read16(0x01f00002), 0xabcd);
    for (let page = 0xe0; page <= 0xff; page++) assert.equal(bus.peek16(page * 65536 + 2), 0xabcd);
    assert.deepEqual(events, [
        { type: "bus", access: "write", width: 8, address: 0xff0002, value: 0xab },
        { type: "bus", access: "write", width: 8, address: 0xe00003, value: 0xcd },
        { type: "bus", access: "read", width: 16, address: 0xf00002, value: 0xabcd }
    ]);
    bus.write16(0xfffffe, 0x15432);
    assert.equal(bus.read32(0xfffffe), 0x543200ff);
    assert.equal(bus.read8(0xe0ffff), 0x32);
    assert.equal(bus.read16(0x1000200), 0x33fc);
});

test("misaligned, read-only and unmapped accesses stop before modifying RAM or ROM", () => {
    const { bus } = new Genesis(testCartridge());
    bus.write16(0xfffffe, 0xcafe);
    assert.throws(() => bus.write16(0xffffff, 0x1234), /Address error/);
    assert.throws(() => bus.read16(1), /Address error/);
    assert.throws(() => bus.read32(3), /Address error/);
    assert.throws(() => bus.write8(0, 1), /read-only/);
    assert.throws(() => bus.write16(0x200, 1), /read-only/);
    assert.throws(() => bus.write16(0x900000, 1), /Unmapped write/);
    assert.throws(() => bus.read8(0x900004), /Unmapped read/);
    assert.equal(bus.peek16(0xfffffe), 0xcafe);
    assert.equal(bus.peek16(0x200), 0x33fc);
    assert.equal(bus.peek16(0), 0xff);
});

test("MOVE.W decodes its operands, preserves X and sets N/Z while clearing V/C", () => {
    for (const [word, flags] of [[0, 4], [0x8000, 8], [0xffff, 8], [0x7fff, 0]]) {
        const rom = testCartridge();
        const view = new DataView(rom.buffer);
        view.setUint16(0x202, word);
        view.setUint32(0x204, 0xffe11234);
        const machine = new Genesis(rom);
        machine.cpu.sr |= 0x1f;
        machine.step();
        assert.equal(machine.bus.peek16(0xff1234), word);
        assert.equal(machine.cpu.sr, 0x2710 | flags);
        machine.step();
        assert.equal(machine.cpu.sr, 0x2710 | flags);
    }
});

test("BRA.S uses a signed byte relative to the following word", () => {
    for (const [displacement, target] of [[2, 0x204], [0x7e, 0x280], [0x80, 0x182], [0xfc, 0x1fe]]) {
        const rom = testCartridge();
        rom.set([0x60, displacement], 0x200);
        const machine = new Genesis(rom);
        assert.equal(machine.step(), 10);
        assert.equal(machine.cpu.pc, target);
    }
});


test("NOP and BRA.W use the two-word prefetch queue", () => {
    const rom = testCartridge();
    rom.set([0x4e, 0x71, 0x60, 0x00, 0xff, 0xfc], 0x200);
    const machine = new Genesis(rom);
    assert.equal(machine.step(), 4);
    assert.deepEqual([...machine.cpu.prefetch], [0x6000, 0xfffc]);
    assert.equal(machine.step(), 10);
    assert.equal(machine.cpu.pc, 0x200);
});

test("unmapped device faults stay latched until reset", () => {
    const rom = testCartridge();
    rom.set([0x30, 0x39, 0, 0x90, 0, 4], 0x208);
    const machine = new Genesis(rom);
    machine.step();
    assert.throws(() => machine.step(), /68000 at \$000208, opcode \$3039, clock 20: Unmapped read/);
    const fault = machine.cpu.fault;
    assert.throws(() => machine.step(), error => error === fault);
    machine.cpu.reset();
    assert.equal(machine.cpu.pc, 0x200);
    assert.equal(machine.cpu.fault, null);
    assert.equal(machine.cpu.clocks, 0);
    assert.equal(machine.bus.peek16(0xff0000), 0x1234);
});

test("odd destinations and branch targets enter vector 3 without touching the destination", () => {
    for (const [bytes, address, status] of [
        [[0x33,0xfc,0xab,0xcd,0x00,0xff,0x00,0x01], 0xff0001, 0x33e5],
        [[0x60,0xff], 0x201, 0x60f6]
    ]) {
        const rom = testCartridge();
        rom.set(bytes, 0x200);
        new DataView(rom.buffer).setUint32(12, 0x300);
        const machine = new Genesis(rom);
        machine.step();
        const { cpu, bus } = machine;
        assert.equal(cpu.pc, 0x300);
        assert.equal(cpu.ssp, 0xfffffc - 14);
        assert.equal(bus.peek16(cpu.ssp), status);
        assert.equal(bus.read32(cpu.ssp + 2), address);
        assert.equal(bus.peek16(cpu.ssp + 6), bus.peek16(0x200));
        assert.equal(bus.read32(0xff0000), 0);
    }
});

test("data reads past a power-of-two ROM mirror only within the cartridge aperture", () => {
    const { bus } = new Genesis(testCartridge(0x80000));
    assert.equal(bus.read16(0x80000), bus.read16(0));
    assert.equal(bus.read16(0x380200), 0x33fc);
    assert.throws(() => bus.read16(0x400000), /Unmapped/);
});

test("cartridge writes from a running 68000 complete and trace without changing ROM", () => {
    const rom = testCartridge();
    rom.set([
        0x33,0xfc,0xab,0xcd,0x3c,0,0,8, // high address bits are outside the 24-bit bus
        0x13,0xfc,0,0xee,0,0,0,9,
        0x30,0x39,0,0,0,8,
        0x4e,0x72,0x27,0
    ], 0x200);
    const writes = [];
    const m = new Genesis(rom, { trace: e => {
        if (e.access === "write") writes.push([e.address, e.width, e.value]);
    }});
    m.runTicks(2000);
    assert.equal(m.cpu.stopped, true);
    assert.equal(m.cpu.d[0], 0);
    assert.equal(m.bus.peek16(8), 0);
    assert.deepEqual(writes, [[8,16,0xabcd],[9,8,0xee]]);
});

test("BUSACK drives only D8 and preserves the prefetched bits on both lanes", () => {
    const rom = testCartridge();
    rom.set([
        0x10,0x39,0,0xa1,0x11,0,
        0x32,0x39,0,0xa1,0x11,0,
        0x14,0x39,0,0xa1,0x11,1,
        0x4e,0x71
    ], 0x200);
    for (const granted of [false, true]) {
        const m = new Genesis(rom);
        if (granted) {
            m.bus.write16(0xa11100, 0x100);
            m.bus.write16(0xa11200, 0x100);
        }
        m.step();
        m.step();
        m.step();
        assert.deepEqual([...m.cpu.d.slice(0,3)], [granted ? 0x32 : 0x33, granted ? 0x1439 : 0x1539, 0x71]);
        assert.equal(m.bus.peek16(0xa11100), granted ? 0 : 0x100);
    }
});
