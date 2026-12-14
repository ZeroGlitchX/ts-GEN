// Optional local check. No images are executed or included with the test suite.
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { Genesis } from "../dist/genesis.js";

const directory = process.argv[2] ?? "roms";
const counts = { raw: 0, smd: 0, rawWithSmdName: 0, warnings: 0, rejected: 0 };
const ids = new Set();
const warnings = new Map();
const files = await readdir(directory, { withFileTypes: true }).catch(error => {
    if (error.code !== "ENOENT" || process.argv[2]) throw error;
    return [];
});
for (const file of files) {
    if (!file.isFile() || !/\.(bin|md|smd)$/i.test(file.name)) continue;
    try {
        const input = await readFile(join(directory, file.name));
        const machine = new Genesis(input, { filename: file.name });
        const info = machine.cartridge;
        if (machine.cpu.pc !== info.initialPC || machine.cpu.a[7] !== info.initialSSP) {
            throw new Error("Reset vectors differ from parsed header");
        }
        counts[info.layout]++;
        if (info.layout === "raw" && /\.smd$/i.test(file.name)) counts.rawWithSmdName++;
        ids.add(info.sha256);
        if (info.warnings.length) counts.warnings++;
        for (const warning of info.warnings) warnings.set(warning, (warnings.get(warning) ?? 0) + 1);
    } catch (error) {
        counts.rejected++;
        console.error(file.name, error.message);
        process.exitCode = 1;
    }
}
if (!ids.size && !counts.rejected) console.log("No cartridges found. Place local .md, .bin or .smd files in roms/.");
else console.log("Cartridge inspection through reset", { ...counts, distinctImages: ids.size });
for (const [message, count] of warnings) console.log(message, count);
