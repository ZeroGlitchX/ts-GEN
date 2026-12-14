import { MainBus, type BusAccess } from "./bus.js";
import { parseCartridge, type LoadOptions, type RomInput } from "./cartridge.js";
import { M68k, type Instruction } from "./m68k.js";
import type { SoundEvent } from "./soundBus.js";

export type Trace = (event: BusAccess | Instruction) => void;

function boot(input: RomInput, options: LoadOptions, trace?: Trace, soundTrace?: (event: SoundEvent) => void) {
    const { rom, info } = parseCartridge(input, options);
    const bus: MainBus = new MainBus(rom, trace, () => cpu.clocks * 7, soundTrace);
    const cpu = new M68k(bus, trace);
    cpu.reset();
    return { info, cpu, bus };
}

/** One direct-boot machine. The host owns file I/O and any trace storage. */
export class Genesis {
    private machine: ReturnType<typeof boot>;
    private target = 0;
    private readonly trace?: Trace;
    private readonly soundTrace?: (event: SoundEvent) => void;

    constructor(input: RomInput, options: LoadOptions & { trace?: Trace; soundTrace?: (event: SoundEvent) => void } = {}) {
        this.trace = options.trace;
        this.soundTrace = options.soundTrace;
        this.machine = boot(input, options, this.trace, this.soundTrace);
    }

    get cartridge() { return this.machine.info; }
    get cpu() { return this.machine.cpu; }
    get bus() { return this.machine.bus; }
    get masterTicks() { return this.cpu.clocks * 7; }

    loadROM(input: RomInput, options: LoadOptions = {}): void {
        // Install only after both header validation and reset-vector reads succeed.
        this.machine = boot(input, options, this.trace, this.soundTrace);
        this.target = 0;
    }

    step(): number {
        const elapsed = this.advance();
        this.target = this.masterTicks;
        return elapsed;
    }

    private advance(): number {
        const elapsed = this.cpu.step();
        this.bus.sound.sync(this.masterTicks);
        return elapsed;
    }

    /** Finish the current instruction and carry any overshoot into the next slice. */
    runTicks(ticks: number): void {
        if (!Number.isSafeInteger(ticks) || ticks < 0 || !Number.isSafeInteger(this.target + ticks)) {
            throw new RangeError("Expected a nonnegative integer tick budget");
        }
        this.target += ticks;
        while (this.masterTicks < this.target) this.advance();
    }
}
