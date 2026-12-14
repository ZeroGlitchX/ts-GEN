// Run the external data only. Do not import or execute code from the checkout.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Z80 } from "../dist/z80.js";

const revision = "ebe1875d48f374bcfd4b505d8eb8ee751568b5f7";
const root = process.env.Z80_TESTS || ".cache/z80";
// Hash the actual inputs so an extracted archive can also be used offline.
const expectedHash = "6f083aed88b0d30bf5ce15b822f12303f96ebc76c1cf7e300daa8aa422e395f0";
const hash = createHash("sha256");

const groups = ["base", "cb", "ed", "dd", "fd", "dd cb", "fd cb"];
const results = Object.fromEntries(groups.map(g => [g, { run: 0, passed: 0, failed: 0, skipped: 0 }]));
const fields = [
    "a", "f", "b", "c", "d", "e", "h", "l", "ix", "iy", "pc", "sp", "i", "r", "wz", "im",
    "q", "p", "iff1", "iff2", "ei", "af_", "bc_", "de_", "hl_"
];
const aliases = { ei: "eiDelay", af_: "afAlt", bc_: "bcAlt", de_: "deAlt", hl_: "hlAlt" };
const keys = fields.map(field => aliases[field] ?? field);
const ram = new Uint8Array(65536);

function compare({ initial, final, cycles, ports = [] }) {
    ram.fill(0);
    for (const [address, value] of initial.ram) ram[address] = value;
    let eventCount = 0, portIndex = 0;
    let error;

    // Vectors sample the request one T-state into a memory cycle, two into
    // an I/O cycle. The byte for reads is presented on the following sample.
    function access(address, value, pins) {
        const io = pins[3] === "i";
        const sample = cpu.tStates + (io ? 2 : 1);
        const expected = cycles[sample];
        const byte = pins[0] === "r" ? cycles[sample + 1]?.[1] : expected?.[1];
        if (expected?.[0] !== address || expected[2] !== pins || byte !== value) {
            error ??= `bus at T${sample}: expected ${expected} data=${byte}, got ${address},${value},${pins}`;
        }
        if (io) {
            const port = ports[portIndex++];
            if (port?.[0] !== address || port[1] !== value || port[2] !== (pins[0] === "r" ? "r" : "w")) {
                error ??= "port transaction";
            }
        }
        eventCount++;
    }

    const cpu = new Z80({
        read(address) { access(address, ram[address], "r-m-"); return ram[address]; },
        write(address, value) { access(address, value, "-wm-"); ram[address] = value; },
        input(address) {
            const value = ports[portIndex]?.[1] ?? 0xff;
            access(address, value, "r--i");
            return value;
        },
        output(address, value) { access(address, value, "-w-i"); }
    });
    const s = cpu.state;
    for (let i = 0; i < fields.length; i++) {
        const value = initial[fields[i]];
        s[keys[i]] = typeof s[keys[i]] === "boolean" ? Boolean(value) : value;
    }
    const elapsed = cpu.step();
    if (error) return error;
    if (elapsed !== cycles.length) return `T-states: expected ${cycles.length}, got ${elapsed}`;
    for (const cycle of cycles) if (cycle[2] !== "----") eventCount--;
    if (eventCount !== 0 || portIndex !== ports.length) return "transaction count";
    for (let i = 0; i < fields.length; i++) {
        const value = Number(s[keys[i]]);
        const expected = final[fields[i]];
        if (value !== expected) return `${fields[i]}: expected ${expected}, got ${value}`;
    }
    for (const [address, value] of final.ram) {
        if (ram[address] !== value) return `memory at ${address}: expected ${value}, got ${ram[address]}`;
    }
}

console.log("SingleStepTests/z80", revision);
const folder = join(root, "v1");
const files = readdirSync(folder).filter(name => name.endsWith(".json")).sort();
if (files.length !== 1604) throw new Error("Incomplete vector directory");
for (const file of files) {
    const parts = file.slice(0, -5).split(" ");
    const group = parts.length === 1 ? "base" : parts.length === 2 ? parts[0] : parts.slice(0, 2).join(" ");
    const counts = results[group];
    const data = readFileSync(join(folder, file));
    hash.update(file).update(data);
    const cases = JSON.parse(data.toString("utf8"));
    if (cases.length !== 1000) throw new Error(`Unexpected vector count in ${file}`);
    let failures = 0;
    for (const sample of cases) {
        counts.run++;
        const error = compare(sample);
        if (error) {
            if (failures++ === 0) console.error(file, sample.name, error);
            counts.failed++;
        } else counts.passed++;
    }
    if (failures) console.error(file, failures, "failures");
}
if (hash.digest("hex") !== expectedHash) throw new Error(`Vector data differs from ${revision}`);
console.table(results);
const total = { passed: 0, failed: 0, skipped: 0 };
for (const row of Object.values(results)) for (const key of Object.keys(total)) total[key] += row[key];
console.log(total);
if (Object.values(results).some(row => row.failed || row.skipped)) process.exitCode = 1;
