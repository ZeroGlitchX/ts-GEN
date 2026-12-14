import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { Genesis } from "../dist/genesis.js";
import { interleave, testCartridge, handoffCartridge } from "../scripts/fixture.mjs";
import { videoCartridge } from "../scripts/video-cartridge.mjs";
import { Battery, Slots } from "../storage.js";

function sramROM() {
    const rom = testCartridge();
    const view = new DataView(rom.buffer);
    rom.set(Buffer.from("RA"), 0x1b0);
    view.setUint16(0x1b2, 0xe020);
    view.setUint32(0x1b4, 0x200000);
    view.setUint32(0x1b8, 0x2000ff);
    return rom;
}

function digest(...values) {
    const hash = createHash("sha256");
    for (const value of values) hash.update(value);
    return hash.digest("hex");
}

test("mid-copy restore reproduces 120 frames, stereo, CPU, RAM, controller and video state", () => {
    const machine = new Genesis(testCartridge(), { sampleRate: 44100 });
    machine.runFrame();
    machine.audio.drain();
    const { bus, vdp } = machine;
    bus.io.setSixButton(1, true);
    bus.io.setPad(1, { a: true, x: true });
    bus.write8(0xa10009, 64);
    bus.write8(0xa10003, 64);
    machine.audio.writePSG(0x85, machine.masterTicks);
    machine.audio.writePSG(0x90, machine.masterTicks);
    for (let i = 0; i < 256; i++) vdp.vram[0x400 + i] = i;
    // Copy 256 bytes from $400 to $800. The CPU can run during a VRAM-local copy.
    for (const op of [0x8114, 0x8f01, 0x9300, 0x9401, 0x9500, 0x9604, 0x97c0, 0x0800, 0xc0]) vdp.write(4, op);
    machine.runTicks(3000);
    assert.ok(vdp.remaining > 0 && vdp.remaining < 256);
    const saved = machine.saveState();
    const replay = () => Array.from({ length: 120 }, (_, n) => {
        machine.bus.io.setPad(1, { left: !!(n & 1) });
        machine.bus.write16(0xff0220, n);
        const frame = machine.runFrame();
        const audio = machine.audio.drain();
        if (!n) {
            assert.ok(audio.some(v => v !== 0));
            assert.deepEqual(machine.vdp.vram.slice(0x800, 0x900), machine.vdp.vram.slice(0x400, 0x500));
        }
        return digest(frame.pixels, audio, machine.saveState());
    });
    const expected = replay();
    machine.loadState(saved);
    assert.ok(machine.vdp.remaining > 0);
    assert.deepEqual(machine.saveState(), saved);
    assert.deepEqual(replay(), expected);
});

test("restoring a Z80 bus cycle preserves its suspended instruction and input log", () => {
    const machine = new Genesis(handoffCartridge());
    for (let i = 0; i < 2000 && machine.bus.sound.bankNumber !== 32; i++) machine.step();
    assert.equal(machine.bus.sound.bankNumber, 32);
    for (let i = 0; i < 100 && !machine.bus.sound.snapshot().origin?.inputs.length; i++) machine.step();
    assert.ok(machine.bus.sound.snapshot().origin?.inputs.length);
    const state = machine.saveState();
    machine.runTicks(90000);
    const final = machine.saveState();
    machine.loadState(state);
    machine.runTicks(90000);
    assert.deepEqual(machine.saveState(), final);
});

test("frames and partial scanlines round trip across normalized layouts without replaying reset", () => {
    const rom = videoCartridge(256, 320);
    const first = new Genesis(rom, { filename: "a.md" });
    first.runFrame();
    first.runFrame();
    first.runTicks(250000);
    const saved = first.saveState();
    const events = [];
    const other = new Genesis(interleave(rom), { filename: "b.smd", trace: e => events.push(e), videoTrace: e => events.push(e) });
    assert.equal(other.saveKey, first.saveKey);
    events.length = 0;
    other.loadState(saved);
    assert.equal(events.length, 0);
    assert.equal(other.cartridge.filename, "b.smd");
    assert.deepEqual(other.vdp.frame, first.vdp.frame);
    assert.deepEqual(other.runFrame(), first.runFrame());
    assert.ok(events.length > 0);
    assert.deepEqual(other.saveState(), first.saveState());
});

test("profile, checksum, version, size and cartridge failures leave the active machine untouched", () => {
    const rom = sramROM();
    const machine = new Genesis(rom);
    machine.bus.write16(0x200000, 0xbeef);
    const original = machine.saveState();
    const before = machine.bus;
    function signed(bytes) {
        bytes.set(createHash("sha256").update(bytes.subarray(32)).digest());
        return bytes;
    }
    const old = original.slice();
    old[32 + "ts-GEN/state/".length] ^= 1;
    const bad = original.slice();
    bad[333] ^= 1;
    const wrong = rom.slice();
    wrong[1000]++;
    for (const invalid of [undefined, signed(old), bad, signed(original.slice(0, -10)), new Uint8Array(2),
        new Genesis(wrong).saveState(), new Genesis(rom, { region: "pal" }).saveState(),
        new Genesis(rom, { sampleRate: 44100 }).saveState(), machine.saveBattery()]) {
        assert.throws(() => machine.loadState(invalid));
        assert.equal(machine.bus, before);
        assert.deepEqual(machine.saveState(), original);
    }
});

test("battery data survives cartridge restart and can be protected from an older save slot", () => {
    const rom = sramROM();
    const machine = new Genesis(rom);
    machine.bus.write16(0x200000, 0x1234);
    const state = machine.saveState();
    machine.bus.write16(0x200000, 0xabcd);
    const battery = machine.saveBattery();
    machine.loadState(state, { preserveBattery: true });
    assert.equal(machine.bus.read16(0x200000), 0xabcd);
    machine.loadState(state);
    assert.equal(machine.bus.read16(0x200000), 0x1234);
    machine.loadROM(interleave(rom));
    machine.loadBattery(battery);
    assert.equal(machine.bus.read16(0x200000), 0xabcd);
    battery[0]++;
    assert.throws(() => machine.loadBattery(battery), /checksum/);
    assert.equal(machine.bus.read16(0x200000), 0xabcd);
});

test("failed cartridge writes remain recoverable and retry on the original key", t => {
    const store = new Map();
    let blocked = true;
    const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
        getItem: k => store.get(k),
        setItem: (k, v) => { if (blocked) throw new Error("quota"); store.set(k, v); }
    }});
    t.after(() => {
        if (original) Object.defineProperty(globalThis, "localStorage", original);
        else delete globalThis.localStorage;
    });
    const rom = sramROM();
    const first = new Battery(new Genesis(rom));
    first.machine.bus.write16(0x200002, 0x9876);
    assert.match(first.flush(), /tab only/);
    blocked = false;
    const second = new Battery(new Genesis(rom));
    assert.equal(second.machine.bus.read16(0x200002), 0x9876);
    second.flush();
    assert.equal(store.size, 1);
    const reboot = new Battery(new Genesis(interleave(rom)));
    assert.equal(reboot.machine.bus.read16(0x200002), 0x9876);
});

test("unavailable slot storage keeps a tab copy isolated by game and slot", async () => {
    const slots = new Slots();
    const data = new Uint8Array([1, 2, 3]);
    assert.equal(await slots.save("one", "4", data), false);
    assert.deepEqual(await slots.load("one", "4"), data);
    assert.deepEqual(await slots.occupied("one"), ["4"]);
    assert.deepEqual(await slots.occupied("two"), []);
});

test("browser time slices retain the sub-tick remainder when a slot is loaded", () => {
    const machine = new Genesis(testCartridge());
    const elapsed = 1000 / 59.92274;
    machine.runMilliseconds(elapsed);
    const state = machine.saveState();
    const run = () => {
        for (let i = 0; i < 17; i++) machine.runMilliseconds(elapsed);
        return machine.saveState();
    };
    const result = run();
    machine.loadState(state);
    assert.deepEqual(run(), result);
    assert.throws(() => machine.runMilliseconds(-0.1), RangeError);
});
