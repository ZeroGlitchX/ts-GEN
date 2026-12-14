import { Mode5 } from "./mode5.js";
import { counter, FRAME_LINES, HEIGHT, hBlank, LINE_TICKS, slotAfter, type Width } from "./videoTiming.js";

export function videoPort(address: number): boolean {
    return (address & 0xe700e0) === 0xc00000 && (address & 31) < 16;
}

export interface VideoFrame {
    number: number;
    tick: number;
    width: Width;
    height: number;
    pixels: Uint8Array;
}

export interface VideoEvent {
    tick: number;
    line: number;
    event: "frame" | "irq" | "z80" | "memory" | "fill" | "copy" | "complete" | "stall";
    value: number;
}

interface Hooks {
    irq?(level: number): void;
    zIRQ?(on: boolean): void;
    memory?(address: number): number;
    available?(tick: number): number;
    reserve?(tick: number, ticks: number): void;
    trace?(event: VideoEvent): void;
}

interface Write { code: number; address: number; value: number; slots: number }
interface DMA {
    kind: "memory" | "fill" | "copy";
    code: number;
    address: number;
    source: number;
    remaining: number;
    increment: number;
    start: number;
    slots: number;
    seed?: number;
}

const wordSlots = (code: number) => code === 1 || code === 0 ? 2 : 1;
const lineAt = (tick: number) => Math.floor(tick / LINE_TICKS) % FRAME_LINES;

/** NTSC, 224-line, non-interlaced Mode 5. All public times are master ticks. */
export class Vdp {
    readonly vram = new Uint8Array(65536);
    readonly cram = new Uint16Array(64);
    readonly vsram = new Uint16Array(40);
    readonly registers = new Uint8Array(24);
    private readonly renderer = new Mode5(this.vram, this.cram, this.vsram, this.registers);
    private readonly fifo: Write[] = [];
    private dma?: DMA;
    private latch?: number;
    private code = 0;
    private address = 0;
    private readSlots = 0;
    private buffer = 0;
    private hvLatch?: number;
    private time = 0;
    private flags = 0;
    private hCounter = 0;
    private horizontal = false;
    private vertical = false;
    private level = 0;
    private lineWide = false;
    private width: Width = 256;
    private interlace = 0;
    private field = 0;
    private pixels = new Uint8Array(0);
    frame?: VideoFrame;

    constructor(private readonly hooks: Hooks = {}) {}

    get tick() { return this.time; }
    get line() { return lineAt(this.time); }
    get wide() { return !!(this.registers[12] & 1); }
    get enabled() { return (this.registers[1] & 0x44) === 0x44; }
    private get height() { return this.interlace === 6 ? HEIGHT * 2 : HEIGHT; }
    get busy() { return this.dma !== undefined; }
    get remaining() { return this.dma?.remaining ?? 0; }
    get fifoDepth() { return this.fifo.length; }
    get interrupt() { return this.level; }
    get cursor() { return this.address; }

    private log(event: VideoEvent["event"], value: number): void {
        this.hooks.trace?.({ tick: this.time, line: this.line, event, value });
    }

    private updateIRQ(): void {
        const level = this.vertical && (this.registers[1] & 32) ? 6 :
            this.horizontal && (this.registers[0] & 16) ? 4 : 0;
        if (level !== this.level) {
            this.level = level;
            this.hooks.irq?.(level);
            this.log("irq", level);
        }
    }

    acknowledge(level: number): void {
        if (level === 6) this.vertical = false;
        if (level === 4) this.horizontal = false;
        this.updateIRQ();
    }

    private lineStart(): void {
        const y = this.line;
        if (y === HEIGHT) {
            this.frame = { number: (this.frame?.number ?? 0) + 1, tick: this.time,
                width: this.width, height: this.height, pixels: this.pixels };
            this.log("frame", this.width);
        }
        if (y === HEIGHT + 1) {
            this.hooks.zIRQ?.(false);
            this.log("z80", 0);
        }
        // The last blank line already reloaded R10. Line zero counts too.
        if (y > HEIGHT) this.hCounter = this.registers[10];
        else if (this.hCounter-- === 0) {
            this.hCounter = this.registers[10];
            this.horizontal = true;
            this.updateIRQ();
        }
    }

    private draw(): void {
        if (!this.line) {
            this.width = this.wide ? 320 : 256;
            const mode = this.registers[12] & 6;
            this.field = (mode & 2) && mode === this.interlace ? this.field ^ 1 : 0;
            this.interlace = mode;
            this.pixels = new Uint8Array(this.width * this.height * 4);
        }
        if (this.interlace === 6) {
            // Deinterlace at the current scroll position to avoid combing in motion.
            // Only the active field may change sprite collision and overflow status.
            this.renderer.render(this.pixels, this.width, this.line, this.enabled, this.field ^ 1);
            this.flags |= this.renderer.render(this.pixels, this.width, this.line, this.enabled, this.field);
        } else {
            this.flags |= this.renderer.render(this.pixels, this.width, this.line, this.enabled);
        }
    }

    // A service slot is byte-wide for VRAM and word-wide for the other memories.
    private nextSlot(from: number, colorDMA = false): number {
        const blank = !this.enabled || lineAt(from) >= HEIGHT;
        const slot = slotAfter(from, this.wide, blank, colorDMA);
        if (slot !== Infinity) return slot;
        const boundary = from - from % LINE_TICKS + LINE_TICKS;
        return slotAfter(boundary, this.wide, lineAt(boundary) >= HEIGHT, colorDMA);
    }

    private get filling() { return this.dma?.kind === "fill" && this.dma.seed === undefined; }

    private serviceTime(): number {
        if (this.fifo.length) return this.nextSlot(this.time);
        if (this.dma && !this.filling) {
            return this.nextSlot(Math.max(this.time, this.dma.start), this.dma.kind === "memory" && this.dma.code !== 1);
        }
        return this.readSlots ? this.nextSlot(this.time) : Infinity;
    }

    sync(tick: number): void {
        while (this.time < tick) {
            // Latch the scanline phase so a width change cannot skip or repeat an event.
            if (this.time % LINE_TICKS === 0) this.lineWide = this.wide;
            const start = this.time - this.time % LINE_TICKS;
            const boundary = start + LINE_TICKS;
            const draw = start + (this.lineWide ? 872 : 860);
            const vint = start + (this.lineWide ? 788 : 770);
            const slot = this.serviceTime();
            let next = Math.min(tick, boundary, slot);
            if (this.line < HEIGHT && draw > this.time) next = Math.min(next, draw);
            if (this.line === HEIGHT && vint > this.time) next = Math.min(next, vint);
            this.time = next;
            if (next === slot) this.service();
            if (next === boundary) this.lineStart();
            if (next === draw && this.line < HEIGHT) this.draw();
            if (next === vint && this.line === HEIGHT) {
                this.vertical = true;
                this.updateIRQ();
                this.hooks.zIRQ?.(true);
                this.log("z80", 1);
            }
        }
    }

    /** Return the next time to retry a blocked CPU port transfer. */
    retry(port: number, write: boolean): number {
        if ((port & 0x1c) !== 0) return 0;
        if (write ? this.fifo.length === 4 : this.readSlots > 0) return this.serviceTime();
        return 0;
    }

    stall(ticks: number): void { this.log("stall", ticks); }

    private status(): number {
        return 0x3400 | (this.fifo.length === 0 ? 512 : this.fifo.length === 4 ? 256 : 0) |
            (this.vertical ? 128 : 0) | (this.field << 4) | this.flags |
            (!this.enabled || this.line >= HEIGHT ? 8 : 0) |
            (hBlank(this.time % LINE_TICKS, this.wide) ? 4 : 0) | (this.busy ? 2 : 0);
    }

    peek(port: number): number {
        switch (port & 0x1c) {
            case 0: return this.buffer;
            case 4: return this.status();
            case 8: case 12: return this.hvLatch ?? counter(this.time, this.wide, this.interlace);
            default: return 0xffff;
        }
    }

    read(port: number): number {
        const result = this.peek(port);
        switch (port & 0x1c) {
            case 0:
                this.latch = undefined;
                if (this.readSlots) throw new Error("VDP read buffer pending");
                if (this.readMode()) {
                    this.increment();
                    this.readSlots = wordSlots(this.code);
                }
                break;
            case 4:
                this.latch = undefined;
                this.flags = 0;
                break;
        }
        return result;
    }

    write(port: number, value: number): void {
        value &= 0xffff;
        switch (port & 0x1c) {
            case 0: {
                if (this.fifo.length === 4) throw new Error("VDP FIFO full");
                this.latch = undefined;
                this.readSlots = 0;
                this.fifo.push({ address: this.address, code: this.code, value, slots: wordSlots(this.code) });
                this.increment();
                if (this.dma && this.filling) {
                    this.dma.address = this.address;
                    this.dma.seed = value >>> 8;
                    this.log("fill", this.dma.remaining);
                }
                break;
            }
            case 4: this.control(value); break;
        }
    }

    private increment(): void { this.address = (this.address + this.registers[15]) & 0xffff; }
    private readMode(): boolean { return this.code === 0 || this.code === 4 || this.code === 8; }

    private control(value: number): void {
        if (this.latch === undefined) {
            this.readSlots = 0;
            if ((value & 0xc000) !== 0x8000) {
                this.latch = value;
                return;
            }
            const index = (value >>> 8) & 31;
            this.code = 0;
            if (index >= 24 || (index > 10 && !(this.registers[1] & 4))) return;
            const old = this.registers[index];
            this.registers[index] = value;
            if (index === 0 && ((old ^ value) & 2)) this.hvLatch = value & 2 ? counter(this.time, this.wide, this.interlace) : undefined;
            if (index === 10 && (!this.time || this.line >= HEIGHT)) this.hCounter = value & 255;
            if (index <= 1) this.updateIRQ();
            return;
        }
        this.address = (this.latch & 0x3fff) | ((value & 3) << 14);
        const command = (this.latch >>> 14) | ((value >>> 2) & 0x3c);
        this.latch = undefined;
        this.code = command & 31;
        if ((command & 32) && (this.registers[1] & 16)) this.beginDMA();
        else if (this.readMode()) this.readSlots = wordSlots(this.code);
    }

    private service(): void {
        const first = this.fifo[0];
        if (first) {
            if (--first.slots === 0) {
                this.store(first.code, first.address, first.value);
                this.fifo.shift();
            }
        } else if (this.dma && !this.filling) this.transfer(this.dma);
        else if (this.readSlots && --this.readSlots === 0) {
            const a = this.address & 0xfffe;
            this.buffer = this.code === 8 ? this.cram[(a >>> 1) & 63] :
                this.code === 4 ? this.vsram[(a >>> 1) & 63] ?? this.vsram[0] :
                (this.vram[a] << 8) | this.vram[a + 1];
        }
    }

    private store(code: number, address: number, value: number): void {
        const index = (address >>> 1) & 63;
        if (code === 1) {
            this.vram[address] = value >>> 8;
            this.vram[address ^ 1] = value;
        } else if (code === 3) this.cram[index] = value & 0xeee;
        else if (code === 5 && index < 40) this.vsram[index] = value & 0x7ff;
    }

    private beginDMA(): void {
        const r = this.registers;
        const kind = !(r[23] & 128) ? "memory" : r[23] & 64 ? "copy" : "fill";
        if (kind === "copy" ? !(this.code & 16) : kind === "fill" ? this.code !== 1 :
            this.code !== 1 && this.code !== 3 && this.code !== 5) return;
        const remaining = (r[19] | (r[20] << 8)) || 65536;
        const source = r[21] | (r[22] << 8) | ((r[23] & 127) << 16);
        const slots = kind === "copy" ? 2 : kind === "fill" ? 1 : wordSlots(this.code);
        let start = this.time;
        if (kind === "memory") {
            for (const pending of this.fifo) {
                for (let i = 0; i < pending.slots; i++) start = this.nextSlot(start);
            }
            start = this.hooks.available?.(start) ?? start;
            let end = start;
            for (let i = 0; i < slots * remaining; i++) end = this.nextSlot(end, this.code !== 1);
            this.hooks.reserve?.(start, end - start);
        }
        this.dma = { kind, code: this.code, address: this.address, source, remaining,
            increment: r[15], start, slots };
        if (kind !== "fill") this.log(kind, remaining);
    }

    private transfer(dma: DMA): void {
        if (--dma.slots) return;
        const { kind, address, code, source } = dma;
        if (kind === "memory") {
            const data = this.hooks.memory?.(source << 1) ?? 0xffff;
            this.store(code, address, data);
            dma.slots = wordSlots(code);
        } else if (kind === "fill") {
            this.vram[address ^ 1] = dma.seed!;
            dma.slots = 1;
        } else {
            this.vram[address ^ 1] = this.vram[(source & 0xffff) ^ 1];
            dma.slots = 2;
        }
        // The low 16 source bits wrap independently of the cartridge bank.
        dma.source = (source & 0x7f0000) | ((source + 1) & 0xffff);
        dma.address = (address + dma.increment) & 0xffff;
        this.address = dma.address;
        const r = this.registers;
        r[21] = dma.source;
        r[22] = dma.source >>> 8;
        r[19] = --dma.remaining;
        r[20] = dma.remaining >>> 8;
        if (!dma.remaining) {
            this.dma = undefined;
            this.log("complete", this.address);
        }
    }
}
