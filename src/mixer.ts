import { PSG } from "./psg.js";
import { YM2612, FM_TICKS } from "./ym2612.js";

export const MASTER_HZ = 53693175;
export const psgPort = (address: number) => (address & 0xe700f8) === 0xc00010;

/** One bounded stereo queue in the host sample domain. Volume is a host concern. */
export class Mixer {
    private fm = new YM2612();
    private readonly psg = new PSG();
    private readonly queue: Float32Array;
    private writeIndex = 0;
    private count = 0;
    private nextFM = FM_TICKS;
    private phase = 0;
    private time = 0;
    frames = 0;
    fmWrites = 0;
    psgWrites = 0;
    dacWrites = 0;

    constructor(readonly sampleRate = 48000) {
        if (!Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 384000) {
            throw new RangeError("Invalid audio sample rate");
        }
        this.queue = new Float32Array(sampleRate * 2);
    }

    resetFM(tick: number): void {
        this.sync(tick);
        this.fm = new YM2612();
        this.nextFM = tick + FM_TICKS;
    }

    writeFM(port: number, value: number, tick: number): void {
        this.sync(tick);
        this.fmWrites++;
        if (this.fm.write(port, value, tick)) this.dacWrites++;
    }

    writePSG(value: number, tick: number): void {
        this.sync(tick);
        this.psg.sample(tick);
        this.psg.write(value);
        this.psgWrites++;
    }

    status(tick?: number): number {
        if (tick !== undefined) this.sync(tick);
        return this.fm.status(this.time);
    }

    private advanceFM(end: number): void {
        while (this.nextFM <= end) {
            this.fm.sample();
            this.nextFM += FM_TICKS;
        }
    }

    sync(tick: number): void {
        if (tick <= this.time) return;
        while (true) {
            const gap = Math.ceil((MASTER_HZ - this.phase) / this.sampleRate);
            if (this.time + gap > tick) break;
            this.time += gap;
            this.phase += gap * this.sampleRate - MASTER_HZ;
            this.advanceFM(this.time);
            const mono = this.psg.sample(this.time) * 0.075;
            this.queue[this.writeIndex++] = this.fm.left * 0.11 + mono;
            this.queue[this.writeIndex++] = this.fm.right * 0.11 + mono;
            if (this.writeIndex === this.queue.length) this.writeIndex = 0;
            this.count = Math.min(this.queue.length, this.count + 2);
            this.frames++;
        }
        this.phase += (tick - this.time) * this.sampleRate;
        this.time = tick;
        this.advanceFM(tick);
        this.fm.timers(tick);
    }

    /** Oldest first, interleaved L/R. If the host falls behind, retain the latest second. */
    drain(): Float32Array {
        const out = new Float32Array(this.count);
        const start = this.writeIndex - this.count;
        if (start < 0) out.set(this.queue.subarray(start));
        out.set(this.queue.subarray(Math.max(start, 0), this.writeIndex), Math.max(-start, 0));
        this.count = 0;
        return out;
    }
}
