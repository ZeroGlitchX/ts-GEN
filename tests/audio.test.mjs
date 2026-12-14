import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { PSG } from "../dist/psg.js";
import { Mixer, MASTER_HZ } from "../dist/mixer.js";
import { FM_TICKS, YM2612 } from "../dist/ym2612.js";
import { Genesis } from "../dist/genesis.js";
import { testCartridge } from "../scripts/fixture.mjs";

function register(mix, address, data, time = 0, bank = 0) {
    mix.writeFM(2 * bank, address, time);
    mix.writeFM(2 * bank + 1, data, time);
}

function note(mix, pan = 128, channel = 0) {
    const bank = Number(channel >= 3), n = channel % 3;
    // Algorithm 7 with only the first operator keyed. F-number 1081 in block 4 is about 439 Hz.
    for (const [base, value] of [[0x30, 1], [0x50, 31], [0x80, 15], [0xb0, 7], [0xb4, pan],
        [0xa4, 0x24], [0xa0, 0x39]]) register(mix, base + n, value, 0, bank);
    register(mix, 0x28, 16 + 4 * bank + n);
}

test("PSG latch, continuation, master divider, attenuation and mute", () => {
    const psg = new PSG();
    psg.write(0x83);
    psg.write(1); // period 19
    psg.write(0x90);
    assert.equal(psg.sample(19 * 240), -1);
    assert.equal(psg.sample(20 * 240), 1);
    psg.write(10);
    assert.equal(psg.sample(38 * 240), 0.1);
    assert.equal(psg.sample(39 * 240), -0.1);
    psg.write(0x9f);
    assert.equal(psg.sample(40 * 240), 0);
});

test("Sega white noise uses taps 0 and 3, periodic noise follows tone 2", () => {
    const psg = new PSG();
    psg.write(0xe4);
    const states = Array.from({ length: 16 }, (_, n) => {
        psg.sample((n + 1) * 32 * 240);
        return psg.noiseState;
    });
    assert.deepEqual(states.slice(10), [16, 8, 0x8004, 0x4002, 0x2001, 0x9000]);
    psg.write(0xc5);
    psg.write(0xe3);
    assert.equal(psg.noiseState, 0x8000);
    psg.sample((512 + 150) * 240);
    assert.equal(psg.noiseState, 1);
    psg.sample((512 + 160) * 240);
    assert.equal(psg.noiseState, 0x8000);
});

test("A and B overflow independently, flags survive polling and busy expires", () => {
    const mix = new Mixer();
    for (const [reg, v] of [[0x24, 255], [0x25, 3], [0x26, 255], [0x27, 15]]) register(mix, reg, v);
    assert.equal(mix.status(FM_TICKS - 1), 128);
    assert.equal(mix.status(FM_TICKS), 129);
    assert.equal(mix.status(1344), 1);
    assert.equal(mix.status(FM_TICKS * 16 - 1), 1);
    assert.equal(mix.status(FM_TICKS * 16), 3);
    register(mix, 0x27, 16, FM_TICKS * 16);
    assert.equal(mix.status(FM_TICKS * 32), 2);
    register(mix, 0x27, 32, FM_TICKS * 32);
    assert.equal(mix.status(FM_TICKS * 49), 0);
});

test("all six FM channels produce a pitched note, pan independently and release", () => {
    for (let ch = 0; ch < 6; ch++) {
        const mix = new Mixer();
        note(mix, ch % 2 ? 64 : 128, ch);
        const end = Math.floor(MASTER_HZ / 10);
        mix.sync(end);
        const pcm = mix.drain();
        let crossings = 0;
        for (let i = ch % 2; i < pcm.length; i += 2) {
            assert.equal(pcm[i ^ 1], 0);
            if (i >= 2 && pcm[i] > 0 && pcm[i - 2] <= 0) crossings++;
        }
        assert.equal(crossings, 44);
        register(mix, 0x28, ch % 3 + (ch >= 3 ? 4 : 0), end);
        mix.sync(end * 2);
        assert.ok(mix.drain().slice(-200).every(v => v === 0));
    }
});

test("channel 3 special pitches and LFO change the keyed operator", () => {
    function tone(special, lfo) {
        const mix = new Mixer();
        note(mix, 0x87, 2);
        register(mix, 0x27, special ? 64 : 0);
        register(mix, 0xac + 1, 0x1c);
        register(mix, 0xa9, 0x39);
        register(mix, 0x22, lfo ? 15 : 0);
        mix.sync(Math.floor(MASTER_HZ / 10));
        const samples = mix.drain().filter((_, i) => !(i & 1));
        return samples;
    }
    const half = tone(true, false);
    assert.equal(half.filter((value, i) => i && value > 0 && half[i - 1] <= 0).length, 22);
    assert.notDeepEqual(tone(false, false), tone(false, true));
});

test("all eight algorithms route distinct four-operator signals with feedback", () => {
    const outputs = new Set();
    for (let alg = 0; alg < 8; alg++) {
        const fm = new YM2612();
        const set = (reg, value) => { fm.write(0, reg, 0); fm.write(1, value, 0); };
        for (let i = 0; i < 4; i++) {
            set(0x30 + i * 4, i + 1);
            set(0x40 + i * 4, i * 5);
            set(0x50 + i * 4, 31);
        }
        set(0xb0, alg | 0x18);
        set(0xa4, 0x24);
        set(0xa0, 0x39);
        set(0x28, 0xf0);
        const values = Array.from({ length: 128 }, () => { fm.sample(); return fm.left; });
        assert.ok(values.every(Number.isFinite));
        outputs.add(values.join(","));
    }
    assert.equal(outputs.size, 8);
});

test("a right-panned DAC ramp replaces channel 6 and disabling it restores FM", () => {
    const fm = new YM2612();
    fm.write(2, 0xb6, 0);
    fm.write(3, 64, 0);
    fm.write(0, 0x2b, 0);
    fm.write(1, 128, 0);
    fm.write(0, 0x2a, 0);
    for (let value = 0; value < 256; value++) {
        fm.write(1, value, value * FM_TICKS);
        fm.sample();
        assert.equal(fm.left, 0);
        assert.equal(fm.right, (value - 128) / 128);
    }
    fm.write(0, 0x2b, 256 * FM_TICKS);
    fm.write(1, 0, 256 * FM_TICKS);
    fm.sample();
    assert.equal(fm.right, 0);
});

test("68000 and Z80 drive the same clocked chips, with grants and byte lanes", () => {
    const rom = testCartridge();
    rom.set([0x4e, 0x72, 0x27, 0], 0x200);
    const machine = new Genesis(rom);
    const { bus, audio } = machine;
    bus.write8(0xa04000, 0x28);
    bus.write8(0xc00010, 0x90);
    assert.equal(audio.fmWrites + audio.psgWrites, 0);
    bus.write16(0xa11100, 0x100);
    bus.write16(0xa11200, 0x100);
    bus.write8(0xa04000, 0x2b);
    bus.write8(0xa04001, 128);
    assert.equal(bus.peek8(0xa04000), 128);
    bus.write16(0xc00010, 0x0084);
    bus.write8(0xc00011, 0x02);
    // LD A,byte / LD (address),A for each audio port, then HALT.
    let pc = 0;
    for (const [port, data] of [[0x4000, 0x2a], [0x4001, 255], [0x7f11, 0x90]]) {
        for (const byte of [0x3e, data, 0x32, port & 255, port >>> 8]) bus.write8(0xa00000 + pc++, byte);
    }
    bus.write8(0xa00000 + pc, 0x76);
    bus.write16(0xa11100, 0);
    machine.runTicks(200000);
    assert.deepEqual([audio.fmWrites, bus.sound.fmWrites, audio.dacWrites, audio.psgWrites], [4, 2, 1, 3]);
    const out = audio.drain();
    assert.ok(out.some(v => v > 0.18));
    assert.ok(out.some(v => v > 0.03 && v < 0.04));
    assert.equal(audio.status(), 0);
    machine.loadROM(rom);
    assert.equal(machine.audio.drain().length, 0);
});

for (const hz of [44100, 48000]) {
    test(`${hz} Hz sample count and pre-volume hash survive irregular host chunks`, () => {
        function capture(step) {
            const mix = new Mixer(hz);
            note(mix);
            mix.writePSG(0x84, 0);
            mix.writePSG(0x12, 0);
            mix.writePSG(0x92, 0);
            let frames = 0;
            const digest = createHash("sha256");
            for (let t = 0; t < MASTER_HZ; t += step) {
                mix.sync(Math.min(t + step, MASTER_HZ));
                const pcm = mix.drain();
                frames += pcm.length / 2;
                digest.update(pcm);
            }
            assert.equal(frames, hz);
            assert.equal(mix.frames, hz);
            return digest.digest("hex");
        }
        const whole = capture(MASTER_HZ);
        assert.equal(capture(23017), whole);
        assert.equal(whole, hz === 44100 ?
            "76af8eddee91fc65bf6a349f7beda3e5ef3798eaffeeabd0b355a2899f56c89d" :
            "af35c932708261664abceda804d69bac0559481a7cc4600fa0bcdfbf06480324");
    });
}

test("an undrained mixer retains the last second and resets cleanly after drain", () => {
    const mix = new Mixer(8000);
    mix.sync(MASTER_HZ);
    register(mix, 0x2b, 128, MASTER_HZ);
    register(mix, 0x2a, 255, MASTER_HZ);
    mix.sync(2 * MASTER_HZ);
    const pcm = mix.drain();
    assert.equal(pcm.length, 16000);
    assert.ok(pcm.every(value => value > 0.1));
    assert.equal(mix.drain().length, 0);
});
