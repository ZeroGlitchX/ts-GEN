// Original test program from docs/TECHNICAL.md. The checksum is a known constant.
export function testCartridge(size = 0x4000) {
    const rom = new Uint8Array(size);
    const view = new DataView(rom.buffer);
    view.setUint32(0, 0x00fffffc);
    view.setUint32(4, 0x00000200);
    rom.set(Buffer.from("SEGA GENESIS    "), 0x100);
    view.setUint16(0x18e, 0xa82d);
    view.setUint32(0x1a4, size - 1);
    rom[0x1f0] = 0x55; // U
    rom.set([
        0x33, 0xfc, 0x12, 0x34, 0x00, 0xff, 0x00, 0x00, // MOVE.W #$1234,($00FF0000).L
        0x60, 0xfe                                      // BRA.S $208
    ], 0x200);
    return rom;
}

export function interleave(rom) {
    if (rom.length % 0x4000) throw new Error("Fixture needs whole 16 KiB blocks");
    const smd = new Uint8Array(512 + rom.length);
    smd.set([rom.length / 0x4000, 3]);
    smd.set([0xaa, 0xbb, 6], 8);
    let cursor = 512;
    for (let start = 0; start < rom.length; start += 0x4000) {
        for (const lane of [1, 0]) {
            for (let i = start + lane; i < start + 0x4000; i += 2) smd[cursor++] = rom[i];
        }
    }
    return smd;
}
