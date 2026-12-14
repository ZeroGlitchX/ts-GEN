// SingleStepTests/m68000 v1, pinned in the vector runner. Read binary records as data only.
export function* cases(data) {
    let at = 0;
    const long = () => { at += 4; return data.readUInt32LE(at - 4); };
    const word = () => { at += 2; return data.readUInt16LE(at - 2); };
    function magic(expected) {
        if (long() !== expected) throw new Error("Invalid 68000 vector record");
    }
    function state() {
        long();
        magic(0x01234567);
        const regs = Array.from({ length: 21 }, long);
        const ram = [];
        for (let i = long(); i > 0; i--) ram.push([long(), word()]);
        return { regs, ram };
    }
    magic(0x1a3f5d71);
    const count = long();
    for (let n = 0; n < count; n++) {
        long();
        magic(0xabc12367);
        long();
        magic(0x89abcdef);
        const length = long();
        const name = data.toString("utf8", at, at + length);
        at += length;
        const initial = state(), final = state();
        long();
        magic(0x456789ab);
        const clocks = long(), cycles = [];
        for (let i = long(); i > 0; i--) {
            const kind = data[at++];
            const duration = long();
            if (kind !== 0) {
                const fc = long(), address = long(), value = long(), upper = long(), lower = long();
                cycles.push({ kind, duration, fc, address, value, upper, lower });
            }
        }
        yield { name, initial, final, clocks, cycles };
    }
    if (at !== data.length) throw new Error("Unexpected trailing vector data");
}
