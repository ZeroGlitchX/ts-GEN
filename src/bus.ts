/** Routes 68000 memory accesses and synchronizes the cartridge, video, audio and controller devices. */
import type { State } from "./state.js";
import type { CartridgeBoard } from "./boards.js";
import { Arbiter, M68K_TICK, MAIN_TRANSFER, type Transfer } from "./arbiter.js";
import type { M68k } from "./m68k.js";
import { Vdp, videoPort, type VideoEvent } from "./vdp.js";
import { Mixer, psgPort } from "./mixer.js";
import { NTSC, type Timing } from "./region.js";
import { IO } from "./io.js";
import { SoundBus, type SoundEvent } from "./soundBus.js";

const ADDRESS_MASK = 0xffffff;
const RAM_BASE = 0xe00000;

export interface BusAccess {
    type: "bus";
    access: "vector" | "fetch" | "read" | "write";
    width: 8 | 16;
    address: number;
    value: number;
}

export function hex(value: number, digits: number): string {
    return "$" + value.toString(16).toUpperCase().padStart(digits, "0");
}

function aligned(address: number) {
    if (address & 1) throw new Error(`Address error at ${hex(address, 6)} (odd word access)`);
}

/** 24-bit external address bus. Debug peeks do not advance time. */
export class MainBus {
    private readonly ram = new Uint8Array(0x10000);

    readonly io: IO;
    readonly audio: Mixer;
    readonly sound: SoundBus;
    readonly vdp: Vdp;

    readonly arbiter: Arbiter;
    private active?: M68k;
    private waitTicks = 0;

    constructor(private readonly rom: Uint8Array, private readonly trace?: (event: BusAccess) => void,
        private readonly now: () => number = () => 0, soundTrace?: (event: SoundEvent) => void,
        transferTrace?: (transfer: Transfer) => void, videoTrace?: (event: VideoEvent) => void,
        irq?: (level: number) => void, sampleRate = 48000, private readonly board?: CartridgeBoard,
        timing: Timing = NTSC) {
        this.io = new IO(timing);
        this.audio = new Mixer(sampleRate, timing);
        this.arbiter = new Arbiter(transferTrace);
        this.vdp = new Vdp({
            trace: videoTrace, irq, zIRQ: on => this.sound.cpu.setIRQ(on),
            delayDMA: board?.delayDMA?.bind(board),
            memory: (address, tick) => {
                board?.sync?.(tick);
                return address < this.rom.length || address >= RAM_BASE || board?.readsMemory(address)
                    ? this.peek16(address) : 0xffff;
            },
            available: tick => this.arbiter.available(tick),
            reserve: (tick, ticks) => this.arbiter.scheduleDMA(tick, ticks)
        }, timing);
        this.sound = new SoundBus(rom, this.ram, soundTrace, this.arbiter, this.vdp, this.audio, board);
    }

    /** Host accesses outside an executing CPU never consume bus time. */
    runCPU(cpu: M68k, reset = false): number {
        this.active = cpu;
        try {
            if (!reset) return cpu.step();
            cpu.reset();
            return 0;
        } finally {
            this.active = undefined;
        }
    }

    resetDevices(): void {
        this.board?.reset?.();
        this.io.reset();
        this.sound.reset(true, this.now());
        this.sound.request(false, this.now());
    }

    acknowledge(level: number): void { this.vdp.acknowledge(level); }

    syncDevices(tick: number): void {
        this.sound.sync(tick);
        this.vdp.sync(tick);
        this.board?.sync?.(tick);
    }

    private sync(address: number, write = false): void {
        if (this.active) {
            const start = this.now() - MAIN_TRANSFER;
            this.syncDevices(start);
            const latency = (address >>> 16) === 0xa0 && this.sound.hasBus ? M68K_TICK : 0;
            this.waitTicks = this.arbiter.main(start, latency);
            this.active.clocks += this.waitTicks / M68K_TICK;
        }
        this.syncDevices(this.now());
        if ((address & 0xffe000) === 0xa04000 && !write) this.audio.sync(this.now());
        if (this.active && videoPort(address)) {
            let next;
            while ((next = this.vdp.retry(address, write))) {
                const ticks = Math.ceil((next - this.now()) / M68K_TICK) * M68K_TICK;
                this.vdp.stall(ticks);
                this.waitTicks += ticks;
                this.active.clocks += ticks / M68K_TICK;
                this.arbiter.extendMain(this.now());
                this.syncDevices(this.now());
            }
        }
    }

    private record(access: BusAccess["access"], width: 8 | 16, address: number, value: number): void {
        if (this.active && this.arbiter.trace) {
            const tick = this.now();
            this.arbiter.trace({ owner: "m68k", access, width, address, value,
                start: tick - MAIN_TRANSFER - this.waitTicks, tick, waitTicks: this.waitTicks });
        }
        this.trace?.({ type: "bus", access, width, address, value });
    }

    peek8(address: number): number {
        address &= ADDRESS_MASK;
        if (this.board?.readsMemory(address)) return this.board.read(address);
        if (address < this.rom.length) return this.rom[address];
        // Smaller power-of-two ROMs leave the upper cartridge address pins disconnected.
        if (address < 0x400000 && !(this.rom.length & (this.rom.length - 1))) {
            return this.rom[address & (this.rom.length - 1)];
        }
        if (address >= RAM_BASE) return this.ram[address & 0xffff];
        if ((address >>> 16) === 0xa0) return this.sound.mainRead(address & 0xffff);
        if (address >= 0xa10000 && address <= 0xa1001f) return this.io.read((address & 31) >>> 1, this.now());
        if ((address & 0xfffffe) === 0xa11100) {
            // BUSACK only drives D8. During CPU transfers use the prefetched
            // instruction word for floating bits. Direct host checks see the line alone.
            const floating = this.active?.prefetch[1] ?? 0;
            if (address & 1) return floating & 255;
            return ((floating >>> 8) & 0xfe) | (this.sound.hasBus ? 0 : 1);
        }
        if (videoPort(address)) return this.vdp.peek(address) >>> (address & 1 ? 0 : 8) & 255;
        throw new Error(`Unmapped read at ${hex(address, 6)}`);
    }

    peek16(address: number): number {
        aligned(address & ADDRESS_MASK);
        if (((address & ADDRESS_MASK) >>> 16) === 0xa0) return this.peek8(address) * 257;
        return (this.peek8(address) << 8) | this.peek8(address + 1);
    }

    read8(address: number): number {
        address &= ADDRESS_MASK;
        this.sync(address);
        const value = videoPort(address) ? this.vdp.read(address) >>> (address & 1 ? 0 : 8) & 255 : this.peek8(address);
        this.board?.acknowledgeRead?.(address);
        this.record("read", 8, address, value);
        return value;
    }

    read16(address: number, access: "vector" | "fetch" | "read" = "read"): number {
        address &= ADDRESS_MASK;
        this.sync(address);
        // A branch at the last ROM word can discard a speculative fetch past the chip.
        aligned(address);
        const value = videoPort(address) ? this.vdp.read(address) : access === "fetch" && address === this.rom.length ? 0xffff : this.peek16(address);
        this.board?.acknowledgeRead?.(address);
        this.record(access, 16, address, value);
        return value;
    }

    read32(address: number, access: "vector" | "fetch" | "read" = "read"): number {
        return this.read16(address, access) * 0x10000 + this.read16(address + 2, access);
    }

    private invalidWrite(address: number): void {
        if (address < this.rom.length) {
            // A linear ROM accepts the bus cycle without changing the cartridge.
            // Keep direct host edits diagnostic.
            if (this.active) return;
            throw new Error(`Write to read-only ROM at ${hex(address, 6)}`);
        }
        throw new Error(`Unmapped write at ${hex(address, 6)}`);
    }

    private deviceWrite(address: number, value: number, word: boolean): void {
        if (this.board?.write(address, value, word)) return;
        if (psgPort(address)) {
            if (word || (address & 1)) this.audio.writePSG(value & 255, this.now());
            return;
        }
        if (videoPort(address)) return this.vdp.write(address, word ? value : value * 257);
        const high = word ? value >>> 8 : value;
        if ((address >>> 16) === 0xa0) this.sound.mainWrite(address & 0xffff, high, this.now());
        else if (address >= 0xa10000 && address <= 0xa1001f) {
            if (word || (address & 1)) this.io.write((address & 31) >>> 1, value & 255, this.now());
        } else if (address === 0xa11100) this.sound.request(!!(high & 1), this.now());
        else if (address === 0xa11200) this.sound.reset(!(high & 1), this.now());
        else if (address !== 0xa11101 && address !== 0xa11201) this.invalidWrite(address);
    }

    write8(address: number, value: number): void {
        address &= ADDRESS_MASK;
        value &= 0xff;
        this.sync(address, true);
        if (address >= RAM_BASE) this.ram[address & 0xffff] = value;
        else this.deviceWrite(address, value, false);
        this.record("write", 8, address, value);
    }

    write16(address: number, value: number): void {
        address &= ADDRESS_MASK;
        aligned(address);
        this.sync(address, true);
        value &= 0xffff;
        if (address >= RAM_BASE) {
            const offset = address & 0xffff;
            this.ram[offset] = value >>> 8;
            this.ram[offset + 1] = value & 0xff;
        } else this.deviceWrite(address, value, true);
        this.record("write", 16, address, value);
    }

    syncState(s: State): void {
        s.block(this.ram);
        this.io.syncState(s);
        this.vdp.syncState(s);
        this.audio.syncState(s);
        this.sound.syncState(s);
        this.arbiter.syncState(s);
        this.board?.syncState?.(s);
    }
}
