import { test } from "node:test";
import assert from "node:assert/strict";
import { Genesis } from "../dist/genesis.js";
import { handoffCartridge, testCartridge } from "../scripts/fixture.mjs";

const request = 0xa11100, reset = 0xa11200, ram = 0xa00000;
const signatures = bus => [0x1ffc, 0x1ffe, 0x1fff].map(offset => bus.peek8(0xff0000 + offset));

test("68000 uploads code, releases the Z80 and recovers both signatures on the same ticks", () => {
    function run(slices) {
        const events = [];
        const machine = new Genesis(handoffCartridge(), { soundTrace: event => events.push(event) });
        let remaining = 896040;
        for (let i = 0; remaining; i++) {
            const ticks = Math.min(remaining, slices[i % slices.length]);
            machine.runTicks(ticks);
            remaining -= ticks;
        }
        const { bus, cpu, masterTicks } = machine;
        assert.equal(cpu.stopped, true);
        assert.equal(bus.sound.cpu.state.halted, true);
        assert.equal(bus.sound.hasBus, true);
        assert.deepEqual(signatures(bus), [0x5a, 0xa5, 1]);
        assert.equal(bus.read8(0xa01ffe), 0xa5);
        assert.equal(bus.sound.bankNumber, 1);
        assert.deepEqual(events.filter(e => e.action === "bank").map(e => e.value),
            [256, 128, 64, 32, 16, 8, 4, 2, 1]);
        assert.deepEqual(events.slice(-3), [
            { tick: 13937, action: "request" },
            { tick: 13937, action: "wait" },
            { tick: 13980, action: "grant", value: 43 }
        ]);
        return { events, masterTicks, pc: cpu.pc, sound: bus.sound.snapshot() };
    }
    const whole = run([896040]);
    assert.deepEqual(run([3420]), whole);
    assert.deepEqual(run([1, 13, 17, 63, 229]), whole);
    assert.deepEqual(run([1]), whole);
});

test("replay after the fourth serial bit reproduces the bank, grant, HALT and signatures", () => {
    const events = [];
    const machine = new Genesis(handoffCartridge(), { soundTrace: event => events.push(event) });
    machine.runTicks(10800);
    const { sound } = machine.bus;
    const saved = sound.snapshot();
    assert.equal(saved.bank, 32);
    assert.equal(saved.ram[0x1ffe], 0);
    events.length = 0;
    machine.runTicks(9200);
    const final = sound.snapshot();
    const expected = events.splice(0);
    assert.equal(final.ram[0x1ffe], 0xa5);
    // Recreate the same main bus timeline. Restore into a deliberately disturbed Z80.
    const replay = new Genesis(handoffCartridge(), { soundTrace: event => events.push(event) });
    replay.runTicks(10800);
    replay.bus.sound.write(0x6000, 1);
    replay.bus.sound.cpu.state.pc = 0;
    replay.bus.sound.restore(saved);
    events.length = 0;
    replay.runTicks(9200);
    assert.deepEqual(replay.bus.sound.snapshot(), final);
    assert.deepEqual(signatures(replay.bus), signatures(machine.bus));
    assert.deepEqual(events, expected);
    assert.equal(saved.ram[0x1ffe], 0);
});

test("BUSREQ and active-low RESET gate sound RAM, preserve it across reset and respect byte lanes", () => {
    const { bus } = new Genesis(testCartridge());
    bus.write16(request, 0x100);
    assert.equal(bus.read16(request), 0x100);
    bus.write8(ram, 0x76);
    bus.write8(reset + 1, 1);
    assert.equal(bus.sound.inReset, true);
    bus.write8(reset, 1);
    assert.equal(bus.read8(request), 0);
    assert.equal(bus.read8(ram), 0);
    bus.write8(ram + 0x2000, 0x76);
    assert.equal(bus.read8(ram), 0x76);
    bus.write8(ram + 0x3fff, 0x55);
    assert.equal(bus.read8(ram + 0x1fff), 0x55);
    bus.write16(reset, 0);
    assert.equal(bus.read8(ram), 0xff);
    bus.write16(reset, 0x100);
    assert.equal(bus.read8(ram), 0x76);
    bus.write8(request, 0);
    bus.write8(ram, 0);
    bus.sound.sync(59);
    assert.equal(bus.sound.cpu.state.halted, false);
    bus.sound.sync(60);
    assert.equal(bus.sound.cpu.state.halted, true);
    assert.equal(bus.sound.cpu.tStates, 4);
});

test("a running Z80 finishes its machine cycle before grant, and the request can be cancelled", () => {
    const { sound } = new Genesis(testCartridge()).bus;
    sound.reset(false, 0);
    sound.request(true, 1); // NOP occupies ticks 0..59
    assert.equal(sound.hasBus, false);
    sound.request(false, 20);
    sound.sync(61);
    assert.equal(sound.cpu.tStates, 4);
    sound.request(true, 62);
    sound.sync(119);
    assert.equal(sound.hasBus, false);
    sound.sync(120);
    assert.equal(sound.hasBus, true);
    sound.sync(2000);
    assert.equal(sound.cpu.tStates, 8);
    sound.request(false, 2000);
    sound.sync(2069);
    assert.equal(sound.cpu.tStates, 8);
    sound.sync(2070);
    assert.equal(sound.cpu.tStates, 12);
});

test("banked ROM cannot be written and banked work RAM is write-only", () => {
    const { bus } = new Genesis(handoffCartridge());
    const { sound } = bus;
    function select(bank) {
        for (let i = 0; i < 9; i++) sound.write(0x6000, bank >>> i);
    }
    select(1);
    sound.write(0x8123, 0x99);
    assert.equal(sound.read(0x8123), 0xa5);
    select(0x1fe);
    sound.write(0x8123, 0x34);
    assert.equal(bus.peek8(0xff0123), 0x34);
    assert.equal(sound.read(0x8123), 0xff);
    select(0x140); // No recursive access to the local sound window
    sound.write(0x8000, 0x65);
    assert.equal(sound.read(0), 0);
    assert.equal(sound.read(0x8000), 0xff);
});

test("invalid time budgets leave the scheduler intact and ROM replacement starts at zero", () => {
    const machine = new Genesis(handoffCartridge());
    for (const invalid of [-1, 0.5, NaN, Infinity, 2 ** 53]) assert.throws(() => machine.runTicks(invalid), RangeError);
    machine.runTicks(1);
    const before = machine.masterTicks;
    machine.runTicks(before - 1);
    assert.equal(machine.masterTicks, before);
    machine.runTicks(15000);
    machine.loadROM(testCartridge());
    assert.equal(machine.masterTicks, 0);
    assert.equal(machine.bus.sound.bankNumber, 0);
    assert.equal(machine.bus.sound.inReset, true);
    machine.runTicks(210);
    assert.equal(machine.masterTicks, 210);
});
