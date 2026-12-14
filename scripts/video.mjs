import { mkdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";
import { Genesis } from "../dist/genesis.js";
import { videoCartridge } from "./video-cartridge.mjs";

// Preserve the native RGBA bytes without a canvas, browser filters or external tools.
function png({ width, height, pixels }) {
    function chunk(name, data) {
        const block = Buffer.alloc(data.length + 12);
        block.writeUInt32BE(data.length);
        block.write(name, 4);
        block.set(data, 8);
        block.writeUInt32BE(crc32(block.subarray(4, -4)), block.length - 4);
        return block;
    }
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width);
    header.writeUInt32BE(height, 4);
    header.set([8, 6], 8);
    const pitch = 4 * width;
    const rows = Buffer.alloc((pitch + 1) * height);
    for (let y = 0; y < height; y++) {
        rows.set(pixels.subarray(y * pitch, (y + 1) * pitch), y * (pitch + 1) + 1);
    }
    return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header),
        chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

mkdirSync("dist/frames", { recursive: true });
// An original cartridge for the file picker and drag/drop checks.
writeFileSync("dist/signal-point.bin", videoCartridge(256, 320));
console.log("Browser test cartridge: dist/signal-point.bin");
for (const width of [256, 320]) {
    const machine = new Genesis(videoCartridge(width));
    let frame;
    for (let i = 0; i < 4 && !machine.vdp.enabled; i++) frame = machine.runFrame();
    if (!machine.vdp.enabled || !frame || frame.width !== width) throw new Error("Display did not start");
    const path = `dist/frames/signal-point-${width}.png`;
    writeFileSync(path, png(frame));
    console.log(path, "frame", frame.number, "tick", frame.tick);
    console.log("RGBA SHA-256", createHash("sha256").update(frame.pixels).digest("hex"));
}
