/** Boots cartridges, advances the emulated machine and manages atomic save state replacement. */
import { State } from "./state.js";
import { cartridgeBoard } from "./boards.js";
import { M68K_TICK, type Transfer } from "./arbiter.js";
import { MainBus, type BusAccess } from "./bus.js";
import { parseCartridge, ROM_WINDOW, type LoadOptions, type RomInput } from "./cartridge.js";
import { M68k, type Instruction } from "./m68k.js";
import { selectTiming, type Region, type Timing } from "./region.js";
import type { VideoEvent, VideoFrame } from "./vdp.js";
import type { SoundEvent } from "./soundBus.js";

export type Trace = (event: BusAccess | Instruction) => void;

interface BootOptions extends LoadOptions {
    region?: Region;
}

interface Hooks {
    sampleRate?: number;
    trace?: Trace;
    videoTrace?: (event: VideoEvent) => void;
    soundTrace?: (event: SoundEvent) => void;
    transferTrace?: (transfer: Transfer) => void;
}

function boot(input: RomInput, options: BootOptions, hooks: Hooks) {
    const image = parseCartridge(input, options);
    const machine = assemble(image, selectTiming(image.info.header?.region, options.region), hooks);
    machine.bus.runCPU(machine.cpu, true);
    return machine;
}

function assemble(image: ReturnType<typeof parseCartridge>, timing: Timing,
    { trace, soundTrace, transferTrace, videoTrace, sampleRate }: Hooks) {
    const { rom, info } = image;
    const board = cartridgeBoard(info, rom);
    // Only the cartridge decoder can see physical pages beyond the CPU window.
    const romWindow = rom.subarray(0, ROM_WINDOW);
    const bus: MainBus = new MainBus(romWindow, trace, () => cpu.clocks * M68K_TICK, soundTrace, transferTrace,
        videoTrace, level => cpu.setIRQ(level), sampleRate, board, timing);
    const cpu = new M68k(bus, trace);
    return { image, info, cpu, bus, timing, board };
}

/** One direct-boot machine. The host owns file I/O and any trace storage. */
export class Genesis {
    private machine: ReturnType<typeof boot>;
    private target = 0;
    private fraction = 0;
    private readonly hooks: Hooks;

    constructor(input: RomInput, options: BootOptions & Hooks = {}) {
        const { trace, soundTrace, transferTrace, videoTrace, sampleRate } = options;
        this.hooks = { trace, soundTrace, transferTrace, videoTrace, sampleRate };
        this.machine = boot(input, options, this.hooks);
    }

    get cartridge() { return this.machine.info; }
    get timing() { return this.machine.timing; }
    get cpu() { return this.machine.cpu; }
    get bus() { return this.machine.bus; }
    get audio() { return this.bus.audio; }
    get vdp() { return this.bus.vdp; }
    get masterTicks() { return this.cpu.clocks * M68K_TICK; }

    loadROM(input: RomInput, options: BootOptions = {}): void {
        // Install only after both header validation and reset-vector reads succeed.
        this.machine = boot(input, options, this.hooks);
        this.target = this.fraction = 0;
    }

    get saveKey(): string {
        return this.cartridge.sha256 + "-" + this.cartridge.mapper;
    }

    /** Persistent cartridge data excludes port latches and pending EEPROM writes. */
    saveBattery(): Uint8Array | undefined {
        const bytes = this.machine.board?.battery;
        if (!bytes) return undefined;
        const state = new State("battery", this.saveKey);
        state.block(bytes);
        return state.finish();
    }

    loadBattery(data: Uint8Array): void {
        const bytes = this.machine.board?.battery;
        if (!bytes) throw new Error("No battery memory on this cartridge");
        if (!(data instanceof Uint8Array)) throw new Error("Invalid battery save");
        const state = new State("battery", this.saveKey, data);
        const candidate = new Uint8Array(bytes.length);
        state.block(candidate);
        state.finish();
        bytes.set(candidate);
    }

    private snapshot(source?: Uint8Array): State {
        const state = new State("state", this.saveKey, source);
        state.expect(this.timing.standard + "/" + this.audio.sampleRate, "Different video region or audio sample rate");
        return state;
    }

    saveState(): Uint8Array {
        if (this.cpu.fault) throw new Error("Cannot save a stopped machine");
        const state = this.snapshot();
        state.int(this.target);
        state.number(this.fraction);
        this.cpu.syncState(state);
        this.bus.syncState(state);
        return state.finish();
    }

    /** Validate on a separate machine. Preserve the active hooks and immutable cartridge image. */
    loadState(data: Uint8Array, { preserveBattery = false } = {}): void {
        if (!(data instanceof Uint8Array)) throw new Error("Invalid save state");
        const state = this.snapshot(data);
        const candidate = assemble(this.machine.image, this.timing, this.hooks);
        const target = state.int(0);
        const fraction = state.number(0);
        if (fraction < 0 || fraction >= 1) throw new Error("Invalid clock remainder");
        candidate.cpu.syncState(state);
        candidate.bus.syncState(state);
        state.finish();
        const tick = candidate.cpu.clocks * M68K_TICK;
        if (target > tick || tick !== candidate.bus.vdp.tick) throw new Error("Inconsistent save timing");
        const battery = this.machine.board?.battery;
        if (preserveBattery && battery) candidate.board!.battery!.set(battery);
        this.machine = candidate;
        this.target = target;
        this.fraction = fraction;
    }

    /** Reserve a main-bus DMA window. The video device owns the transfer data. */
    scheduleDMA(start: number, ticks: number): void {
        if (start < this.masterTicks) throw new RangeError("DMA window starts in the past");
        this.bus.arbiter.scheduleDMA(start, ticks);
    }

    step(): number {
        const elapsed = this.advance();
        this.audio.sync(this.masterTicks);
        this.target = this.masterTicks;
        this.fraction = 0;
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
        this.audio.sync(this.masterTicks);
        this.target = this.masterTicks;
        this.fraction = 0;
        return this.vdp.frame!;
    }

    /** Preserve fractional master ticks across browser refreshes and state restores. */
    runMilliseconds(elapsed: number): void {
        if (!Number.isFinite(elapsed) || elapsed < 0) throw new RangeError("Invalid elapsed time");
        const duration = this.fraction + elapsed * this.timing.masterHz / 1000;
        const ticks = Math.floor(duration);
        this.runTicks(ticks);
        this.fraction = duration - ticks;
    }

    /** Finish the current instruction and carry any overshoot into the next slice. */
    runTicks(ticks: number): void {
        if (!Number.isSafeInteger(ticks) || ticks < 0 || !Number.isSafeInteger(this.target + ticks)) {
            throw new RangeError("Expected a nonnegative integer tick budget");
        }
        this.target += ticks;
        while (this.masterTicks < this.target) this.advance();
        this.audio.sync(this.masterTicks);
    }
}
