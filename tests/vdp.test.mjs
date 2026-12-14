import { test } from "node:test";
import assert from "node:assert/strict";
import { Vdp } from "../dist/vdp.js";
import { Genesis } from "../dist/genesis.js";
import { FRAME_TICKS, LINE_TICKS as line, counter } from "../dist/videoTiming.js";
import { testCartridge } from "../scripts/fixture.mjs";

function reg(vdp, index, value) {
    vdp.write(4, 0x8000 | (index << 8) | (value & 255));
}
function address(vdp, dest, mode) {
    vdp.write(4, (dest & 0x3fff) | (mode << 14));
    vdp.write(4, (dest >>> 14) | ((mode & 60) << 2));
}
function setup(wide = false, active = false, hooks = {}) {
    const v = new Vdp(hooks);
    reg(v, 1, active ? 0x54 : 0x14);
    reg(v, 12, wide ? 0x81 : 0);
    reg(v, 15, 2);
    return v;
}
function dma(v, kind, source, dest, length, code = 1) {
    reg(v, 19, length);
    reg(v, 20, length >>> 8);
    reg(v, 21, source);
    reg(v, 22, source >>> 8);
    reg(v, 23, kind | (source >>> 16));
    address(v, dest, code | 32);
}

test("command halves, latch cancellation, buffered reads, byte swapping and increment wrap", () => {
    const v = setup();
    v.write(4, 0x4123);
    v.read(6);
    reg(v, 15, 4);
    assert.equal(v.registers[15], 4);
    address(v, 0xfffd, 1);
    v.write(2, 0x1234);
    v.write(0, 0x5678);
    assert.equal(v.cursor, 5);
    assert.equal(v.vram[0xfffc], 0);
    address(v, 0xfffc, 0);
    v.sync(90);
    assert.deepEqual([...v.vram.slice(0xfffc)], [0x34, 0x12, 0, 0]);
    assert.deepEqual([...v.vram.slice(0, 2)], [0x78, 0x56]);
    assert.ok(v.retry(0, false) > v.tick);
    v.sync(150);
    assert.equal(v.peek(0), 0x3412);
    assert.equal(v.cursor, 0xfffc);
    v.vram[0xfffc] = 0; // the prefetched word is already latched
    assert.equal(v.read(0), 0x3412);
    assert.equal(v.cursor, 0);
    v.sync(210);
    assert.equal(v.read(0), 0x7856);
    assert.equal(v.cursor, 4);
});

test("one-word control writes position successive tile rows before the next data access", () => {
    const v = setup();
    address(v, 0xa000, 1);
    for (const [row, word] of [[0, 0x8001], [1, 0x800c], [2, 0x8018]]) {
        v.write(4, 0x661c + row * 128);
        assert.equal(v.cursor, 0xa61c + row * 128);
        v.write(0, word);
    }
    v.write(6, 0xc002); // CD1:CD0 also change immediately, switching VRAM to CRAM.
    v.write(2, 0x0ec4);
    v.sync(200);
    const data = new DataView(v.vram.buffer);
    assert.deepEqual([0xa61c, 0xa69c, 0xa71c].map(a => data.getUint16(a)), [0x8001, 0x800c, 0x8018]);
    assert.equal(data.getUint16(0xa000), 0);
    assert.equal(v.cram[1], 0xec4);
});

test("short commands reuse the last explicit high address even after auto-increment crosses banks", () => {
    const v = setup();
    address(v, 0x7ffe, 1);
    v.write(0, 0x1234);
    assert.equal(v.cursor, 0x8000);
    v.write(4, 0x4080);
    v.write(0, 0x5678);
    v.write(4, 0x4100);
    v.read(4); // status ends the pending pair without rolling back the first word
    v.write(0, 0x9abc);
    address(v, 0x80, 1);
    v.write(0, 0xdef0);
    v.sync(200);
    const data = new DataView(v.vram.buffer);
    assert.deepEqual([0x7ffe, 0x4080, 0x4100, 0x80, 0x8080].map(a => data.getUint16(a)),
        [0x1234, 0x5678, 0x9abc, 0xdef0, 0]);
});

test("short writes retain upper command bits until another complete pair", () => {
    const v = setup();
    address(v, 0, 5);
    v.write(4, 0x4002);
    v.write(0, 0x01ab);
    address(v, 0, 1);
    v.write(4, 0x4002);
    v.write(0, 0x2345);
    v.sync(100);
    assert.equal(v.vsram[1], 0x1ab);
    assert.deepEqual([...v.vram.slice(2, 4)], [0x23, 0x45]);
});

test("queued writes remember their destinations across commands and mask CRAM and VSRAM", () => {
    const v = setup();
    address(v, 126, 3);
    v.write(0, 0xffff);
    v.write(0, 0x642);
    address(v, 78, 5);
    v.write(0, 0xfff1);
    v.write(0, 0x135);
    assert.equal(v.peek(4) & 0x300, 0x100);
    v.sync(100);
    assert.equal(v.peek(4) & 0x300, 0x200);
    assert.equal(v.cram[63], 0xeee);
    assert.equal(v.cram[0], 0x642);
    assert.equal(v.vsram[39], 0x7f1);
    assert.equal(v.vsram[0], 0);
    address(v, 126, 8);
    v.sync(150);
    assert.equal(v.read(0), 0xeee);
    address(v, 78, 4);
    v.sync(200);
    assert.equal(v.read(2), 0x7f1);
});

test("68000 byte lanes, port mirrors, debugger peeks and read-ahead stalls", () => {
    const rom = testCartridge();
    rom.set([0x30, 0x39, 0x00, 0xc0, 0, 2], 0x200); // MOVE.W $C00002,D0
    const events = [];
    const machine = new Genesis(rom, { transferTrace: e => events.push(e) });
    const { bus, vdp } = machine;
    reg(vdp, 1, 0x44);
    reg(vdp, 15, 2);
    bus.write16(0xc00006, 0x4000);
    bus.write16(0xc00004, 0);
    bus.write8(0xc00003, 0x1b);
    address(vdp, 0, 0);
    const tick = machine.masterTicks;
    assert.equal(bus.peek16(0xc00002), 0);
    assert.equal(machine.masterTicks, tick);
    assert.equal(vdp.cursor, 0);
    assert.ok(machine.step() > 16);
    assert.equal(machine.cpu.d[0], 0x1b1b);
    assert.equal(vdp.cursor, 2);
    const read = events.find(e => e.access === "read");
    assert.equal(read.tick, 973); // first four active slots end at tick 970, next CPU edge at 973
    assert.equal(read.waitTicks, 889);
    assert.equal(bus.peek8(0xc00008), bus.peek16(0xc0000a) >>> 8);
    assert.equal(bus.peek8(0xc0000d), bus.peek16(0xc00008) & 255);
});

test("the fifth CPU word blocks until both byte slots of the oldest VRAM word drain", () => {
    const rom = testCartridge();
    rom.set([0x33, 0xfc, 0xfa, 0xce, 0, 0xc0, 0, 0], 0x200);
    const transfers = [];
    const machine = new Genesis(rom, { transferTrace: e => transfers.push(e) });
    const { vdp } = machine;
    reg(vdp, 1, 0x44);
    reg(vdp, 15, 2);
    address(vdp, 0, 1);
    for (let i = 0; i < 4; i++) vdp.write(0, 0x1100 + i);
    assert.equal(vdp.retry(0, true), 230);
    assert.equal(vdp.fifoDepth, 4);
    machine.step();
    const write = transfers.find(t => t.access === "write");
    assert.deepEqual([write.tick, write.waitTicks], [511, 399]);
    assert.equal(vdp.fifoDepth, 4);
    assert.deepEqual([...vdp.vram.slice(0, 4)], [17, 0, 0, 0]);
    machine.runTicks(line);
    assert.deepEqual([...vdp.vram.slice(0, 10)], [17, 0, 17, 1, 17, 2, 17, 3, 250, 206]);
});

test("H/V discontinuities, HBlank transitions and frozen counters across the NTSC wrap", () => {
    assert.deepEqual([0, 299, 300, 759, 760, 3419].map(t => counter(t, false)),
        [0x85, 0x93, 0xe9, 0xff, 0, 0x84]);
    assert.deepEqual([0, 279, 280, 651, 652, 779, 780, 3419].map(t => counter(t, true)),
        [0xa5, 0xb6, 0xe4, 0xf7, 0xf8, 0xff, 0, 0xa4]);
    assert.deepEqual([234, 235, 261, 262].map(y => counter(y * line, false) >>> 8), [234, 229, 255, 0]);
    for (const wide of [false, true]) {
        const v = setup(wide, true);
        const start = wide ? 228 : 280, end = wide ? 872 : 860;
        v.sync(start - 1);
        assert.equal(v.read(4) & 4, 0);
        v.sync(start);
        assert.equal(v.read(4) & 4, 4);
        reg(v, 0, 2);
        const frozen = v.peek(8);
        v.sync(end);
        assert.equal(v.read(4) & 4, 0);
        assert.equal(v.read(8), frozen);
        reg(v, 0, 0);
        assert.equal(v.read(8), counter(end, wide));
    }
});

for (const wide of [false, true]) {
    const mode = wide ? "H40" : "H32";
    test(`${mode} horizontal reload, vertical priority, acknowledge and separate Z80 pulse`, () => {
        const lines = [], z = [];
        const v = setup(wide, true, { irq: n => lines.push([v.tick, n]), zIRQ: n => z.push([v.tick, n]) });
        reg(v, 10, 1);
        reg(v, 0, 16);
        reg(v, 1, 0x64);
        v.sync(2 * line - 1);
        assert.equal(v.interrupt, 0);
        v.sync(2 * line);
        assert.equal(v.interrupt, 4);
        v.acknowledge(4);
        v.sync(4 * line);
        assert.deepEqual(lines, [[2 * line, 4], [2 * line, 0], [4 * line, 4]]);
        const vint = 224 * line + (wide ? 788 : 770);
        v.sync(vint - 1);
        assert.equal(v.read(4) & 0x88, 8);
        v.sync(vint);
        assert.equal(v.read(4) & 0x88, 0x88);
        assert.equal(v.interrupt, 6);
        v.acknowledge(6);
        assert.equal(v.interrupt, 4);
        v.acknowledge(4);
        assert.equal(v.interrupt, 0);
        v.sync(225 * line);
        assert.deepEqual(z, [[vint, true], [225 * line, false]]);
        v.sync(FRAME_TICKS);
        assert.equal(v.read(4) & 8, 0);
    });
    for (const active of [false, true]) {
        const slots = active ? (wide ? 18 : 16) : (wide ? 204 : 166);
        test(`${mode} ${active ? "active" : "blanked"} memory DMA, fill and copy use distinct slot budgets`, () => {
            const holds = [];
            const v = setup(wide, active, { memory: a => a + 0x1234, reserve: (...args) => holds.push(args) });
            dma(v, 0, 0, 0, 256);
            v.sync(line);
            assert.equal(v.remaining, 256 - slots / 2);
            assert.equal(v.peek(4) & 2, 2);
            assert.equal(holds.length, 1);
            v.sync(holds[0][1]);
            assert.equal(v.remaining, 0);
            assert.equal(v.read(4) & 2, 0);
            for (let i = 0; i < 256; i++) {
                assert.equal(v.vram[2 * i] * 256 + v.vram[2 * i + 1], 0x1234 + i * 2);
            }
            const local = setup(wide, active, { reserve: () => assert.fail("VRAM-only DMA took main bus") });
            reg(local, 15, 1);
            dma(local, 128, 0, 1, 256);
            local.write(0, 0x55aa);
            local.sync(line);
            assert.equal(local.remaining, 256 - (slots - 2));
            local.sync(20 * line);
            assert.equal(local.busy, false);
            // Initial odd word swaps bytes. Each following fill touches destination XOR 1.
            const expected = new Uint8Array(65536);
            expected.set([0xaa, 0x55]);
            for (let i = 2; i < 258; i++) expected[i ^ 1] = 0x55;
            assert.deepEqual(local.vram, expected);
            for (let i = 0; i < 256; i++) local.vram[0x400 + i] = expected[0x400 + i] = i;
            dma(local, 192, 0x400, 0x800, 256, 16);
            local.sync(21 * line);
            assert.equal(local.remaining, 256 - slots / 2);
            local.sync(60 * line);
            expected.copyWithin(0x800, 0x400, 0x500);
            assert.deepEqual(local.vram, expected);
        });
    }
}

test("DMA wraps the low source word and destination, and copies work RAM through the main bus", () => {
    const seen = [];
    const v = setup(false, false, { memory: a => { seen.push(a); return seen.length; } });
    dma(v, 0, 0x1ffff, 0xfffe, 3);
    v.sync(200);
    assert.deepEqual(seen, [0x3fffe, 0x20000, 0x20002]);
    assert.deepEqual([...v.vram.slice(-2), ...v.vram.slice(0, 4)], [0, 1, 0, 2, 0, 3]);
    assert.deepEqual([...v.registers.slice(19, 24)], [0, 0, 2, 0, 1]);
    const machine = new Genesis(testCartridge());
    reg(machine.vdp, 1, 0x14);
    reg(machine.vdp, 15, 2);
    machine.bus.write16(0xff1000, 0xfe12);
    machine.bus.write16(0xff1002, 0x7ab5);
    dma(machine.vdp, 0, 0xff1000 >>> 1, 0x7e, 2, 3);
    assert.ok(machine.step() > 20);
    assert.equal(machine.vdp.cram[63], 0xe02);
    assert.equal(machine.vdp.cram[0], 0xaa4);
    dma(machine.vdp, 0, 0xff1000 >>> 1, 0, 2, 5);
    machine.step();
    assert.deepEqual([...machine.vdp.vsram.slice(0, 2)], [0x612, 0x2b5]);
});

test("an actual level-4 interrupt wakes STOP and RTE restores execution", () => {
    const rom = testCartridge();
    const data = new DataView(rom.buffer);
    data.setUint32(28 * 4, 0x300);
    rom.set([0x4e, 0x72, 0x20, 0, 0x70, 0x57, 0x4e, 0x72, 0x27, 0], 0x200);
    rom.set([0x4e, 0x73], 0x300);
    const machine = new Genesis(rom);
    reg(machine.vdp, 10, 0);
    reg(machine.vdp, 0, 0x10);
    machine.runTicks(line + 900);
    assert.equal(machine.cpu.d[0], 0x57);
    assert.equal(machine.vdp.interrupt, 0);
    assert.equal(machine.cpu.stopped, true);
    assert.equal(machine.cpu.ssp, 0xfffffc);
});

test("switching widths at the vertical interrupt leaves exactly one Z80 pulse", () => {
    for (const wide of [true, false]) {
        const z = [];
        const v = setup(wide, true, { zIRQ: on => z.push([v.tick, on]) });
        v.sync(224 * line + 775);
        reg(v, 12, wide ? 0 : 0x81);
        v.sync(225 * line);
        assert.deepEqual(z, [[224 * line + (wide ? 788 : 770), true], [225 * line, false]]);
        assert.equal(v.interrupt, 0);
        reg(v, 1, 0x64);
        assert.equal(v.interrupt, 6);
        v.acknowledge(6);
        assert.equal(v.interrupt, 0);
    }
});

test("a Z80 program can write a mirrored video data port and read status", () => {
    const rom = testCartridge();
    rom.set([0x4e, 0x72, 0x27, 0], 0x200);
    const transfers = [];
    const machine = new Genesis(rom, { transferTrace: e => {
        if (e.owner === "z80" && e.mapped !== undefined) transfers.push([e.mapped, e.value]);
    } });
    const { sound, vdp } = machine.bus;
    reg(vdp, 1, 0x14);
    reg(vdp, 15, 2);
    address(vdp, 0x8000, 1);
    // LD A,$AB / LD ($7F02),A / LD A,($7F04) / LD ($1FFF),A / HALT
    [0x3e, 0xab, 0x32, 2, 0x7f, 0x3a, 4, 0x7f, 0x32, 0xff, 0x1f, 0x76]
        .forEach((v, i) => sound.write(i, v));
    sound.reset(false, 0);
    machine.runTicks(line);
    assert.deepEqual(transfers, [[0xc00002, 0xab], [0xc00004, 0x36]]);
    assert.deepEqual([...vdp.vram.slice(0x8000, 0x8002)], [0xab, 0xab]);
    assert.equal(sound.read(0x1fff), 0x36);
});

test("a zero-length fill spans 64 KiB and status polls preserve the seed request", () => {
    const v = setup();
    reg(v, 15, 1);
    dma(v, 128, 0, 0xfffe, 0);
    assert.equal(v.read(4) & 2, 2);
    v.sync(line);
    assert.equal(v.remaining, 65536);
    v.write(0, 0xbbaa);
    v.sync(2 * line);
    assert.equal(v.read(4) & 2, 2);
    assert.equal(v.remaining, 65536 - 164);
    v.sync(400 * line);
    assert.equal(v.read(4) & 2, 0);
    assert.equal(v.cursor, 0xffff);
    assert.ok(v.vram.every(value => value === 0xbb));
});

test("R10 zero requests an interrupt on line zero through the first blank line after reload", () => {
    const lines = [];
    const v = setup(true, true, { irq: level => { if (level === 4) lines.push(v.line); } });
    reg(v, 0, 0x10);
    v.sync(FRAME_TICKS - 1);
    v.acknowledge(4);
    lines.length = 0;
    for (let i = 0; i < 262; i++) {
        v.sync(FRAME_TICKS + i * line);
        v.acknowledge(4);
    }
    assert.deepEqual(lines, Array.from({length: 225}, (_, i) => i));
});

test("interlaced vertical counter routes V8 to bit zero and latches the sampled value", () => {
    const v = setup(true, true);
    reg(v, 12, 0x87);
    v.sync(127 * line);
    assert.equal(v.peek(8) >>> 8, 0xfe);
    v.sync(128 * line);
    assert.equal(v.peek(8) >>> 8, 1);
    reg(v, 0, 2);
    v.sync(130 * line);
    assert.equal(v.peek(8) >>> 8, 1);
    reg(v, 0, 0);
    assert.equal(v.peek(8) >>> 8, 5);
    assert.equal(counter(235 * line, false, 6) >>> 8, 0xcb);
});

test("memory DMA reads the same odd-lane cartridge RAM as the CPU", () => {
    const rom = testCartridge();
    rom.set([0x52, 0x41, 0xf8, 0x20, 0, 0x20, 0, 1, 0, 0x20, 3, 0xff], 0x1b0);
    const machine = new Genesis(rom);
    machine.bus.write16(0x200000, 0xabcd);
    reg(machine.vdp, 1, 0x14);
    reg(machine.vdp, 15, 2);
    dma(machine.vdp, 0, 0x200000 >>> 1, 0, 1);
    machine.step();
    assert.deepEqual([...machine.vdp.vram.slice(0, 2)], [0xff, 0xcd]);
});
