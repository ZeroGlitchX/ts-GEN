import { Z80, type Z80Bus } from "./z80.js";

export interface SoundEvent {
    tick: number;
    action: "request" | "release" | "grant" | "wait" | "reset" | "start" | "bank";
    value?: number;
}

/** Z80 bus arbitration at instruction boundaries, in master ticks. */
export class SoundBus implements Z80Bus {
    private readonly ram = new Uint8Array(8192);
    private processor = new Z80(this);
    private next = 0;
    private held = true;
    private requested = false;
    private granted = false;
    private bank = 0;

    constructor(private readonly rom: Uint8Array, private readonly work: Uint8Array,
        private readonly trace?: (event: SoundEvent) => void) {}

    get cpu() { return this.processor; }
    get hasBus() { return this.granted; }
    get inReset() { return this.held; }
    get bankNumber() { return this.bank; }

    sync(tick: number): void {
        if (this.held || this.granted) return;
        if (this.requested) {
            if (this.next <= tick) {
                this.granted = true;
                this.trace?.({ tick: this.next, action: "grant" });
            }
            return;
        }
        // The 68000 can assert a line at tick before a new Z80 instruction starts there.
        while (this.next < tick) this.next += this.processor.step() * 15;
    }

    request(on: boolean, tick: number): void {
        this.sync(tick);
        if (on === this.requested) return;
        this.requested = on;
        this.trace?.({ tick, action: on ? "request" : "release" });
        if (!on) {
            this.granted = false;
            this.next = Math.max(tick, this.next);
        } else if (!this.held) {
            if (this.next > tick) this.trace?.({ tick, action: "wait", value: this.next - tick });
            this.sync(tick);
        }
    }

    reset(held: boolean, tick: number): void {
        this.sync(tick);
        if (held === this.held) return;
        this.held = held;
        this.granted = false;
        this.next = tick;
        this.trace?.({ tick, action: held ? "reset" : "start" });
        if (held) this.processor = new Z80(this);
        else this.sync(tick);
    }

    // The main CPU can only reach the local half of the sound address space.
    mainRead(address: number): number {
        return this.granted && address < 0x8000 ? this.read(address) : 0xff;
    }

    mainWrite(address: number, value: number, tick: number): void {
        if (this.granted && address < 0x8000) this.write(address, value, tick);
    }

    read(address: number): number {
        if (address < 0x4000) return this.ram[address & 0x1fff];
        if (address >= 0x8000) {
            const mapped = (this.bank << 15) | (address & 0x7fff);
            if (mapped < this.rom.length) return this.rom[mapped];
        }
        // Unconnected ports, write-only work RAM and unimplemented sound/video chips.
        return 0xff;
    }

    write(address: number, value: number, tick = this.next): void {
        if (address < 0x4000) this.ram[address & 0x1fff] = value;
        else if ((address & 0xff00) === 0x6000) {
            this.bank = (this.bank >>> 1) | ((value & 1) << 8);
            this.trace?.({ tick, action: "bank", value: this.bank });
        } else if (address >= 0x8000) {
            const mapped = (this.bank << 15) | (address & 0x7fff);
            if (mapped >= 0xe00000) this.work[mapped & 0xffff] = value;
        }
    }

    input(): number { return 0xff; }
    output(): void {}

    /** Capture only the sound subsystem. The host must replay the same external events. */
    snapshot() {
        return {
            ram: this.ram.slice(), state: { ...this.processor.state }, tStates: this.processor.tStates,
            next: this.next, held: this.held, requested: this.requested, granted: this.granted, bank: this.bank
        };
    }

    restore(saved: ReturnType<SoundBus["snapshot"]>): void {
        this.ram.set(saved.ram);
        Object.assign(this.processor.state, saved.state);
        this.processor.tStates = saved.tStates;
        this.next = saved.next;
        this.held = saved.held;
        this.requested = saved.requested;
        this.granted = saved.granted;
        this.bank = saved.bank;
    }
}
