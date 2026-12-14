import { M68K_TICK, type Transfer } from "./arbiter.js";
import { MainBus, type BusAccess } from "./bus.js";
import { parseCartridge, type LoadOptions, type RomInput } from "./cartridge.js";
import { M68k, type Instruction } from "./m68k.js";
import type { VideoEvent, VideoFrame } from "./vdp.js";
import type { SoundEvent } from "./soundBus.js";

export type Trace = (event: BusAccess | Instruction) => void;

interface Hooks {
    trace?: Trace;
    videoTrace?: (event: VideoEvent) => void;
    soundTrace?: (event: SoundEvent) => void;
    transferTrace?: (transfer: Transfer) => void;
}

function boot(input: RomInput, options: LoadOptions, { trace, soundTrace, transferTrace, videoTrace }: Hooks) {
    const { rom, info } = parseCartridge(input, options);
    const bus: MainBus = new MainBus(rom, trace, () => cpu.clocks * M68K_TICK, soundTrace, transferTrace,
        videoTrace, level => cpu.setIRQ(level));
    const cpu = new M68k(bus, trace);
    bus.runCPU(cpu, true);
    return { info, cpu, bus };
}

/** One direct-boot machine. The host owns file I/O and any trace storage. */
export class Genesis {
    private machine: ReturnType<typeof boot>;
    private target = 0;
    private readonly hooks: Hooks;

    constructor(input: RomInput, options: LoadOptions & Hooks = {}) {
        const { trace, soundTrace, transferTrace, videoTrace } = options;
        this.hooks = { trace, soundTrace, transferTrace, videoTrace };
        this.machine = boot(input, options, this.hooks);
    }

    get cartridge() { return this.machine.info; }
    get cpu() { return this.machine.cpu; }
    get bus() { return this.machine.bus; }
    get vdp() { return this.bus.vdp; }
    get masterTicks() { return this.cpu.clocks * M68K_TICK; }

    loadROM(input: RomInput, options: LoadOptions = {}): void {
        // Install only after both header validation and reset-vector reads succeed.
        this.machine = boot(input, options, this.hooks);
        this.target = 0;
    }

    /** Reserve a main-bus DMA window. The video device owns the transfer data. */
    scheduleDMA(start: number, ticks: number): void {
        if (start < this.masterTicks) throw new RangeError("DMA window starts in the past");
        this.bus.arbiter.scheduleDMA(start, ticks);
    }

    step(): number {
        const elapsed = this.advance();
        this.target = this.masterTicks;
        return elapsed;
    }

    private advance(): number {
        const elapsed = this.bus.runCPU(this.cpu);
        this.bus.syncDevices(this.masterTicks);
        return elapsed;
    }

    /** Stop at the first instruction boundary after a complete active image. */
    runFrame(): VideoFrame {
        const previous = this.vdp.frame;
        do this.advance(); while (this.vdp.frame === previous);
        this.target = this.masterTicks;
        return this.vdp.frame!;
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
