// Adapted from ts-SMS. Exercise the CPU through the Genesis sound RAM and its mirror.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Genesis } from "../dist/genesis.js";
import { testCartridge } from "../scripts/fixture.mjs";

function machine(program) {
    const { bus } = new Genesis(testCartridge());
    bus.write16(0xa11100, 0x100);
    bus.write16(0xa11200, 0x100);
    program.forEach((value, i) => bus.write8(0xa00000 + i, value));
    bus.write16(0xa11100, 0);
    const { sound } = bus;
    return { cpu: sound.cpu, s: sound.cpu.state, sound };
}

test("HALT, interrupt acknowledge and RETI push and pop the return address in mirrored sound RAM", () => {
    const { cpu, s, sound } = machine([0x31, 0xf0, 0x3f, 0xed, 0x56, 0xfb, 0x76, 0x3c]);
    sound.write(0x38, 0xed);
    sound.write(0x39, 0x4d);
    assert.deepEqual(Array.from({ length: 5 }, () => cpu.step()), [10, 8, 4, 4, 4]);
    assert.equal(s.halted, true);
    cpu.setIRQ(true);
    assert.equal(cpu.step(), 13);
    assert.equal(s.pc, 0x38);
    assert.equal(s.sp, 0x3fee);
    assert.equal(sound.read(0x1fee), 7);
    cpu.setIRQ(false);
    assert.equal(cpu.step(), 14);
    assert.equal(s.pc, 7);
    cpu.step();
    assert.equal(s.a, 1);
});

test("DI cancels deferred IRQ and an IRQ immediately after LD A,I clears P/V", () => {
    const { cpu, s } = machine([0xfb, 0xf3, 0xfb, 0xed, 0x57]);
    cpu.setIRQ(true);
    assert.deepEqual(Array.from({ length: 4 }, () => cpu.step()), [4, 4, 4, 9]);
    assert.equal(s.pc, 5);
    assert.ok(s.f & 4);
    assert.equal(cpu.step(), 13);
    assert.equal(s.f & 4, 0);
});

test("LDIR can be interrupted between transfers and resumes at the ED prefix", () => {
    const { cpu, sound, s } = machine([0xed, 0xb0]);
    Object.assign(s, { h: 1, d: 2, c: 2, sp: 0x4000 });
    sound.write(0x100, 0x39);
    sound.write(0x101, 0x7f);
    sound.write(0x66, 0xed);
    sound.write(0x67, 0x45);
    assert.equal(cpu.step(), 21);
    assert.equal(s.pc, 0);
    assert.equal(s.c, 1);
    assert.deepEqual([sound.read(0x200), sound.read(0x201)], [0x39, 0]);
    cpu.requestNMI();
    assert.equal(cpu.step(), 11);
    assert.equal(cpu.step(), 14);
    assert.equal(s.pc, 0);
    assert.equal(cpu.step(), 16);
    assert.equal(s.pc, 2);
    assert.equal(s.c, 0);
    assert.equal(s.f & 4, 0);
    assert.equal(sound.read(0x201), 0x7f);
});

test("repeated index prefixes, indexed CB copies and ED cancellation preserve R bit 7", () => {
    const { cpu, sound, s } = machine([
        0xdd, 0xfd, 0x21, 0, 0x20, // LD IY,$2000
        0xfd, 0x66, 0xff,         // LD H,(IY-1)
        0xfd, 0xcb, 0xff, 0,      // RLC (IY-1),B
        0xfd, 0xed, 0x63, 0, 0x30 // LD ($3000),HL
    ]);
    s.r = 0xfe;
    sound.write(0x1fff, 0x81);
    assert.equal(cpu.step(), 18);
    assert.equal(s.r, 0x81);
    assert.equal(cpu.step(), 19);
    assert.equal(s.iy, 0x2000);
    assert.equal(s.h, 0x81);
    assert.equal(cpu.step(), 23);
    assert.equal(s.r, 0x85);
    assert.equal(s.b, 3);
    assert.equal(sound.read(0x1fff), 3);
    assert.equal(s.f, 5);
    assert.equal(cpu.step(), 24);
    assert.equal(s.r, 0x88);
    assert.equal(sound.read(0x1001), 0x81);
});

test("alternate register sets, decimal carry and both conditional JR paths", () => {
    const { cpu, s } = machine([0x08, 0xd9, 0xc6, 1, 0x27, 0x20, 2, 0x28, 2, 0, 0, 0x08, 0xd9]);
    Object.assign(s, { a: 0x12, f: 1, afAlt: 0x9900, bcAlt: 0x1234, deAlt: 0x5678, hlAlt: 0x9abc });
    for (let i = 0; i < 4; i++) cpu.step();
    assert.equal(s.a, 0);
    assert.equal(s.f, 0x55);
    assert.deepEqual([s.b, s.c, s.d, s.e, s.h, s.l], [0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc]);
    assert.equal(cpu.step(), 7);
    assert.equal(cpu.step(), 12);
    assert.equal(s.pc, 11);
    cpu.step();
    cpu.step();
    assert.deepEqual([s.a, s.f, s.afAlt, s.bcAlt, s.deAlt, s.hlAlt], [0x12, 1, 0x55, 0x1234, 0x5678, 0x9abc]);
});
