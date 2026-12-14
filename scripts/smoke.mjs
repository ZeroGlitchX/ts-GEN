import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Genesis } from "../dist/genesis.js";

const directory = process.argv[2] || "roms";
const limit = Number(process.argv[3] || 360);
if (!Number.isSafeInteger(limit) || limit < 1) throw new Error("Expected a positive frame count");

const files = readdirSync(directory, { withFileTypes: true }).filter(file =>
    file.isFile() && /\.(bin|md|smd)$/i.test(file.name));
if (!files.length) console.log("No local cartridges found.");
let completed = 0, picture = 0;
for (const file of files) {
    let frames = 0, visible = false;
    try {
        const machine = new Genesis(readFileSync(join(directory, file.name)));
        for (; frames < limit; frames++) {
            const phase = frames % 90;
            machine.bus.io.setPad(1, {
                start: frames > 65 && frames < 540 && phase >= 12 && phase < 22,
                right: frames > 450, b: frames > 450 && frames % 70 < 10
            });
            const frame = machine.runFrame();
            machine.audio.drain();
            if (!visible && (frames % 10 === 9 || frames === limit - 1)) {
                const pixels = new Uint32Array(frame.pixels.buffer);
                visible = pixels.some(value => value !== pixels[0]);
            }
        }
        completed++;
        if (visible) picture++;
        else console.log("Solid frames only", file.name);
    } catch (cause) {
        console.log("Stopped", file.name, "after", frames, "frames.", cause.message);
    }
}
console.log(`${completed}/${files.length} files ran ${limit} frames. ${picture} showed nonuniform pixels. Gameplay needs a separate check.`);
if (completed !== files.length) process.exitCode = 1;
