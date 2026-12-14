import type { CartridgeInfo } from "./cartridge.js";
import { acclaimBoard } from "./eeprom.js";

/** The main CPU, DMA reader and Z80 bank window share one cartridge decoder. */
export interface CartridgeBoard {
    readsMemory(address: number): boolean;
    read(address: number): number;
    write(address: number, value: number, word: boolean): boolean;
}

const controlPort = (address: number, word: boolean) => address === (word ? 0xa130f0 : 0xa130f1);

// The top connector of an unpaired lock-on cartridge occupies the upper 2 MiB.
// With no second cartridge inserted it must not mirror the lower ROM.
class EmptyLockOn implements CartridgeBoard {
    readsMemory(address: number) { return address >= 0x200000 && address < 0x400000; }
    read() { return 0xff; }
    write(address: number, _value: number, word: boolean) {
        return controlPort(address, word) || this.readsMemory(address);
    }
}

class ParallelRam implements CartridgeBoard {
    private readonly bytes: Uint8Array;
    private control: number;

    constructor(private readonly base: number, private readonly limit: number,
        private readonly lane: 0 | 1 | undefined, romSize: number) {
        this.bytes = new Uint8Array((limit - base) >> (lane === undefined ? 0 : 1)).fill(0xff);
        this.control = base >= romSize ? 1 : 0;
    }

    readsMemory(address: number): boolean {
        return !!(this.control & 1) && address >= this.base && address < this.limit;
    }

    private index(address: number): number {
        if (this.lane === undefined) return address - this.base;
        if ((address & 1) !== this.lane) return -1;
        return (address - this.base) >>> 1;
    }

    read(address: number): number {
        return this.bytes[this.index(address)] ?? 0xff;
    }

    write(address: number, value: number, word: boolean): boolean {
        if (controlPort(address, word)) {
            this.control = value & 3; // D0 selects RAM, D1 inhibits writes.
            return true;
        }
        if (address < this.base || address >= this.limit) return false;
        if (this.control === 1) {
            const i = this.index(address);
            if (i >= 0) this.bytes[i] = word ? value >>> 8 : value;
            if (word) {
                const j = this.index(address + 1);
                if (j >= 0) this.bytes[j] = value;
            }
        }
        return true;
    }
}

export function cartridgeBoard({ header, sizeBytes }: CartridgeInfo): CartridgeBoard | undefined {
    if (!header) return undefined;
    const serial = acclaimBoard(header.product);
    if (serial) return serial;
    if (/\bMK-1563\b/.test(header.product) && sizeBytes === 0x200000) return new EmptyLockOn();

    const ram = header.extraMemory;
    if (!ram) return undefined;
    const { start, end } = ram;
    if (start < 0x200000 || end >= 0x400000 || start > end || end - start >= 0x10000) return undefined;

    // Ignore the battery flag. Only accept a parallel RAM type and matching address pins.
    let lane: 0 | 1 | undefined;
    switch (ram.type | 0x4000) {
        case 0xe020: break; // both lanes
        case 0xf020: lane = 0; break;
        case 0xf820: lane = 1; break;
        default: return undefined;
    }
    if ((start & 1) !== (lane ?? 0) || (end & 1) !== (lane ?? 1)) return undefined;
    return new ParallelRam(start & ~1, (end | 1) + 1, lane, sizeBytes);
}
