export type Button = "up" | "down" | "left" | "right" | "a" | "b" | "c" | "start" | "x" | "y" | "z" | "mode";
export type Pad = Partial<Record<Button, boolean>>;

// The pad returns to the initial bank after about 1.5 ms without a rising TH edge.
const TH_TIMEOUT = Math.ceil(53_693_175 * 0.0015);

/** Parallel ports. Data bit 7 is latched, bits 6..0 have individual directions. */
export class IO {
    private readonly pads: (Pad | null)[] = [{}, null, null];
    private readonly data = new Uint8Array(3);
    private readonly direction = new Uint8Array(3);

    // Three idle serial ports. Preserve TX and control latches with no peer attached.
    private readonly serial = new Uint8Array(9);

    private readonly extended = [false, false];
    private readonly pulses = [0, 0];
    private readonly expires = [0, 0];

    setSixButton(port: 1 | 2, enabled: boolean): void {
        const index = port - 1;
        if (this.extended[index] !== enabled) {
            this.extended[index] = enabled;
            this.pulses[index] = 0;
        }
    }

    reset(): void {
        this.pulses.fill(0);
        this.serial.fill(0);
        this.data.fill(0);
        this.direction.fill(0);
    }

    setPad(port: 1 | 2, state: Pad | null): void {
        if (!state) this.pulses[port - 1] = 0;
        this.pads[port - 1] = state && { ...state };
    }

    read(reg: number, tick = 0): number {
        if (!reg) return 0xa0; // Overseas NTSC, no CD, revision 0
        if (reg >= 7) return this.serial[reg - 7];
        if (reg >= 4) return this.direction[reg - 4];
        const index = reg - 1;
        const pad = this.pads[index];
        const output = this.direction[index] | 0x80;
        const latch = this.data[index];
        const high = !(output & 64) || !!(latch & 64);
        let low = 0;
        if (pad) {
            const phase = this.extended[index] && tick < this.expires[index] ? this.pulses[index] : 0;
            // All inputs are active low. The third low and fourth low identify the pad.
            if (phase === 3 && high) {
                low = (pad.z ? 1 : 0) | (pad.y ? 2 : 0) | (pad.x ? 4 : 0) | (pad.mode ? 8 : 0);
            } else if (!high && phase >= 2 && phase <= 3) {
                low = phase === 2 ? 15 : 0;
            } else {
                low = (pad.up ? 1 : 0) | (pad.down ? 2 : 0) | (high ?
                    (pad.left ? 4 : 0) | (pad.right ? 8 : 0) : 12);
            }
            low |= high ?
                (pad.b ? 16 : 0) | (pad.c ? 32 : 0) :
                (pad.a ? 16 : 0) | (pad.start ? 32 : 0);
        }
        return (latch & output) | (~low & ~output & 0x7f);
    }

    write(reg: number, value: number, tick = 0): void {
        if (reg >= 7) {
            const index = reg - 7;
            if (index % 3 === 0) this.serial[index] = value;
            if (index % 3 === 2) this.serial[index] = value & 0xf8;
        } else if (reg >= 4) this.direction[reg - 4] = value;
        else if (reg) {
            const index = reg - 1;
            if (this.extended[index] && this.pads[index] && (this.direction[index] & 64) &&
                !(this.data[index] & 64) && (value & 64)) {
                const count = tick >= this.expires[index] ? 0 : this.pulses[index];
                this.pulses[index] = Math.min(count + 1, 4);
                this.expires[index] = tick + TH_TIMEOUT;
            }
            this.data[index] = value;
        }
    }
}
