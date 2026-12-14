import { testCartridge } from "./fixture.mjs";
import { sky, land, palettes } from "./coast.mjs";

// Convert indexed artwork into the Genesis pattern and name table formats.
const patterns = [];
const ids = new Map();
function tile(dots) {
    const key = String.fromCharCode(...dots);
    if (!ids.has(key)) {
        ids.set(key, ids.size);
        for (let i = 0; i < 64; i += 2) patterns.push((dots[i] << 4) | dots[i + 1]);
    }
    return ids.get(key);
}
tile(Array(64).fill(0));
const glint = tile([
    "000a0000", "00090000", "008a8000", "a9aaa900",
    "008a8000", "00090000", "000a0000", "00000000"
].join("").split("").map(x => parseInt(x, 16)));
const gull = [
    "0000000000000000", "0000000000000110", "0110000000011000", "0001100001100000",
    "0000011011000000", "0000001100000000", "0000000100000000", "0000000000000000"
];
const bird = tile(gull.flatMap(row => [...row.slice(0, 8)].map(Number)));
tile(gull.flatMap(row => [...row.slice(8)].map(Number)));

function map(plane, palette) {
    const words = [];
    for (let y = 0; y < 224; y += 8) {
        for (let x = 0; x < 512; x += 8) {
            if (x >= 320) { words.push(0); continue; }
            const dots = [];
            for (let row = 0; row < 8; row++) {
                const i = (y + row) * 320 + x;
                dots.push(...plane.subarray(i, i + 8));
            }
            words.push(tile(dots) | ((palette ?? Number(y >= 144)) << 13));
        }
    }
    return words;
}

const a = map(land, 2), b = map(sky);
if (patterns.length > 0xb000) throw new Error("Patterns overlap the window table");

function windowMap(width) {
    const stride = width === 320 ? 64 : 32;
    const words = [];
    for (let y = 0; y < 5; y++) words.push(...a.slice(y * 64, y * 64 + stride));
    for (const [x, y, flip] of [[3, 1, 0], [6, 3, 0x800], [16, 2, 0x1000], [29, 1, 0x1800]]) {
        words[y * stride + x] = 0x6000 | flip | glint;
    }
    return words;
}

// Emit original 68000 code. All video state is installed through $C00000/$C00004.
export function videoCartridge(width = 320, switchTo) {
    if (![256, 320].includes(width) || (switchTo !== undefined && ![256, 320].includes(switchTo))) {
        throw new RangeError("Expected H32 or H40");
    }
    const rom = testCartridge(0x20000);
    const view = new DataView(rom.buffer);
    let pc = 0x200, data = 0x2000;
    const emit = (...words) => { for (const w of words) { view.setUint16(pc, w); pc += 2; } };
    const register = (index, value) => emit(0x33fc, 0x8000 | (index << 8) | (value & 255), 0xc0, 4);
    const command = (address, code) => emit(0x23fc, (address & 0x3fff) | (code << 14),
        (address >>> 14) | ((code & 60) << 2), 0xc0, 4);
    const port = words => { for (const w of words) emit(0x33fc, w, 0xc0, 0); };
    function upload(address, bytes) {
        const count = bytes.length >>> 1;
        register(19, count);
        register(20, count >>> 8);
        register(21, data >>> 1);
        register(22, data >>> 9);
        register(23, data >>> 17);
        rom.set(bytes, data);
        data += bytes.length;
        command(address, 0x21);
    }
    const uploadMap = (address, words) => upload(address, words.flatMap(v => [v >>> 8, v & 255]));
    const mode = w => register(12, w === 320 ? 0x81 : 0);
    register(1, 0x14); // Mode 5 and DMA, display disabled during upload
    mode(width);
    register(2, 0x30); // A at C000
    register(3, 0x2c); // window at B000
    register(4, 7);    // B at E000
    register(5, 0x7a); // sprite table at F400
    register(13, 0x3c);
    register(15, 2);
    register(16, 1);   // 64 x 32 cells
    register(18, 5);   // window replaces the top 40 lines
    command(0, 3);
    port(palettes);
    upload(0, patterns);
    uploadMap(0xc000, a);
    uploadMap(0xe000, b);
    uploadMap(0xb000, windowMap(width));
    command(0xf400, 1);
    port([128 + 36, 0x0402, 0x6000 | bird, 128 + 148,
          128 + 31, 0x0400, 0x6800 | bird, 128 + 166,
          128 + 48, 0x0401, 0x6000 | bird, 128 + 135]);
    // Finish startup in blanking so a partially uploaded image is never displayed.
    emit(0x1039, 0xc0, 8, 0x0c00, 0xe2, 0x65f4); // read V counter until line 226 or later
    register(1, switchTo ? 0x74 : 0x54);
    if (switchTo) {
        emit(0x7201, 0x4e72, 0x2500, 0x4e72, 0x2500); // accept startup VINT, then wait one image
        view.setUint32(30 * 4, pc + 4);
        emit(0x4e72, 0x2700);
        emit(0x51c9, 0); // DBF D1,return
        const branch = pc - 2;
        register(1, 0x54);
        mode(switchTo);
        uploadMap(0xb000, windowMap(switchTo));
        view.setUint16(branch, pc - branch);
        emit(0x4e73); // RTE
    } else emit(0x4e72, 0x2700);
    if (pc >= 0x2000) throw new Error("Code overlaps the tile data");
    let checksum = 0;
    for (let i = 0x200; i < rom.length; i += 2) checksum += view.getUint16(i);
    view.setUint16(0x18e, checksum);
    return rom;
}
