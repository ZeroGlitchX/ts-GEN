import { MainBus, type BusAccess } from "./bus.js";
import { parseCartridge, type LoadOptions, type RomInput } from "./cartridge.js";
import { M68k, type Instruction } from "./m68k.js";

export type Trace = (event: BusAccess | Instruction) => void;

function boot(input: RomInput, options: LoadOptions, trace?: Trace) {
    const { rom, info } = parseCartridge(input, options);
    const bus = new MainBus(rom, trace);
    const cpu = new M68k(bus, trace);
    cpu.reset();
    return { info, cpu, bus };
}

/** One direct-boot machine. The host owns file I/O and any trace storage. */
export class Genesis {
    private machine: ReturnType<typeof boot>;
    private readonly trace?: Trace;

    constructor(input: RomInput, options: LoadOptions & { trace?: Trace } = {}) {
        this.trace = options.trace;
        this.machine = boot(input, options, this.trace);
    }

    get cartridge() { return this.machine.info; }
    get cpu() { return this.machine.cpu; }
    get bus() { return this.machine.bus; }
    get masterTicks() { return this.cpu.clocks * 7; }

    loadROM(input: RomInput, options: LoadOptions = {}): void {
        // Install only after both header validation and reset-vector reads succeed.
        this.machine = boot(input, options, this.trace);
    }

    step(): number {
        return this.cpu.step();
    }
}
