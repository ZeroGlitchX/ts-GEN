import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Genesis } from "../dist/genesis.js";
import { Vdp } from "../dist/vdp.js";
import { FRAME_TICKS, LINE_TICKS } from "../dist/videoTiming.js";
import { videoCartridge } from "../scripts/video-cartridge.mjs";
import { testCartridge } from "../scripts/fixture.mjs";

const hashes = {
    256: "aa51721327d6f29311280f2806cfca9ac7776978c87e0333b4035092f3338d04",
    320: "b22bf12daa28dfc85a63f72eda4b166273769e5b0422ef3f2d6345e066e87a29"
};
const hash = frame => createHash("sha256").update(frame.pixels).digest("hex");
function pixel(frame, x, y) {
    const at = (y * frame.width + x) * 4;
    return [...frame.pixels.subarray(at, at + 4)];
}

for (const width of [256, 320]) {
    test(`Signal Point boots at ${width}, swaps widths during VBlank and preserves completed images`, () => {
        const other = 576 - width;
        const rom = videoCartridge(width, other);
        const levels = [], dma = [];
        const machine = new Genesis(rom, {
            trace: e => { if (e.type === "instruction" && e.vector) levels.push(e.vector); },
            videoTrace: e => { if (e.event === "memory") dma.push(e.value); }
        });
        assert.deepEqual(machine.cartridge.warnings, []);
        machine.runFrame(); // upload with the display blank
        const first = machine.runFrame();
        assert.deepEqual([first.width, first.height, first.number, first.tick], [width, 224, 2, 1662120]);
        assert.equal(hash(first), hashes[width]);
        assert.deepEqual(pixel(first, 0, 0), [36, 36, 73, 255]); // sky behind an empty window pixel
        for (const [x, y] of [[27, 8], [55, 27], [131, 23], [82, 54], [192, 92]]) {
            assert.deepEqual(pixel(first, x, y), [255, 255, 255, 255]);
        }
        // A single linked two-cell sprite crosses the window boundary at line 40.
        assert.deepEqual(pixel(first, 149, 38), [0, 0, 36, 255]);
        assert.deepEqual(pixel(first, 155, 41), [0, 0, 36, 255]);
        assert.deepEqual(pixel(first, 193, 170), [109, 146, 219, 255]);
        const second = machine.runFrame();
        assert.equal(second.width, other);
        assert.equal(hash(second), hashes[other]);
        assert.equal(hash(first), hashes[width]);
        assert.deepEqual(levels, [30, 30]);
        assert.equal(machine.cpu.ssp, 0xfffffc);
        assert.deepEqual(dma, [17072, 1792, 1792, width === 320 ? 320 : 160, other === 320 ? 320 : 160]);
        const steady = new Genesis(videoCartridge(width));
        steady.runTicks(2 * FRAME_TICKS);
        assert.equal(hash(steady.vdp.frame), hashes[width]);
        const split = new Genesis(videoCartridge(width));
        for (let n = 0; n < 2 * FRAME_TICKS; n += 137) split.runTicks(Math.min(137, 2 * FRAME_TICKS - n));
        assert.equal(hash(split.vdp.frame), hashes[width]);
        assert.equal(steady.masterTicks, split.masterTicks);
        assert.equal(split.cpu.stopped, true);
    });
}

// Small, independently specified scenes isolate compositing from the port tests.
const red = [255, 0, 0, 255], green = [0, 255, 0, 255], blue = [0, 0, 255, 255];
const black = [0, 0, 0, 255], white = [255, 255, 255, 255];

function scene(width = 256, double = false) {
    const v = new Vdp();
    const r = v.registers;
    r[1] = 0x44;
    r[2] = 0x30;
    r[3] = 0x2c;
    r[4] = 7;
    r[5] = 0x7a;
    r[12] = (width === 320 ? 0x81 : 0) | (double ? 6 : 0);
    r[13] = 0x3c;
    r[16] = 1;
    v.cram.set([0, 14, 224, 3584, 3822]);
    const words = new DataView(v.vram.buffer);
    const bytes = double ? 64 : 32;
    for (let i = 1; i <= 4; i++) v.vram.fill(i * 17, i * bytes, (i + 1) * bytes);
    function sprite(i, x, y, attr, size = 0, link = 0) {
        [(double ? 256 : 128) + y, (size << 8) | link, attr, 128 + x].forEach((word, n) =>
            words.setUint16(0xf400 + i * 8 + n * 2, word));
    }
    function tile(base, x, y, value) {
        words.setUint16(base + 2 * (x + y * (base === 0xb000 && width === 256 ? 32 : 64)), value);
    }
    return { v, r, words, tile, sprite, render() { v.sync(224 * LINE_TICKS); return v.frame; } };
}

test("priority, transparent colors and sprite list order precede the backdrop", () => {
    const { v, r, tile, sprite, render } = scene();
    r[7] = 4;
    for (let i = 0; i < 6; i++) {
        tile(0xe000, i, 0, i === 1 || i === 2 ? 0x8002 : 2);
        tile(0xc000, i, 0, [1, 1, 0x8001, 1, 0x8001, 0x8000][i]);
    }
    sprite(0, 24, 0, 3, 0, 3);
    sprite(1, 32, 0, 0x8003); // skipped link
    sprite(3, 32, 0, 3, 0, 2);
    sprite(2, 32, 0, 0x8002, 0, 4);
    sprite(4, 40, 0, 0x8003);
    const frame = render();
    assert.deepEqual([0, 8, 16, 24, 32, 40, 48].map(x => pixel(frame, x, 0)),
        [red, green, red, blue, red, blue, white]);
    assert.equal(v.peek(4) & 0x20, 0x20);
    assert.equal(v.read(4) & 0x20, 0x20);
    assert.equal(v.read(4) & 0x20, 0);
});

test("normal, X, Y and XY flips preserve palette selection and transparent holes", () => {
    const { v, tile, render } = scene();
    v.vram[5 * 32] = 0x10;
    v.cram[17] = 0xe;
    v.cram[33] = 0xe0;
    v.cram[49] = 0xe00;
    [0x2005, 0x4805, 0x7005, 0x1805].forEach((attr, x) => tile(0xc000, x, 0, attr));
    const frame = render();
    assert.deepEqual([pixel(frame, 0, 0), pixel(frame, 15, 0), pixel(frame, 16, 7), pixel(frame, 31, 7)],
        [red, green, blue, red]);
    assert.deepEqual(pixel(frame, 8, 0), black);
});

test("per-line and per-column scroll wrap independently, window replaces A without scrolling", () => {
    const { r, v, words, tile, render } = scene();
    r[11] = 7;
    r[17] = 0x80 | 3; // window starts at x=48
    r[18] = 0x80 | 2; // or y=16
    words.setUint16(0xf000, 8);
    words.setUint16(0xf004, 0x3f8); // -8 in the ten-bit scroll field
    v.vsram[2] = 8;
    tile(0xc000, 63, 0, 1);
    tile(0xc000, 1, 0, 2);
    tile(0xc000, 1, 1, 3);
    tile(0xc000, 5, 0, 1);
    tile(0xc000, 0, 2, 1);
    tile(0xb000, 6, 0, 4);
    tile(0xb000, 0, 2, 3);
    const frame = render();
    assert.deepEqual(pixel(frame, 0, 0), red);
    assert.deepEqual(pixel(frame, 0, 1), green);
    assert.deepEqual(pixel(frame, 16, 0), blue);
    assert.deepEqual(pixel(frame, 48, 0), white);
    assert.deepEqual(pixel(frame, 0, 16), blue);
});

test("sprites use column-major cells, flip as a unit and honor the zero-X mask", () => {
    const { sprite, render } = scene();
    sprite(0, 0, 0, 1, 5, 1);
    sprite(1, 16, 0, 0x1801, 5, 2);
    sprite(2, -128, 0, 1, 5, 3);
    sprite(3, 32, 0, 2);
    const frame = render();
    assert.deepEqual([0, 8, 16, 24, 32].map(x => pixel(frame, x, 0)), [red, blue, white, green, black]);
    assert.deepEqual([0, 8, 16, 24].map(x => pixel(frame, x, 8)), [green, white, blue, red]);
});

for (const width of [256, 320]) {
    test(`${width} count and dot limits are independent, even for clipped objects`, () => {
        const narrow = scene(width);
        const count = width / 16;
        for (let i = 0; i <= count; i++) narrow.sprite(i, 8 * i, 0, 1, 0, i === count ? 0 : i + 1);
        const result = narrow.render();
        assert.deepEqual(pixel(result, (count - 1) * 8, 0), red);
        assert.deepEqual(pixel(result, count * 8, 0), black);
        assert.equal(narrow.v.read(4) & 64, 64);
        assert.equal(narrow.v.read(4) & 64, 0);

        const wide = scene(width);
        const columns = width / 32;
        for (let i = 0; i < columns; i++) wide.sprite(i, -50, 0, 1, 12, i + 1);
        wide.sprite(columns, 0, 0, 1);
        assert.deepEqual(pixel(wide.render(), 0, 0), black);
        assert.equal(wide.v.read(4) & 64, 0);
    });
}

test("the Z80 services the VDP pulse while the 68000 is stopped and vertical interrupts are masked", () => {
    const rom = testCartridge();
    rom.set([0x4e, 0x72, 0x27, 0], 0x200);
    const events = [];
    const machine = new Genesis(rom, { transferTrace: e => { if (e.access === "irq") events.push(e); } });
    const { sound } = machine.bus;
    [0x31, 0x00, 0x20, 0xed, 0x56, 0xfb, 0x76, 0x76].forEach((v, i) => sound.write(i, v));
    [0x3e, 0x69, 0x32, 0xff, 0x10, 0xed, 0x4d].forEach((v, i) => sound.write(0x38 + i, v));
    sound.reset(false, 0);
    machine.runTicks(225 * LINE_TICKS);
    assert.equal(machine.cpu.stopped, true);
    assert.equal(sound.read(0x10ff), 0x69);
    assert.equal(sound.cpu.state.irq, false);
    assert.equal(events.length, 1);
    assert.ok(events[0].start >= 224 * LINE_TICKS + 770 && events[0].start < 225 * LINE_TICKS);
});

for (const width of [256, 320]) {
    test(`interlace 2 at ${width} uses both rows of the current field and restores 224-line output`, () => {
        const { v, r, tile, words, render } = scene(width, true);
        r[11] = 3; // per-line horizontal scroll
        words.setUint16(0xf004, 8); // shift just the second pair of rows
        v.vram[5 * 64] = 0x10;
        v.vram[5 * 64 + 4] = 0x20;
        v.vram[5 * 64 + 8] = 0x30;
        v.vram[5 * 64 + 60] = 0x40;
        tile(0xc000, 0, 0, 0x405); // only ten pattern bits
        tile(0xc000, 2, 0, 0x1805);
        tile(0xc000, 0, 1, 5);
        const first = render();
        assert.deepEqual([first.width, first.height, first.pixels.length], [width, 448, width * 448 * 4]);
        assert.deepEqual([0, 1, 2, 15, 16].map(y => pixel(first, 0, y)), [red, green, black, white, red]);
        assert.deepEqual(pixel(first, 8, 2), blue);
        assert.deepEqual(pixel(first, 23, 0), white);
        assert.equal(v.peek(4) & 16, 0);
        const before = hash(first);
        v.vsram[0] = 1;
        v.sync(first.tick + FRAME_TICKS);
        assert.equal(v.peek(4) & 16, 16);
        assert.deepEqual(pixel(v.frame, 0, 0), green);
        assert.deepEqual(pixel(v.frame, 0, 1), blue);
        assert.equal(hash(first), before);
        r[12] &= ~6;
        v.sync(first.tick + FRAME_TICKS * 2);
        assert.equal(v.frame.height, 224);
        assert.equal(v.frame.pixels.length, width * 224 * 4);
        assert.equal(v.peek(4) & 16, 0);
    });
}

test("interlace 2 uses double-height window rows, ten-bit sprite Y and column-major sprite tiles", () => {
    const { r, tile, sprite, render } = scene(320, true);
    r[18] = 1;
    tile(0xb000, 0, 0, 1);
    tile(0xc000, 0, 1, 2);
    // Raw Y = 528, screen Y = 272. Two columns of two tiles, vertically flipped.
    sprite(0, 8, 272, 0x1001, 5);
    const frame = render();
    assert.deepEqual(pixel(frame, 0, 15), red);
    assert.deepEqual(pixel(frame, 0, 16), green);
    assert.deepEqual(pixel(frame, 8, 271), black);
    assert.deepEqual([8, 16].map(x => pixel(frame, x, 272)), [green, white]);
    assert.deepEqual([8, 16].map(x => pixel(frame, x, 303)), [red, blue]);
    assert.deepEqual(pixel(frame, 8, 304), black);
});

test("rendering the opposite field for display cannot set collision status", () => {
    const { v, sprite, render } = scene(256, true);
    v.vram[5 * 64 + 4] = 0x10; // only odd rows collide
    sprite(0, 0, 0, 5, 0, 1);
    sprite(1, 0, 0, 5);
    const frame = render();
    assert.deepEqual(pixel(frame, 0, 1), red);
    assert.equal(v.read(4) & 0x30, 0);
    v.sync(frame.tick + FRAME_TICKS);
    assert.equal(v.read(4) & 0x30, 0x30);
});
