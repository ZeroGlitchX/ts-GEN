// Signal Point. Original artwork for the generated cartridge, in four 3-bit RGB palettes.
// Index zero is transparent. Each plane is cut into 8 x 8 tiles by the cartridge builder.
export const palettes = [
    "000 001 112 123 224 325 425 535 635 745 754 765 776 777 214 524",
    "000 001 112 123 224 235 346 456 556 645 754 765 776 777 335 534",
    "000 001 102 113 214 325 435 634 754 765 776 777 456 334 645 533",
    "000 001 112 213 435 534 745 754 765 776 777 557 446 335 224 123"
].flatMap(row => row.split(" ").map(([r, g, b]) => (r << 1) | (g << 5) | (b << 9)));

const W = 320, H = 224;
const sky = new Uint8Array(W * H);
const land = new Uint8Array(W * H);
let seed = 320;
function random(n) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor(seed * n / 4294967296);
}

function bar(plane, x, y, w, h, color) {
    for (let row = y; row < y + h; row++) {
        if (row >= 0 && row < H && x < W && x + w > 0) {
            plane.fill(color, row * W + Math.max(x, 0), row * W + Math.min(x + w, W));
        }
    }
}
const light = (x, y, w, h, color) => bar(land, x, y, w, h, color);

function sunset() {
    const bands = [0, 16, 34, 50, 65, 79, 91, 103, 114, 127, 144];
    for (let i = 0; i < bands.length - 1; i++) {
        const y = bands[i];
        bar(sky, 0, y, W, bands[i + 1] - y, i + 2);
        if (!y) continue;
        for (let dy = -5; dy < 5; dy++) {
            for (let x = 0; x < W; x++) {
                const threshold = ((x & 1) ^ (dy & 1)) * 6 + (x & 2) + (dy & 2);
                if (threshold <= dy + 5) sky[(y + dy) * W + x] = i + 2;
                else sky[(y + dy) * W + x] = i + 1;
            }
        }
    }
    for (let i = 0; i < 110; i++) {
        const x = random(320), y = random(74);
        if (i % 11 === 0) {
            bar(sky, x - 1, y, 3, 1, 7);
            bar(sky, x, y - 1, 1, 3, 7);
        }
        bar(sky, x, y, 1, 1, i % 3 ? 6 : 11);
    }
    // Broken cloud banks with a narrow sunlit edge.
    for (const [x, y, width] of [[-10, 54, 65], [38, 61, 90], [126, 73, 35],
        [210, 48, 80], [270, 56, 62], [-15, 92, 116], [125, 108, 64], [243, 88, 99]]) {
        for (let j = 0; j < 24; j++) {
            const dx = random(width), dy = Math.floor(6 * Math.abs(2 * dx / width - 1)) + random(5);
            const length = random(25) + 6;
            bar(sky, x + dx, y + dy, length, 2, y < 70 ? 5 : 7);
            bar(sky, x + dx + 2, y + dy + 2, length, 1, y < 70 ? 7 : 10);
        }
        bar(sky, x + 6, y + 13, width, 1, y < 70 ? 6 : 9);
    }
    for (let dy = -32; dy <= 32; dy++) {
        const dx = Math.floor(Math.sqrt(32 * 32 - dy * dy));
        if (dy > 4 && (dy % 6 === 0 || (dy >= 16 && dy % 6 === 1))) continue;
        bar(sky, 192 - dx, 105 + dy, dx * 2 + 1, 1, dy < -10 ? 13 : dy < 10 ? 12 : 11);
    }
    // Two receding mountain ridges.
    for (let x = 0; x < W; x++) {
        const valley = Math.abs(x - 187) / 7;
        const ridge = Math.floor(136 - valley - 8 * Math.sin(x * 0.056) - 3 * Math.sin(x * 0.16)) + random(3);
        bar(sky, x, ridge, 1, 144 - ridge, 7);
        const near = Math.floor(143 - valley - 5 * Math.sin(x * 0.074) - 2 * Math.sin(x * 0.26)) + random(2);
        bar(sky, x, near, 1, 144 - near, 5);
        if (near < 136 && random(4) === 0) bar(sky, x, near - random(4), 1, 4, 5);
    }
}

function ocean() {
    for (let y = 144; y < H; y++) {
        const depth = y - 144;
        const base = depth < 6 ? 8 : depth < 19 ? 7 : depth < 36 ? 6 : depth < 52 ? 5 : 4;
        bar(sky, 0, y, W, 1, base);
        for (let i = 0; i < 14; i++) {
            bar(sky, random(W), y, 2 + random(14), 1, random(3) ? base - 1 : base + 1);
        }
        const spread = Math.floor(32 - depth / 4);
        for (let i = 0; i < 8; i++) {
            const dx = random(spread * 2) - spread;
            const bright = Math.abs(dx) < spread / 2 && depth < 46;
            bar(sky, 188 + dx, y, 2 + random(12), 1, bright ? 11 + random(2) : 9 + random(2));
        }
    }
}

function coast() {
    for (let x = 0; x < W; x++) {
        const slope = x < 105 ? 0 : x < 153 ? (x - 105) * 1.1 : 54;
        const ground = 140 + slope + 5 * Math.sin(x / 15) + 2 * Math.sin(x / 4) + random(4);
        const right = 243 - Math.max(0, x - 212) * 0.84 + 4 * Math.sin(x / 9);
        const y = Math.floor(Math.min(ground, right));
        light(x, y, 1, H - y, 2);
        light(x, y, 1, 2 + random(5), 5);
        light(x, y, 1, 1, 7);
        if (x < 56 || x > 268) {
            const tree = 3 + random(12);
            light(x, y - tree, 1, tree + 1, 2);
            for (let d = 1; d <= tree; d++) {
                const w = Math.floor(d / 5);
                light(x - w, y - tree + d, w * 2 + 1, 1, 2);
            }
        }
    }
    for (let i = 0; i < 220; i++) {
        const x = random(W), y = 142 + random(82);
        if (!land[y * W + x]) continue;
        const w = 3 + random(14);
        for (let j = 0; j < 6; j++) {
            light(x - j, y + j, w, 1, j === 0 ? 4 : 1);
        }
    }
    // A narrow fence along the cliff edge and a path to the keeper's door.
    for (let i = 0; i < 48; i++) {
        const y = 142 - Math.floor(i / 9);
        light(26 + i, y, 1, 1, 1);
        if (i % 7 === 0) light(26 + i, y - 2, 1, 7, 1);
    }
    for (let i = 0; i < 50; i++) {
        const x = Math.floor(79 - i * 1.45 + 7 * Math.sin(i / 6));
        light(x, 144 + i, 5 + Math.floor(i / 6), 1, 4);
        if (i % 3) light(x + random(4), 144 + i, 3 + random(4), 1, 5);
    }
    for (let x = 0; x < W; x++) {
        const y = Math.floor(217 - 9 * Math.sin(x / 32) - 4 * Math.sin(x / 11)) - random(6);
        light(x, y, 1, H - y, 1);
    }
}

function lighthouse() {
    // The light passes behind the gallery railing.
    for (let dx = 0; dx < 121; dx++) {
        const r = 2 + Math.floor(dx / 11);
        for (let j = -r; j <= r; j++) {
            const distance = dx + Math.floor(Math.abs(j) * 24 / r);
            const level = distance < 29 ? 10 : distance < 50 ? 8 : distance < 80 ? 6 : 5;
            const step = distance < 33 ? 1 : distance < 63 ? 2 : distance < 96 ? 4 : 8;
            if ((dx + j * 3) % step === 0 && distance < 123) light(82 + dx, 55 + j, 1, 1, level);
        }
    }
    for (let y = 66; y < 145; y++) {
        const half = 8 + Math.floor((y - 66) / 13);
        const stripe = (y >= 82 && y < 97) || (y >= 114 && y < 129);
        light(82 - half, y, half * 2 + 1, 1, 1);
        light(83 - half, y, half * 2 - 1, 1, stripe ? 4 : 13);
        light(87 - half, y, half * 2 - 5, 1, stripe ? 15 : 12);
        light(84, y, half - 2, 1, stripe ? 7 : 10);
        light(80 + half, y, 2, 1, stripe ? 8 : 11);
    }
    for (const y of [71, 87, 103, 119]) {
        light(78, y, 4, 7, 1);
        light(79, y + 1, 2, 4, 8);
    }
    light(77, 134, 8, 11, 1);
    light(79, 135, 5, 9, 7);
    light(69, 62, 27, 4, 1);
    light(72, 66, 21, 2, 3);
    light(70, 58, 25, 1, 1);
    for (let x = 70; x <= 94; x += 4) light(x, 58, 1, 5, 1);
    light(74, 49, 17, 13, 1);
    light(76, 50, 13, 10, 8);
    light(78, 51, 11, 8, 9);
    light(80, 52, 7, 6, 11);
    for (const x of [76, 88]) light(x, 50, 1, 10, 3);
    for (let i = 0; i < 8; i++) {
        light(80 - i, 41 + i, 5 + 2 * i, 1, 1);
        light(82, 41 + i, i + 2, 1, 7);
    }
    light(82, 31, 1, 10, 1);
    light(81, 34, 3, 3, 8);
    light(94, 134, 23, 16, 3);
    light(109, 135, 8, 15, 6);
    light(113, 123, 3, 10, 1);
    for (let i = 0; i < 8; i++) light(97 - i, 126 + i, 16 + 2 * i, 1, i === 7 ? 1 : 7);
    for (const x of [97, 103, 112]) light(x, 138, 3, 4, 9);
}

sunset();
ocean();
coast();
lighthouse();
export { sky, land };
