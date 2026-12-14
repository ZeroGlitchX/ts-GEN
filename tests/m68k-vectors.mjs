import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { M68k } from "../dist/m68k.js";
import { cases } from "./m68k-data.mjs";

const revision = "64b253116a3de04aaac4346c43680960dc9b67e5";
const digest = "aa006dfad212c3b28fe78accc8b9ac6411df827e3196aab02da3765cb2e171c1";
const root = join(process.env.M68K_TESTS ?? ".cache/m68000", "v1");
const hash = createHash("sha256");
const mem = new Uint16Array(1 << 23);
const idx = address => (address & 0xffffff) >>> 1;
// Only committed memory transactions. Address-error attempts do not assert AS.
const accesses = [];
function record(kind, address, value, byte) {
    const upper = !byte || !(address & 1);
    const lower = !byte || !!(address & 1);
    accesses.push({ kind, address: address & 0xfffffe, value: lower ? value : value << 8, upper, lower });
    return value;
}
const bus = {
    read8(a) { return record(2, a, mem[idx(a)] >>> (a & 1 ? 0 : 8) & 255, true); },
    read16(a) { return record(2, a, mem[idx(a)], false); },
    write8(a,v) {
        record(1, a, v, true);
        const offset = idx(a);
        mem[offset] = a & 1 ? (mem[offset] & 0xff00) | v : (mem[offset] & 255) | (v << 8);
    },
    write16(a,v) { mem[idx(a)] = record(1, a, v, false); }
};
const names = "d0 d1 d2 d3 d4 d5 d6 d7 a0 a1 a2 a3 a4 a5 a6 usp ssp sr pc ir next".split(" ");
const hex = v => v.toString(16);
function compare({ initial, final, clocks, cycles }) {
    const cpu = new M68k(bus);
    const s = initial.regs;
    cpu.sr = s[17];
    cpu.d.set(s.slice(0,8));
    cpu.a.set(s.slice(8,15));
    cpu.usp = s[15];
    cpu.ssp = s[16];
    cpu.pc = (s[18] - 4) >>> 0;
    cpu.prefetch.set(s.slice(19));
    accesses.length = 0;
    for (const [a,v] of initial.ram) mem[idx(a)] = v;
    const elapsed = cpu.step();
    const actual = [...cpu.d, ...cpu.a.subarray(0,7), cpu.usp, cpu.ssp, cpu.sr,
        (cpu.pc + (cpu.stopped ? 0 : 4)) >>> 0, ...cpu.prefetch];
    const differences = [];
    for (let i = 0; i < names.length; i++) {
        if (actual[i] !== final.regs[i]) differences.push(`${names[i]}=${hex(actual[i])}/${hex(final.regs[i])}`);
    }
    for (const [a,v] of final.ram) {
        if (mem[idx(a)] !== v) differences.push(`mem@${hex(a)}=${hex(mem[idx(a)])}/${hex(v)}`);
    }
    if (clocks !== elapsed) differences.push(`clocks=${elapsed}/${clocks}`);
    let i = 0;
    for (const expected of cycles) {
        if (expected.kind >= 4) continue;
        const event = accesses[i++];
        if (!event || event.kind !== expected.kind || event.address !== expected.address ||
            event.value !== expected.value || event.upper !== !!expected.upper || event.lower !== !!expected.lower) {
            differences.push(`access #${i} ${event && hex(event.address)} / ${hex(expected.address)}`);
            break;
        }
    }
    if (i !== accesses.length) differences.push(`accesses=${accesses.length}/${i}`);
    for (const [a] of initial.ram) mem[idx(a)] = 0;
    for (const access of accesses) if (access.kind === 1) mem[idx(access.address)] = 0;
    return differences.join(", ");
}
const results = {};
const total = { passed: 0, failed: 0, skipped: 0 };
for (const file of readdirSync(root).filter(f => f.endsWith(".json.bin")).sort()) {
    const data = readFileSync(join(root,file));
    hash.update(file).update(data);
    const name = file.replace(".json.bin", "");
    const counts = results[name] = { passed: 0, failed: 0, skipped: 0 };
    for (const sample of cases(data)) {
        const error = compare(sample);
        if (error) {
            if (counts.failed < Number(process.env.EXAMPLES ?? 1)) console.error(name, sample.name, error);
            counts.failed++;
        } else counts.passed++;
    }
    for (const key of Object.keys(total)) total[key] += counts[key];
}
if (hash.digest("hex") !== digest) throw new Error(`68000 vector inputs differ from ${revision}`);
console.log("SingleStepTests/m68000", revision);
console.table(results);
console.log(total);
if (total.failed) process.exitCode = 1;
