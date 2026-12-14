import { hex, type MainBus } from "./bus.js";

export interface Instruction {
    type: "instruction";
    pc: number;
    opcode: number;
    nextPC: number;
    clocks: number;
    elapsed: number;
}

export class M68k {
    readonly d = new Uint32Array(8);
    readonly a = new Uint32Array(8);
    pc = 0;
    sr = 0;
    clocks = 0;
    fault: Error | null = null;

    constructor(private readonly bus: MainBus, private readonly trace?: (event: Instruction) => void) {}

    reset(): void {
        this.fault = null;
        this.clocks = 0;
        this.sr = 0x2700; // Supervisor, interrupt mask 7. Use zero for undefined CCR bits.
        this.a[7] = this.bus.read32(0, "vector");
        this.pc = this.bus.read32(4, "vector");
    }

    /** Step a single instruction. A rejected instruction never silently becomes a NOP. */
    step(): number {
        if (this.fault) throw this.fault;
        const pc = this.pc;
        let opcode: number | undefined;
        let clocks: number;
        try {
            opcode = this.bus.read16(pc, "fetch");
            clocks = this.execute(opcode);
        } catch (cause) {
            const detail = cause instanceof Error ? cause.message : String(cause);
            const instruction = opcode === undefined ? "fetch" : `opcode ${hex(opcode, 4)}`;
            this.fault = new Error(`68000 at ${hex(pc, 6)}, ${instruction}, clock ${this.clocks}: ${detail}`, { cause });
            throw this.fault;
        }
        this.clocks += clocks;
        this.trace?.({ type: "instruction", pc, opcode, nextPC: this.pc, clocks, elapsed: this.clocks });
        return clocks;
    }

    private execute(opcode: number): number {
        if (opcode === 0x33fc) { // MOVE.W #imm,(absolute).L
            const word = this.bus.read16(this.pc + 2, "fetch");
            const address = this.bus.read32(this.pc + 4, "fetch");
            this.bus.write16(address, word);
            // Preserve X and the system byte. Set N/Z, clear V/C.
            this.sr = (this.sr & ~0xf) | (word === 0 ? 4 : word & 0x8000 ? 8 : 0);
            this.pc = (this.pc + 8) >>> 0;
            return 20;
        }

        if ((opcode & 0xff00) === 0x6000 && (opcode & 0xff) !== 0) { // BRA.S
            const displacement = (opcode << 24) >> 24;
            const target = (this.pc + 2 + displacement) >>> 0;
            if (target & 1) throw new Error(`Address error at odd branch target ${hex(target, 6)}`);
            this.pc = target;
            return 10;
        }

        throw new Error("Unimplemented instruction");
    }
}
