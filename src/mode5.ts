/** Renders Mode 5 scanlines from scrolling planes, the window, sprites and palette memory. */
import type { State } from "./state.js";
import type { Width } from "./videoTiming.js";

const sizes = [32, 64, 32, 128];
const component = (v: number) => ((v & 7) * 255 + 3) / 7 | 0;

/** One Mode 5 scanline. Index zero in every palette is transparent. */
export class Mode5 {
    private readonly objects = new Uint8Array(320);
    private tileShift = 3; // Y bits within an 8×8 or 8×16 pattern
    private readonly maskNext = [false, false];

    constructor(private readonly vram: Uint8Array, private readonly cram: Uint16Array,
        private readonly vsram: Uint16Array, private readonly reg: Uint8Array) {}

    private word(address: number): number {
        return (this.vram[address & 0xffff] << 8) | this.vram[(address + 1) & 0xffff];
    }

    // Composite indices use bit 6 for priority and bits 5..0 for palette and color.
    private pixel(attr: number, x: number, y: number): number {
        const row = y & ((1 << this.tileShift) - 1);
        const address = ((attr << (this.tileShift + 2)) & 0xffff) | (row << 2) | ((x & 7) >>> 1);
        const byte = this.vram[address];
        const color = x & 1 ? byte & 15 : byte >>> 4;
        return color ? color | ((attr >>> 9) & 0x70) : 0;
    }

    private tile(base: number, stride: number, x: number, y: number): number {
        const attr = this.word(base + 2 * ((y >>> this.tileShift) * stride + (x >>> 3)));
        return this.pixel(attr, attr & 0x800 ? ~x : x, attr & 0x1000 ? ~y : y);
    }

    private sprites(y: number, width: Width, field: number): number {
        const base = (this.reg[5] & (width === 320 ? 0x7e : 0x7f)) << 9;
        const entries = width / 4;
        const lineLimit = width / 16;
        let link = 0, count = 0, dots = 0, flags = 0;
        let mayMask = this.maskNext[field], masked = false;
        this.objects.fill(0);
        // Cap traversal independently of the links so a circular list always terminates.
        for (let i = 0; i < entries && link < entries; i++) {
            const entry = base + link * 8;
            const row = y + (16 << this.tileShift) - (this.word(entry) & ((64 << this.tileShift) - 1));
            const size = this.word(entry + 2);
            const rows = ((size >>> 8) & 3) + 1;
            const h = rows << this.tileShift;
            link = size & 127;
            if (row >= 0 && row < h) {
                if (++count > lineLimit) { flags |= 0x40; break; }
                const attr = this.word(entry + 4);
                const x = this.word(entry + 6) & 511;
                if (x) mayMask = true;
                else if (mayMask) masked = true;
                const w = (((size >>> 10) & 3) + 1) * 8;
                const sy = attr & 0x1000 ? h - row - 1 : row;
                const fetched = Math.min(w, width - dots);
                for (let dx = 0; !masked && dx < fetched; dx++) {
                    const column = x - 128 + dx;
                    if (column < 0 || column >= width) continue;
                    const sx = attr & 0x800 ? w - 1 - dx : dx;
                    // Object tiles are column-major, including flipped multi-cell objects.
                    const tile = (sx >>> 3) * rows + (sy >>> this.tileShift);
                    const value = this.pixel((attr & 0xe000) | ((attr + tile) & 2047), sx, sy);
                    if (!value) continue;
                    if (this.objects[column]) flags |= 0x20;
                    else this.objects[column] = value;
                }
                dots += fetched; // Clipped and transparent sprites also use the fetch budget.
            }
            if (!link) break;
        }
        this.maskNext[field] = dots >= width;
        return flags;
    }

    render(output: Uint8Array, width: Width, line: number, enabled: boolean, field?: number): number {
        // In double resolution, H-scroll and the window boundary still count field lines.
        this.tileShift = field === undefined ? 3 : 4;
        const y = field === undefined ? line : line * 2 + field;
        const r = this.reg;
        if (!enabled || line === 0) this.maskNext[field ?? 0] = false;
        const flags = enabled ? this.sprites(y, width, field ?? 0) : 0;
        const stride = sizes[r[16] & 3];
        const maskX = stride * 8 - 1;
        const maskY = (sizes[r[16] >>> 4 & 3] << this.tileShift) - 1;
        const planeA = (r[2] & 0x38) << 10, planeB = (r[4] & 7) << 13;
        const window = (r[3] & (width === 320 ? 0x3c : 0x3e)) << 10;
        const winY = (line < (r[18] & 31) * 8) !== !!(r[18] & 0x80);
        const winX = (r[17] & 31) * 16;
        const scrollLine = line & [0, 7, 0xf8, 0xff][r[11] & 3];
        const scroll = ((r[13] & 63) << 10) + scrollLine * 4;
        const ax = this.word(scroll), bx = this.word(scroll + 2);
        let at = y * width * 4;
        for (let x = 0; x < width; x++) {
            let index = r[7] & 63;
            if (enabled) {
                const col = r[11] & 4 ? (x >>> 4) * 2 : 0;
                const b = this.tile(planeB, stride, (x - bx) & maskX, (y + this.vsram[col + 1]) & maskY);
                const inWindow = winY || (x < winX) !== !!(r[17] & 0x80);
                const a = inWindow ? this.tile(window, width === 320 ? 64 : 32, x, y) :
                    this.tile(planeA, stride, (x - ax) & maskX, (y + this.vsram[col]) & maskY);
                const sprite = this.objects[x];
                // Equal priority resolves in the order sprite, A/window, B.
                const bg = a && ((a & 64) || !(b & 64)) ? a : b;
                const top = sprite && ((sprite & 64) || !(bg & 64)) ? sprite : bg;
                if (top) index = top & 63;
            }
            const color = this.cram[index];
            output[at++] = component(color >>> 1);
            output[at++] = component(color >>> 5);
            output[at++] = component(color >>> 9);
            output[at++] = 255;
        }
        return flags;
    }

    syncState(s: State): void {
        this.maskNext[0] = s.flag(this.maskNext[0]);
        this.maskNext[1] = s.flag(this.maskNext[1]);
    }
}
