import assert from "node:assert/strict";
import { hex } from "../dist/bus.js";
import { Genesis } from "../dist/genesis.js";
import { handoffCartridge } from "./fixture.mjs";

function measure(hold, slice) {
    const transfers = [], lines = [];
    const machine = new Genesis(handoffCartridge(), {
        transferTrace: event => transfers.push(event),
        soundTrace: event => lines.push(event)
    });
    if (hold) machine.scheduleDMA(11760, 700);
    for (let tick = 0; tick < 20000; tick += slice) machine.runTicks(Math.min(slice, 20000 - tick));
    const bytes = [0x1ffc, 0x1ffe, 0x1fff].map(offset => machine.bus.peek8(0xff0000 + offset));
    assert.deepEqual(bytes, [0x5a, 0xa5, 1]);
    assert.ok(machine.cpu.stopped && machine.bus.sound.cpu.state.halted);
    return { transfers, lines, bytes };
}

function report(hold) {
    const run = measure(hold, 20000);
    assert.deepEqual(measure(hold, 1), run);
    const bank = run.transfers.find(e => e.owner === "z80" && e.mapped === 0x8123);
    const mainWait = run.transfers.reduce((total, e) => total + (e.owner === "m68k" ? e.waitTicks : 0), 0);
    const grant = run.lines.filter(e => e.action === "grant").at(-1);
    return {
        "Z80 cartridge read completes": bank.tick,
        "Z80 cartridge wait": bank.waitTicks,
        "Total 68000 wait": mainWait,
        "Final bus grant": grant.tick,
        "Final request to grant": grant.value,
        "Local, banked, ready": run.bytes.map(v => hex(v, 2)).join(" ")
    };
}

const baseline = report(false), dma = report(true);
console.log("Generated handoff cartridge · master ticks · DMA holds the main bus from 11760 to 12460");
console.table(Object.fromEntries(Object.keys(baseline).map(key => [key, {
    "No DMA": baseline[key], "With DMA": dma[key]
}])));
console.log("Both runs matched their single-tick replays on every transfer and bus request.");
