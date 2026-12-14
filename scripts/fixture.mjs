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

// Original two-processor diagnostic. The routine is uploaded entirely through bus writes.
export function handoffCartridge() {
    const rom = testCartridge(65536);
    const view = new DataView(rom.buffer);
    rom[0x8123] = 0xa5;
    const bankWrite = [0x32, 0x00, 0x60]; // LD ($6000),A
    const routine = [
        0x3e, 0x5a, 0x32, 0xfc, 0x1f, // local signature
        0x3e, 0x01, ...bankWrite, 0xaf, // first serial bit, XOR A
        ...Array(8).fill(bankWrite).flat(),
        0x3a, 0x23, 0x81, 0x32, 0xfe, 0x1f, // copy banked byte
        0x3e, 0x01, 0x32, 0xff, 0x1f, 0x76 // ready, HALT
    ];
    let at = 0x200;
    function emit(...words) {
        for (const word of words) { view.setUint16(at, word); at += 2; }
    }
    const request = value => emit(0x33fc, value, 0xa1, 0x1100);
    const reset = value => emit(0x33fc, value, 0xa1, 0x1200);
    const wait = () => emit(0x0839, 0, 0xa1, 0x1100, 0x66f6); // BTST #0,BUSREQ / BNE
    reset(0);
    request(0x100);
    reset(0x100);
    wait();
    routine.forEach((value, i) => emit(0x13fc, value, 0xa0, i));
    reset(0);
    emit(...Array(50).fill(0x4e71));
    reset(0x100);
    request(0);
    emit(...Array(150).fill(0x4e71));
    request(0x100);
    wait();
    for (const offset of [0x1ffc, 0x1ffe, 0x1fff]) {
        emit(0x13f9, 0xa0, offset, 0xff, offset); // MOVE.B sound RAM to work RAM
    }
    emit(0x4e72, 0x2700); // STOP
    let sum = 0;
    for (let i = 0x200; i < rom.length; i += 2) sum += view.getUint16(i);
    view.setUint16(0x18e, sum);
    return rom;
}
