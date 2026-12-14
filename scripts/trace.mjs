import { Genesis } from "../dist/genesis.js";
import { hex } from "../dist/bus.js";
import { testCartridge, interleave } from "./fixture.mjs";

const rom = testCartridge();
for (const input of [rom, interleave(rom)]) {
    const events = [];
    const machine = new Genesis(input, { trace: event => events.push(event) });
    machine.step();
    machine.step();

    console.log(`\n${machine.cartridge.layout}  SHA-256 ${machine.cartridge.sha256}`);
    for (const event of events) {
        if (event.type === "bus") {
            console.log(`  ${event.access.padEnd(6)} ${event.width}  ${hex(event.address, 6)}  ${hex(event.value, event.width / 4)}`);
        } else {
            console.log(`${hex(event.pc, 6)}  ${hex(event.opcode, 4)} -> ${hex(event.nextPC, 6)}  +${event.clocks} clocks (${event.elapsed} total)`);
        }
    }
    console.log(`RAM at $E00000 = ${hex(machine.bus.peek16(0xe00000), 4)}  |  ${machine.masterTicks} master ticks`);
}
