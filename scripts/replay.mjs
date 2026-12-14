import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { Genesis } from "../dist/genesis.js";
import { MASTER_HZ } from "../dist/mixer.js";

const [path, duration = "1320", mode = "repeat"] = process.argv.slice(2);
const frames = Number(duration);
if (!path || !Number.isSafeInteger(frames) || frames < 1 || !["repeat", "once", "idle", "diagnostic"].includes(mode)) {
    throw new Error("Usage: node scripts/replay.mjs <ROM> [frames] [repeat|once|idle|diagnostic]");
}
const rom = readFileSync(path);

function buttons(n) {
    if (mode === "diagnostic") return {
        start: n > 270 && n < 282,
        down: (n > 302 && n < 309) || (n > 318 && n < 325),
        a: n > 340 && n < 350
    };
    const start = (n >= 145 && n < 156) || (n >= 610 && n < 625);
    return mode === "idle" ? { start } : { start, right: n >= 850, c: n > 850 && n % 90 < 15 };
}

function play(machine) {
    const video = createHash("sha256"), audio = createHash("sha256");
    let samples = 0, peak = 0, maxDrift = 0;
    for (let n = 0; n < frames; n++) {
        machine.bus.io.setPad(1, buttons(n));
        const frame = machine.runFrame();
        const pcm = machine.audio.drain();
        samples += pcm.length / 2;
        for (const value of pcm) peak = Math.max(peak, Math.abs(value));
        const ideal = machine.masterTicks * machine.audio.sampleRate / MASTER_HZ;
        const drift = ideal - samples;
        assert.ok(drift >= 0 && drift < 1, "Audio drift reached one sample");
        maxDrift = Math.max(maxDrift, drift);
        video.update(frame.pixels);
        audio.update(pcm);
        if ((n + 1) % 3600 === 0) console.log("Frames", n + 1, "stereo pairs", samples);
    }
    return {
        frames, ticks: machine.masterTicks, samples, maxDrift, peak,
        fm: machine.audio.fmWrites, z80FM: machine.bus.sound.fmWrites,
        dac: machine.audio.dacWrites, psg: machine.audio.psgWrites,
        video: video.digest("hex"), audio: audio.digest("hex")
    };
}

const machine = new Genesis(rom);
const first = play(machine);
console.log(first);
if (mode === "repeat") {
    machine.loadROM(rom);
    assert.deepEqual(play(machine), first);
    console.log("Power-on replay matched video, stereo audio, writes and elapsed time.");
}
