// Local deterministic state check. The report contains timing and hashes, never ROM or save bytes.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { Genesis } from "../dist/genesis.js";

const [file, count = "900", profile = "default"] = process.argv.slice(2);
const frames = Number(count);
if (!file || !Number.isSafeInteger(frames) || frames < 0 || !["default", "race", "fight"].includes(profile)) {
    throw new Error("Usage: node scripts/compare-state.mjs <ROM> [warmup frames] [default|race|fight]");
}

const digest = value => createHash("sha256").update(value).digest("hex");
function input(n) {
    if (profile === "race") return {
        start: n >= 400 && n < 1130 && n % 80 < 10, b: n >= 1500, right: n >= 1920 && n < 1950
    };
    if (profile === "fight") return {
        start: n > 175 && n < 925 && n % 80 < 10, right: n >= 1460 && n % 160 < 76,
        x: n >= 1510 && n % 95 < 14, c: n >= 1500 && n % 110 < 10
    };
    return { start: n % 120 < 10 && n < 750, right: n >= 800, c: n % 70 < 14 };
}

const machine = new Genesis(readFileSync(file));
machine.bus.io.setSixButton(1, true);
const inputs = [];
let last;
function record(frame) {
    const buttons = input(frame);
    const signature = JSON.stringify(buttons);
    if (signature !== last) inputs.push({ tick: machine.masterTicks, buttons });
    last = signature;
    machine.bus.io.setPad(1, buttons);
}
for (let n = 0; n < frames; n++) {
    record(n);
    machine.runFrame();
    machine.audio.drain();
}
machine.runTicks(170123);
const tick = machine.masterTicks;
const snapshot = machine.saveState();
const firstInput = inputs.length;
function sample() {
    const video = digest(machine.runFrame().pixels);
    const audio = digest(machine.audio.drain());
    return { tick: machine.masterTicks, pc: machine.cpu.pc, video, audio, state: digest(machine.saveState()) };
}
const expected = Array.from({ length: 120 }, (_, i) => {
    record(frames + i);
    return sample();
});
machine.loadState(snapshot);
if (digest(machine.saveState()) !== digest(snapshot)) throw new Error("State changed on restore");
let cursor = firstInput;
for (let i = 0; i < expected.length; i++) {
    const event = inputs[cursor];
    if (event && event.tick === machine.masterTicks) {
        machine.bus.io.setPad(1, event.buttons);
        cursor++;
    }
    const actual = sample();
    for (const [key, value] of Object.entries(expected[i])) {
        if (value !== actual[key]) throw new Error(`Frame ${i}, ${key}: expected ${value}, got ${actual[key]}`);
    }
}
console.log(JSON.stringify({ cartridge: machine.cartridge.sha256, region: machine.timing.standard, profile,
    warmup: frames, tick, snapshot: digest(snapshot), bytes: snapshot.length, matched: expected.length,
    framesHash: digest(JSON.stringify(expected)), inputs }, null, 2));
