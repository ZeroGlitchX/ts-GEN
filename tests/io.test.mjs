import { test } from "node:test";
import assert from "node:assert/strict";
import { Genesis } from "../dist/genesis.js";
import { testCartridge } from "../scripts/fixture.mjs";

const io = 0xa10000;

test("a 68000 program reads the version and toggles TH on both three-button ports", () => {
    const rom = testCartridge();
    const view = new DataView(rom.buffer);
    let pc = 0x200;
    function emit(...words) {
        for (const word of words) { view.setUint16(pc, word); pc += 2; }
    }
    const read = (address, n) => emit(0x1039 | (n << 9), 0xa1, address);
    const write = (address, value) => emit(0x13fc, value, 0xa1, address);
    read(1, 0);
    for (const address of [3, 5]) {
        write(address + 6, 64);
        write(address, 64);
        read(address, address - 2);
        write(address, 0);
        read(address, address - 1);
    }
    emit(0x4e72, 0x2700);
    const machine = new Genesis(rom);
    machine.bus.io.setPad(1, { right: true, a: true });
    machine.bus.io.setPad(2, { up: true, b: true, start: true });
    machine.runTicks(2000);
    assert.equal(machine.cpu.stopped, true);
    assert.deepEqual([...machine.cpu.d.slice(0, 5)], [0xa0, 0x77, 0x23, 0x6e, 0x12]);
});

test("all 256 button combinations read active-low on either port, disconnected lines float high", () => {
    const { bus } = new Genesis(testCartridge());
    const names = ["up", "down", "left", "right", "b", "c", "a", "start"];
    for (const port of [1, 2]) {
        const data = io + port * 2 + 1;
        bus.write8(data + 6, 0x40);
        for (let mask = 0; mask < 256; mask++) {
            bus.io.setPad(port, Object.fromEntries(names.map((name, i) => [name, !!(mask & (1 << i))])));
            bus.write8(data, 64);
            assert.equal(bus.read8(data), 0x7f ^ (mask & 63));
            bus.write8(data, 0);
            assert.equal(bus.read8(data), 0x33 ^ (mask & 3) ^ ((mask >>> 2) & 0x30));
        }
        bus.io.setPad(port, null);
        assert.equal(bus.read8(data), 0x3f);
        bus.write8(data, 64);
        assert.equal(bus.read8(data), 0x7f);
    }
});

test("direction bits mix output latches and input pins independently", () => {
    const { bus } = new Genesis(testCartridge());
    bus.write8(io + 3, 0);
    assert.equal(bus.read8(io + 3), 0x7f);
    bus.write16(io + 8, 0x41);
    bus.write16(io + 10, 0x40);
    assert.equal(bus.read8(io + 9), 0x41);
    assert.equal(bus.read8(io + 3), 0x32);
    assert.equal(bus.read8(io + 5), 0x3f);
    bus.write8(io + 3, 0x81);
    assert.equal(bus.read8(io + 3), 0xb3);
    bus.resetDevices();
    assert.equal(bus.read8(io + 9), 0);
    assert.equal(bus.read8(io + 3), 0x7f);
});
