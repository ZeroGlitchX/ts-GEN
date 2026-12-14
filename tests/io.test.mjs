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

test("unconnected serial port controls preserve configuration and leave status idle", () => {
    const { bus } = new Genesis(testCartridge());
    for (const tx of [0xa1000f, 0xa10015, 0xa1001b]) {
        bus.write8(tx, 0x52);
        bus.write8(tx + 4, 255);
        assert.equal(bus.read8(tx), 0x52);
        assert.equal(bus.read8(tx + 2), 0);
        assert.equal(bus.read8(tx + 4), 0xf8);
    }
    bus.resetDevices();
    assert.equal(bus.read8(0xa10013), 0);
    assert.equal(bus.read8(0xa10003), 0x7f);
});

test("six-button TH banks expose identification, Z/Y/X/Mode and release on emulated time", () => {
    const m = new Genesis(testCartridge());
    const port = m.bus.io;
    port.setSixButton(1, true);
    port.setPad(1, { up: true, b: true, a: true });
    port.write(4, 64);
    const phase = (th, t) => {
        port.write(1, th, t);
        return port.read(1, t) & 63;
    };
    // Programming a high latch while TH is still an input cannot clock the pad.
    port.write(4, 0);
    port.write(1, 64);
    port.write(4, 64);
    assert.deepEqual([0,64,0,64,0].map((th,i) => phase(th, 50 * i)), [0x22,0x2e,0x22,0x2e,0x20]);
    assert.equal(phase(64, 250), 0x2f);
    for (const [key, bit] of [["z", 1], ["y", 2], ["x", 4], ["mode", 8]]) {
        port.setPad(1, { [key]: true, c: true });
        assert.equal(phase(64, 260), 0x1f ^ bit);
    }
    assert.equal(phase(0, 300), 0x3f);
    assert.equal(phase(64, 350), 0x1f);
    port.setPad(1, {right: true, x: true});
    assert.equal(port.read(1, 90000), 0x77);
    for (let i = 0; i < 3; i++) {
        phase(0, 91000 + i * 40);
        phase(64, 91020 + i * 40);
    }
    assert.equal(port.read(1, 92000), 0x7b);
    assert.equal(port.read(1, 172000), 0x77);
});

test("the two pad protocols and pulse counts are independent across a real CPU time slice", () => {
    const m = new Genesis(testCartridge());
    const {bus} = m;
    bus.io.setPad(2, {z:true});
    bus.io.setSixButton(2, true);
    for (const reg of [3,5]) {
        bus.write8(io + reg, 64);
        bus.write8(io + reg + 6, 64);
        for (let i = 0; i < 3; i++) {
            bus.write8(io + reg, 0);
            bus.write8(io + reg, 64);
        }
    }
    assert.equal(bus.read8(io + 3), 0x7f);
    assert.equal(bus.read8(io + 5), 0x7e);
    m.runTicks(83000);
    assert.equal(bus.read8(io + 5), 0x7f);
});
