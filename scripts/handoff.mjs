import { Genesis } from "../dist/genesis.js";
import { handoffCartridge } from "./fixture.mjs";
import { hex } from "../dist/bus.js";

const events = [];
const machine = new Genesis(handoffCartridge(), { soundTrace: event => events.push(event) });
machine.runTicks(20000);
console.table(events);
const result = [0xff1ffc, 0xff1ffe, 0xff1fff].map(a => machine.bus.peek8(a));
console.log("Local, banked, ready", result.map(v => hex(v, 2)).join(" "));
if (!machine.cpu.stopped || !machine.bus.sound.cpu.state.halted || result.join() !== "90,165,1") {
    throw new Error("Handoff failed");
}
