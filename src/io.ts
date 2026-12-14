export type Pad = Partial<Record<"up" | "down" | "left" | "right" | "a" | "b" | "c" | "start", boolean>>;

/** Parallel ports. Data bit 7 is latched, bits 6..0 have individual directions. */
export class IO {
    private readonly pads: (Pad | null)[] = [{}, null, null];
    private readonly data = new Uint8Array(3);
    private readonly direction = new Uint8Array(3);

    reset(): void {
        this.data.fill(0);
        this.direction.fill(0);
    }

    setPad(port: 1 | 2, state: Pad | null): void {
        this.pads[port - 1] = state && { ...state };
    }

    read(reg: number): number {
        if (!reg) return 0xa0; // Overseas NTSC, no CD, revision 0
        if (reg >= 4) return this.direction[reg - 4];
        const index = reg - 1;
        const pad = this.pads[index];
        const output = this.direction[index] | 0x80;
        const latch = this.data[index];
        const high = !(output & 64) || !!(latch & 64);
        let low = 0;
        if (pad) {
            low = (pad.up ? 1 : 0) | (pad.down ? 2 : 0);
            low |= high ?
                (pad.left ? 4 : 0) | (pad.right ? 8 : 0) | (pad.b ? 16 : 0) | (pad.c ? 32 : 0) :
                12 | (pad.a ? 16 : 0) | (pad.start ? 32 : 0);
        }
        return (latch & output) | (~low & ~output & 0x7f);
    }

    write(reg: number, value: number): void {
        if (reg >= 4) this.direction[reg - 4] = value;
        else if (reg) this.data[reg - 1] = value;
    }
}
