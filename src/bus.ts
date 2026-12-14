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

/** Base cartridge and work RAM. Fail explicitly on devices we cannot yet model. */
export class MainBus {
    private readonly ram = new Uint8Array(0x10000);

    constructor(private readonly rom: Uint8Array, private readonly trace?: (event: BusAccess) => void) {}

    peek8(address: number): number {
        address &= ADDRESS_MASK;
        if (address < this.rom.length) return this.rom[address];
        if (address >= RAM_BASE) return this.ram[address & 0xffff];
        throw new Error(`Unmapped read at ${hex(address, 6)}`);
    }

    peek16(address: number): number {
        aligned(address & ADDRESS_MASK);
        return (this.peek8(address) << 8) | this.peek8(address + 1);
    }

    read8(address: number): number {
        address &= ADDRESS_MASK;
        const value = this.peek8(address);
        this.trace?.({ type: "bus", access: "read", width: 8, address, value });
        return value;
    }

    read16(address: number, access: "vector" | "fetch" | "read" = "read"): number {
        address &= ADDRESS_MASK;
        const value = this.peek16(address);
        this.trace?.({ type: "bus", access, width: 16, address, value });
        return value;
    }

    read32(address: number, access: "vector" | "fetch" | "read" = "read"): number {
        return this.read16(address, access) * 0x10000 + this.read16(address + 2, access);
    }

    private ramOffset(address: number): number {
        if (address < this.rom.length) throw new Error(`Write to read-only ROM at ${hex(address, 6)}`);
        if (address < RAM_BASE) throw new Error(`Unmapped write at ${hex(address, 6)}`);
        return address & 0xffff;
    }

    write8(address: number, value: number): void {
        address &= ADDRESS_MASK;
        value &= 0xff;
        this.ram[this.ramOffset(address)] = value;
        this.trace?.({ type: "bus", access: "write", width: 8, address, value });
    }

    write16(address: number, value: number): void {
        address &= ADDRESS_MASK;
        aligned(address);
        const offset = this.ramOffset(address);
        value &= 0xffff;
        this.ram[offset] = value >>> 8;
        this.ram[offset + 1] = value & 0xff;
        this.trace?.({ type: "bus", access: "write", width: 16, address, value });
    }
}
