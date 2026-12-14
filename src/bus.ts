import { Arbiter, M68K_TICK, MAIN_TRANSFER, type Transfer } from "./arbiter.js";
import type { M68k } from "./m68k.js";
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

    readonly io = new IO();
    readonly sound: SoundBus;

    readonly arbiter: Arbiter;
    private active?: M68k;
    private waitTicks = 0;

    constructor(private readonly rom: Uint8Array, private readonly trace?: (event: BusAccess) => void,
        private readonly now: () => number = () => 0, soundTrace?: (event: SoundEvent) => void,
        transferTrace?: (transfer: Transfer) => void) {
        this.arbiter = new Arbiter(transferTrace);
        this.sound = new SoundBus(rom, this.ram, soundTrace, this.arbiter);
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
        this.io.reset();
        this.sound.reset(true, this.now());
        this.sound.request(false, this.now());
    }

    private sync(address: number): void {
        if (this.active) {
            const start = this.now() - MAIN_TRANSFER;
            this.sound.sync(start);
            const latency = (address >>> 16) === 0xa0 && this.sound.hasBus ? M68K_TICK : 0;
            this.waitTicks = this.arbiter.main(start, latency);
            this.active.clocks += this.waitTicks / M68K_TICK;
        }
        this.sound.sync(this.now());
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
        if (address < this.rom.length) return this.rom[address];
        if (address >= RAM_BASE) return this.ram[address & 0xffff];
        if ((address >>> 16) === 0xa0) return this.sound.mainRead(address & 0xffff);
        if (address >= 0xa10000 && address <= 0xa1000d) return this.io.read((address & 15) >>> 1);
        if (address === 0xa11100) return this.sound.hasBus ? 0 : 1;
        if (address === 0xa11101) return 0;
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
        const value = this.peek8(address);
        this.record("read", 8, address, value);
        return value;
    }

    read16(address: number, access: "vector" | "fetch" | "read" = "read"): number {
        address &= ADDRESS_MASK;
        this.sync(address);
        // A branch at the last ROM word can discard a speculative fetch past the chip.
        const value = access === "fetch" && address === this.rom.length ? 0xffff : this.peek16(address);
        this.record(access, 16, address, value);
        return value;
    }

    read32(address: number, access: "vector" | "fetch" | "read" = "read"): number {
        return this.read16(address, access) * 0x10000 + this.read16(address + 2, access);
    }

    private invalidWrite(address: number): never {
        if (address < this.rom.length) throw new Error(`Write to read-only ROM at ${hex(address, 6)}`);
        throw new Error(`Unmapped write at ${hex(address, 6)}`);
    }

    private deviceWrite(address: number, value: number, word: boolean): void {
        const high = word ? value >>> 8 : value;
        if ((address >>> 16) === 0xa0) this.sound.mainWrite(address & 0xffff, high, this.now());
        else if (address >= 0xa10000 && address <= 0xa1000d) {
            if (word || (address & 1)) this.io.write((address & 15) >>> 1, value & 255);
        } else if (address === 0xa11100) this.sound.request(!!(high & 1), this.now());
        else if (address === 0xa11200) this.sound.reset(!(high & 1), this.now());
        else if (address !== 0xa11101 && address !== 0xa11201) this.invalidWrite(address);
    }

    write8(address: number, value: number): void {
        address &= ADDRESS_MASK;
        value &= 0xff;
        this.sync(address);
        if (address >= RAM_BASE) this.ram[address & 0xffff] = value;
        else this.deviceWrite(address, value, false);
        this.record("write", 8, address, value);
    }

    write16(address: number, value: number): void {
        address &= ADDRESS_MASK;
        aligned(address);
        this.sync(address);
        value &= 0xffff;
        if (address >= RAM_BASE) {
            const offset = address & 0xffff;
            this.ram[offset] = value >>> 8;
            this.ram[offset + 1] = value & 0xff;
        } else this.deviceWrite(address, value, true);
        this.record("write", 16, address, value);
    }
}
