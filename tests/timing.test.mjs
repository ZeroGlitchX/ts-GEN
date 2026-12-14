import { test } from "node:test";
import assert from "node:assert/strict";
import { Arbiter } from "../dist/arbiter.js";
import { Genesis } from "../dist/genesis.js";
import { handoffCartridge, testCartridge } from "../scripts/fixture.mjs";

function timing(rom = testCartridge()) {
    const transfers = [], lines = [];
    const machine = new Genesis(rom, {
        transferTrace: event => transfers.push(event),
        soundTrace: event => lines.push(event)
    });
    return { machine, transfers, lines, sound: machine.bus.sound };
}

function soundProgram(bytes) {
    const result = timing();
    bytes.forEach((v, i) => result.sound.write(i, v));
    result.sound.reset(false, 0);
    return result;
}

test("reset, prefetch and data cycles have distinct completion ticks and peeks are silent", () => {
    const { machine, transfers } = timing();
    machine.step();
    machine.bus.peek16(0xff0000);
    machine.bus.read8(0xff0000); // host access
    assert.deepEqual(transfers.map(e => e.tick), [-140, -112, -84, -56, -28, 0, 28, 56, 84, 112, 140]);
    assert.deepEqual(transfers.at(-2), {
        owner: "m68k", access: "write", width: 16, address: 0xff0000, value: 0x1234,
        start: 84, tick: 112, waitTicks: 0
    });
    assert.equal(machine.masterTicks, 140);
});

test("two wait clocks are charged on the next 68000 transfer after 128 clocks", () => {
    const rom = testCartridge();
    const view = new DataView(rom.buffer);
    for (let i = 0; i < 70; i++) view.setUint16(0x200 + i * 2, 0x4e71);
    const { machine, transfers } = timing(rom);
    machine.runTicks(896);
    assert.equal(machine.step(), 6);
    assert.equal(machine.masterTicks, 938);
    assert.equal(transfers.at(-1).waitTicks, 14);
    assert.equal(machine.step(), 4);
    assert.equal(transfers.at(-1).waitTicks, 0);
});

test("BUSREQ on the last sample edge pauses LD A,n before reading n and resumes on the Z80 grid", () => {
    const { sound, lines, transfers } = soundProgram([0x3e, 0x12, 0x76]);
    sound.request(true, 45);
    sound.sync(59);
    assert.equal(sound.hasBus, false);
    sound.sync(60);
    assert.equal(sound.hasBus, true);
    assert.equal(sound.cpu.state.pc, 1);
    assert.equal(sound.cpu.state.a, 0);
    sound.mainWrite(1, 0x34, 70); // change the operand after the opcode was fetched
    sound.request(false, 74);
    sound.sync(119);
    assert.equal(sound.cpu.state.a, 0);
    sound.sync(120);
    assert.equal(sound.cpu.state.a, 0x34);
    assert.deepEqual(lines.at(-2), { tick: 60, action: "grant", value: 15 });
    assert.deepEqual(transfers.filter(e => e.owner === "z80").map(e => [e.access, e.start, e.tick]),
        [["fetch", 0, 60], ["read", 75, 120]]);
});

test("a request one tick after the sample waits for the next machine cycle", () => {
    const { sound } = soundProgram([0x3e, 0x55]);
    sound.request(true, 46);
    sound.sync(104);
    assert.equal(sound.hasBus, false);
    sound.sync(105);
    assert.equal(sound.hasBus, true);
    assert.equal(sound.cpu.state.a, 0x55);
});

test("a paused two-byte store resumes without replaying its first write, including after restore", () => {
    const { sound, transfers } = soundProgram([0x22, 0x00, 0x10]); // LD ($1000),HL
    Object.assign(sound.cpu.state, { h: 0x12, l: 0x34 });
    sound.request(true, 165);
    sound.sync(194);
    assert.equal(sound.read(0x1000), 0);
    sound.sync(195);
    assert.equal(sound.hasBus, true);
    assert.equal(sound.read(0x1000), 0x34);
    assert.equal(sound.read(0x1001), 0);
    const saved = sound.snapshot();
    for (let run = 0; run < 2; run++) {
        if (run) sound.restore(saved);
        sound.mainWrite(0x1000, 0x99, 200);
        sound.request(false, 210);
        sound.sync(255);
        assert.equal(sound.read(0x1000), 0x99);
        assert.equal(sound.read(0x1001), 0x12);
    }
    assert.deepEqual(transfers.filter(e => e.access === "write").map(e => e.address), [0x1000, 0x1001, 0x1001]);
});

test("reset abandons an unfinished write and a pending request without committing data", () => {
    const { sound, transfers } = soundProgram([0x32, 0x00, 0x10]); // LD ($1000),A
    sound.cpu.state.a = 0x67;
    sound.request(true, 160);
    sound.reset(true, 180);
    sound.sync(400);
    assert.equal(sound.hasBus, false);
    assert.equal(sound.read(0x1000), 0);
    assert.equal(sound.cpu.state.pc, 0);
    assert.equal(transfers.some(e => e.access === "write"), false);
    sound.reset(false, 420);
    assert.equal(sound.hasBus, true); // the physical request line is still asserted
});

test("a banked work RAM write is visible only on completion, after DMA and before BUSACK", () => {
    const { sound, machine, transfers } = soundProgram([0x32, 0x23, 0x81]);
    sound.cpu.state.a = 0x7c;
    for (let i = 0; i < 9; i++) sound.write(0x6000, 0x1fe >>> i);
    machine.scheduleDMA(0, 420);
    sound.request(true, 180);
    sound.sync(420);
    assert.equal(sound.hasBus, false);
    assert.equal(machine.bus.peek8(0xff0123), 0);
    assert.deepEqual(transfers.filter(e => e.owner === "z80").map(e => e.tick), [60, 105, 150]);
    const snapshot = sound.snapshot();
    sound.sync(600);
    const access = transfers.at(-1);
    assert.equal(access.mapped, 0xff0123);
    assert.equal(access.value, 0x7c);
    assert.ok(access.tick > 420);
    assert.equal(sound.hasBus, true);
    assert.equal(machine.bus.peek8(0xff0123), 0x7c);
    machine.bus.write8(0xff0123, 0);
    sound.restore(snapshot);
    sound.sync(access.tick - 1);
    assert.equal(machine.bus.peek8(0xff0123), 0);
    sound.sync(access.tick);
    assert.deepEqual(transfers.at(-1), access);
    assert.equal(machine.bus.peek8(0xff0123), 0x7c);
});

test("shared cartridge read stalls the 68000 and both timelines repeat across DMA and time slices", () => {
    function run(dma, slices) {
        const { machine, transfers, lines, sound } = timing(handoffCartridge());
        if (dma) machine.scheduleDMA(11760, 700);
        let remaining = 20000;
        for (let i = 0; remaining; i++) {
            const count = Math.min(remaining, slices[i % slices.length]);
            machine.runTicks(count);
            remaining -= count;
        }
        const banked = transfers.find(e => e.mapped === 0x8123);
        assert.equal(banked.value, 0xa5);
        assert.equal(banked.start, 11835);
        assert.equal(banked.waitTicks, sound.waitStates * 15);
        assert.ok(transfers.every((e, i) => !i || e.tick >= transfers[i - 1].tick));
        assert.ok(transfers.every(e => e.tick % (e.owner === "z80" ? 15 : 7) === 0));
        const uploads = transfers.filter(e => e.owner === "m68k" && e.address >>> 16 === 0xa0);
        assert.equal(uploads.length, 50);
        assert.ok(uploads.every(e => e.waitTicks >= 7));
        assert.equal(machine.bus.peek8(0xff1ffe), 0xa5);
        assert.equal(machine.bus.peek8(0xff1fff), 1);
        return { transfers, lines, banked, ticks: machine.masterTicks, state: sound.snapshot() };
    }
    const plain = run(false, [20000]);
    assert.equal(plain.banked.waitTicks, 45);
    assert.equal(plain.transfers.find(e => e.start === 11851 && e.owner === "m68k").waitTicks, 70);
    const dma = run(true, [20000]);
    assert.ok(dma.banked.tick > 12460);
    assert.ok(dma.transfers.some(e => e.owner === "m68k" && e.waitTicks >= 700));
    assert.deepEqual(run(true, [1]), dma);
    assert.deepEqual(run(true, [7, 103, 818, 15, 3420]), dma);
});

test("adjacent DMA windows delay a word transfer once and reject invalid reservations", () => {
    const { machine, transfers } = timing();
    machine.scheduleDMA(0, 29);
    machine.scheduleDMA(29, 18);
    for (const args of [[10, 2], [48, -1], [48.5, 1], [48, 0], [48, Infinity]]) {
        assert.throws(() => machine.scheduleDMA(...args), RangeError);
    }
    assert.equal(machine.step(), 27); // wait to tick 49, the next 68000 edge
    assert.equal(transfers[6].waitTicks, 49);
    assert.equal(transfers[7].waitTicks, 0);
    assert.throws(() => machine.scheduleDMA(0, 5), /past/);
    machine.loadROM(testCartridge());
    assert.equal(machine.step(), 20);
});

test("bank contention varies with CPU phase and never charges fractional clocks", () => {
    // A 15-tick Z80 clock samples every offset in the 28-tick 68000 word cycle.
    const costs = new Set();
    for (let i = 0; i < 28; i++) {
        const arbiter = new Arbiter();
        const request = 15 * i;
        const start = request - request % 28;
        assert.equal(arbiter.main(start, 0), 0);
        const { wait, release } = arbiter.bank(request);
        const blocked = arbiter.main(start + 28, 0);
        assert.equal(blocked, release - start - 28);
        assert.equal(wait % 15, 0);
        assert.equal(blocked % 7, 0);
        costs.add([wait / 15, blocked / 7].join("/"));
    }
    assert.deepEqual([...costs].sort(), ["2/10", "3/10", "3/11", "3/12", "4/11", "4/12"]);
});

test("the sound window costs one extra 68000 clock only after ownership is established", () => {
    const rom = testCartridge();
    rom.set([0x10, 0x39, 0, 0xa0, 0, 0], 0x200); // MOVE.B ($A00000).L,D0
    const { machine, transfers } = timing(rom);
    assert.equal(machine.step(), 16);
    assert.equal(machine.cpu.d[0], 0xff);
    machine.loadROM(rom);
    machine.bus.write16(0xa11100, 0x100);
    machine.bus.write16(0xa11200, 0x100);
    machine.bus.write8(0xa00000, 0x67);
    assert.equal(machine.step(), 17);
    assert.equal(machine.cpu.d[0], 0x67);
    assert.deepEqual(transfers.filter(e => e.address === 0xa00000).map(e => e.waitTicks), [0, 7]);
});
