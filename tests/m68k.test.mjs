import { test } from "node:test";
import assert from "node:assert/strict";
import { Genesis } from "../dist/genesis.js";
import { BusError, M68k } from "../dist/m68k.js";
import { testCartridge } from "../scripts/fixture.mjs";

function program(words, vector = 4) {
    const rom = testCartridge();
    const view = new DataView(rom.buffer);
    view.setUint32(vector * 4, 0x300);
    view.setUint16(0x300, 0x4e73); // RTE
    words.forEach((op, i) => view.setUint16(0x200 + i * 2, op));
    return new Genesis(rom);
}

test("STOP idles through a masked interrupt, wakes on level 6 and returns to the next instruction", () => {
    const machine = program([0x4e72, 0x2400, 0x7066], 30);
    const { cpu, bus } = machine;
    assert.equal(machine.step(), 4);
    cpu.setIRQ(4);
    assert.equal(machine.step(), 4);
    assert.equal(cpu.stopped, true);
    cpu.setIRQ(6);
    assert.equal(machine.step(), 44);
    assert.equal(cpu.stopped, false);
    assert.equal(cpu.sr, 0x2600);
    assert.equal(cpu.pc, 0x300);
    assert.equal(bus.peek16(cpu.ssp), 0x2400);
    assert.equal(bus.read32(cpu.ssp + 2), 0x204);
    cpu.setIRQ(0);
    assert.equal(machine.step(), 20);
    assert.equal(cpu.pc, 0x204);
    assert.equal(cpu.ssp, 0xfffffc);
    assert.equal(cpu.sr, 0x2400);
    machine.step();
    assert.equal(cpu.d[0], 0x66);
});

test("level 7 is edge triggered even with mask 7", () => {
    const machine = program([0x4e71], 31);
    const { cpu } = machine;
    cpu.setIRQ(7);
    machine.step();
    assert.equal(cpu.pc, 0x300);
    machine.step();
    machine.step();
    assert.equal(cpu.pc, 0x202);
    cpu.setIRQ(0);
    cpu.setIRQ(7);
    machine.step();
    assert.equal(cpu.pc, 0x300);
    assert.throws(() => cpu.setIRQ(8), RangeError);
});

test("privilege violation and RTE switch between the supervisor and user stacks", () => {
    const machine = program([0x46fc, 0, 0x4e70], 8); // MOVE #0,SR / RESET
    const { cpu, bus } = machine;
    cpu.usp = 0xff1234;
    machine.step();
    assert.equal(cpu.a[7], 0xff1234);
    assert.equal(cpu.sr, 0);
    assert.equal(machine.step(), 34);
    assert.equal(cpu.pc, 0x300);
    assert.equal(cpu.sr, 0x2000);
    assert.equal(cpu.a[7], 0xfffff6);
    assert.equal(bus.read32(cpu.ssp + 2), 0x204);
    machine.step();
    assert.equal(cpu.pc, 0x204);
    assert.equal(cpu.sr, 0);
    assert.equal(cpu.a[7], 0xff1234);
    assert.equal(cpu.ssp, 0xfffffc);
});

test("illegal, Line A, Line F, software traps and zero divisor stack the correct return PC", () => {
    for (const [op, vector, pc, cost] of [
        [0x4afc, 4, 0x200, 34], [0xa123, 10, 0x200, 34], [0xf000, 11, 0x200, 34],
        [0x4e45, 37, 0x202, 34], [0x80c1, 5, 0x202, 38]
    ]) {
        const machine = program([op], vector);
        assert.equal(machine.step(), cost);
        assert.equal(machine.cpu.pc, 0x300);
        assert.equal(machine.bus.read32(machine.cpu.ssp + 2), pc);
        assert.equal(machine.cpu.fault, null);
    }
});

test("a signalled bus error enters vector 2, with the transfer address and instruction word", () => {
    const { bus } = program([0x3010], 2); // MOVE.W (A0),D0
    const cpu = new M68k({
        read16(address, kind) {
            if (address === 0x400000) throw new BusError(address, "read");
            return bus.read16(address, kind);
        },
        write16: bus.write16.bind(bus)
    });
    cpu.reset();
    cpu.a[0] = 0x400000;
    cpu.step();
    assert.equal(cpu.pc, 0x300);
    assert.equal(bus.read32(cpu.ssp + 2), 0x400000);
    assert.equal(bus.peek16(cpu.ssp + 6), 0x3010);
});

test("trace exception follows the instruction and clears T in the handler", () => {
    const machine = program([0x7012, 0x4e71], 9);
    machine.cpu.sr |= 0x8000;
    machine.step();
    assert.equal(machine.cpu.d[0], 0x12);
    machine.step();
    assert.equal(machine.cpu.pc, 0x300);
    assert.equal(machine.cpu.sr, 0x2700);
    assert.equal(machine.bus.peek16(machine.cpu.ssp), 0xa700);
    assert.equal(machine.bus.read32(machine.cpu.ssp + 2), 0x202);
});

test("prefetched code survives a RAM write until a taken branch refills the queue", () => {
    const machine = program([0x4ef9, 0xff, 0]); // JMP $FF0000
    const { bus, cpu } = machine;
    bus.write16(0xff0000, 0x7001);
    bus.write16(0xff0002, 0x60fc);
    machine.step();
    bus.write16(0xff0000, 0x7002);
    machine.step();
    assert.equal(cpu.d[0], 1);
    machine.step();
    machine.step();
    assert.equal(cpu.d[0], 2);
});

test("byte overflow, extend, sticky zero and signed division update the right flags", () => {
    const machine = program([0x707f, 0x5200, 0x5201, 0xd101, 0x81fc, 0xfffd]);
    const { cpu } = machine;
    machine.step(); // MOVEQ #127,D0
    machine.step(); // ADDQ.B #1,D0
    assert.equal(cpu.sr & 31, 10);
    cpu.d[1] = 255;
    machine.step(); // ADDQ.B #1,D1
    assert.equal(cpu.sr & 31, 0x15);
    machine.step(); // ADDX.B D1,D0
    assert.equal(cpu.d[0], 0x81);
    assert.equal(cpu.sr & 31, 8);
    cpu.d[0] = 14;
    machine.step(); // DIVS #-3,D0
    assert.equal(cpu.d[0], 0x0002fffc);
    assert.equal(cpu.sr & 31, 8);
});

test("predecrement MOVEM saves reversed mask order and postincrement restores it", () => {
    const machine = program([0x48e7, 0xc080, 0x4cdf, 0x0103]);
    const { cpu, bus } = machine;
    cpu.d[0] = 0x12345678;
    cpu.d[1] = 0x90123456;
    cpu.a[0] = 0xabcde;
    machine.step();
    assert.equal(cpu.ssp, 0xfffff0);
    const stack = [0, 4, 8].map(n => bus.read32(cpu.ssp + n));
    assert.deepEqual(stack, [0x12345678, 0x90123456, 0xabcde]);
    cpu.d.fill(0);
    cpu.a[0] = 0;
    machine.step();
    assert.deepEqual([cpu.d[0], cpu.d[1], cpu.a[0]], stack);
    assert.equal(cpu.ssp, 0xfffffc);
});
