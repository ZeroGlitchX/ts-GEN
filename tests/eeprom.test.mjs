import { test } from "node:test";
import assert from "node:assert/strict";
import { Genesis } from "../dist/genesis.js";
import { interleave, testCartridge } from "../scripts/fixture.mjs";

const port = 0x200000;

function cartridge(product, size) {
    const rom = testCartridge(size);
    rom.set(Buffer.from(product), 0x180);
    return rom;
}

// Drive the actual cartridge port. Like the game, sample SDA before raising SCL.
function host(bus, banked = false) {
    function lines(clock, data) {
        if (!banked) bus.write16(port, clock * 2 + data);
        else {
            if (!clock) bus.write8(port, 0);
            bus.write8(port + 1, data);
            if (clock) bus.write8(port, 1);
        }
    }
    function start() { lines(0, 1); lines(1, 1); lines(1, 0); lines(0, 0); }
    function stop() { lines(0, 0); lines(1, 0); lines(1, 1); }
    function pulse(data) {
        lines(0, data);
        const bit = bus.read16(port);
        assert.equal(bus.peek8(port + 1), bit);
        lines(1, data);
        assert.equal(bus.read16(port), bit);
        lines(0, data);
        return bit >>> (banked ? 0 : 1);
    }
    function send(value, ack = 0) {
        for (let i = 7; i >= 0; i--) pulse((value >>> i) & 1);
        assert.equal(pulse(1), ack);
    }
    function select(address) {
        start();
        send(0xa0 | ((address >>> 7) & 2));
        send(address & 255);
    }
    function write(address, ...bytes) {
        select(address);
        for (const value of bytes) send(value);
        stop();
    }
    function read(address, count) {
        select(address);
        start();
        send(0xa1 | ((address >>> 7) & 2));
        const result = [];
        for (let i = 0; i < count; i++) {
            let byte = 0;
            for (let bit = 0; bit < 8; bit++) byte = (byte << 1) | pulse(1);
            result.push(byte);
            pulse(i === count - 1 ? 1 : 0);
        }
        stop();
        return result;
    }
    return { start, stop, send, select, read, write };
}

test("Acclaim 16M accepts the 68000 immediate word store and drives D1 across the overlay", () => {
    const rom = cartridge("GM T-081326 01");
    rom.set([0x33, 0xfc, 0, 1, 0, 0x20, 0, 0], 0x200);
    const machine = new Genesis(interleave(rom));
    assert.equal(machine.step(), 20);
    assert.equal(machine.cpu.pc, 0x208);
    assert.equal(machine.bus.peek16(0x3ffffe), 2);
    machine.bus.write8(port + 1, 0);
    assert.equal(machine.bus.read16(port), 0);
    assert.throws(() => machine.bus.write16(0x400000, 1), /Unmapped write/);
});

test("X24C02 wraps four-byte page writes and sequential reads, preserving data only for this load", () => {
    const rom = cartridge("GM T-81033 -00");
    const machine = new Genesis(rom);
    const chip = host(machine.bus);
    chip.start();
    chip.send(0x90, 1); // Unrecognized control byte, so the cartridge leaves SDA high.
    chip.write(0xfe, 0x80, 0x01, 0x55, 0xaa);
    chip.write(0, 0x59);
    assert.deepEqual(chip.read(0xfc, 6), [0x55, 0xaa, 0x80, 0x01, 0x59, 0xff]);
    chip.select(0);
    chip.send(0x13); // A repeated START without STOP discards the pending page.
    assert.deepEqual(chip.read(0, 1), [0x59]);
    machine.loadROM(rom);
    assert.deepEqual(host(machine.bus).read(0, 1), [0xff]);
});

test("Acclaim 32M uses separate clock/data lanes, 16-byte pages and a switchable ROM bank", () => {
    const rom = cartridge("GM T-81406 -00", 0x300000);
    rom.set([0xab, 0xcd], port);
    const { bus } = new Genesis(rom);
    assert.equal(bus.read16(port), 0xabcd);
    bus.write16(0x2ffffe, 0);
    assert.equal(bus.read16(port), 1);
    const chip = host(bus, true);
    chip.write(0x10f, 0x12, 0x34);
    chip.write(0, 0x78);
    assert.deepEqual(chip.read(0x10f, 2), [0x12, 0xff]);
    assert.deepEqual(chip.read(0xff, 2), [0xff, 0x34]);
    assert.deepEqual(chip.read(0, 1), [0x78]);
    bus.write16(port, 1);
    assert.equal(bus.read16(port), 0xabcd);
    assert.throws(() => bus.write16(0x300000, 1), /Unmapped write/);
});

test("unknown product codes, similar prefixes and filenames do not claim the port", () => {
    const { bus } = new Genesis(cartridge("GM T-0813260"), { filename: "NBA Jam.md" });
    assert.throws(() => bus.write16(port, 1), /Unmapped write/);
    assert.equal(bus.read16(port), bus.read16(0));
});

test("the Z80 cartridge window sees the same serial pins as the 68000", () => {
    const { bus } = new Genesis(cartridge("GM T-081326 01"));
    const bank = port >>> 15;
    for (let i = 0; i < 9; i++) bus.sound.write(0x6000, (bank >>> i) & 1);
    bus.write16(port, 1);
    assert.equal(bus.sound.read(0x8001), 2);
    bus.sound.write(0x8001, 0);
    assert.equal(bus.read16(port), 0);
});

test("save states preserve the EEPROM page in flight and battery saves contain only committed bytes", () => {
    const rom = cartridge("GM T-081326 01");
    const machine = new Genesis(rom);
    const serial = host(machine.bus);
    serial.write(5, 0x41);
    serial.select(5);
    serial.send(0x42);
    const mid = machine.saveState();
    const previous = machine.saveBattery();
    serial.stop();
    assert.deepEqual(serial.read(5, 1), [0x42]);
    machine.loadState(mid);
    host(machine.bus).stop();
    assert.deepEqual(host(machine.bus).read(5, 1), [0x42]);
    const saved = machine.saveBattery();
    machine.loadROM(rom);
    machine.loadBattery(previous);
    assert.deepEqual(host(machine.bus).read(5, 1), [0x41]);
    machine.loadBattery(saved);
    assert.deepEqual(host(machine.bus).read(5, 1), [0x42]);
});
