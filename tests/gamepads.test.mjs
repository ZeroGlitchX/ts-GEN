import { test } from "node:test";
import assert from "node:assert/strict";
import { ButtonTest, bindings, bind, mappedInputs, padLayout, padName, profileId, readInputs } from "../dist/gamepads.js";
import { parseCartridge } from "../dist/cartridge.js";
import { interleave, testCartridge } from "../scripts/fixture.mjs";

test("Forgotten Worlds selects a temporary three-button pad by product in raw and SMD images", () => {
    const rom = testCartridge();
    rom.set(Buffer.from("GM 00004016-00"), 0x180);
    for (const bytes of [rom, interleave(rom)]) {
        const { info } = parseCartridge(bytes, { filename: "renamed.bin" });
        assert.deepEqual(padLayout(info.header.product, "6"), { buttons: "3", temporary: true });
    }
    assert.deepEqual(padLayout("GM 000040160-0", "6"), { buttons: "6", temporary: false });
    assert.deepEqual(padLayout("GM T-50366 -00", "3"), { buttons: "3", temporary: false });
    assert.deepEqual(padLayout(undefined, "6"), { buttons: "6", temporary: false });
});

function device(id, buttons, axes, mapping = "") {
    return { id, mapping, index: 0, axes: Array(axes).fill(0),
        buttons: Array.from({ length: buttons }, () => ({ pressed: false })) };
}

test("standard pads keep both D-pad and stick, and three-button mode masks the extension", () => {
    const pad = device("Xbox Wireless Controller", 17, 4, "standard");
    pad.axes[0] = 0.8;
    pad.axes[1] = 0.15;
    for (const id of [0, 1, 2, 3, 4, 5, 8, 9, 12, 15]) pad.buttons[id].pressed = true;
    const map = bindings(pad);
    const three = ["up", "right", "a", "b", "c", "start"];
    assert.deepEqual(mappedInputs(map, readInputs(pad), false), three);
    assert.deepEqual(mappedInputs(map, readInputs(pad), true), [...three, "x", "y", "z", "mode"]);
});

test("raw USB pad can reassign a shoulder, swap buttons and restore its own profile after reconnection", () => {
    const pad = device("SWITCH CO.,LTD. USB Gamepad (Vendor: 0079 Product: 0011)", 10, 2);
    assert.equal(padName(pad), "USB Gamepad");
    const map = bindings(pad);
    bind(map, "x", "B6");
    bind(map, "start", "B7");
    bind(map, "c", "B1");
    assert.deepEqual(map.a, ["B4"]);
    assert.deepEqual(map.c, ["B1"]);
    const input = { ...pad, index: 2, axes: [-1, 1] };
    for (const id of [1, 6, 7]) input.buttons[id].pressed = true;
    assert.equal(profileId(input), profileId(pad));
    const restored = bindings(input, JSON.stringify(map));
    assert.deepEqual(mappedInputs(restored, readInputs(input), true), ["down", "left", "c", "start", "x"]);
    assert.notDeepEqual(bindings(input), restored);
    assert.notEqual(profileId(input), profileId({ ...input, mapping: "standard" }));
});

test("N30 raw hat, per-direction remap and damaged settings fallback", () => {
    const pad = device("8Bitdo 8Bitdo N30 Wireless Controller", 12, 8);
    assert.equal(padName(pad), "8BitDo N30");
    pad.axes[7] = -1;
    pad.axes[6] = 1;
    pad.axes[2] = -1; // a trigger at rest
    pad.buttons[0].pressed = true;
    const map = bindings(pad, "{");
    assert.deepEqual(map, bindings(pad, '{"up":12}'));
    assert.deepEqual(mappedInputs(map, readInputs(pad), false), ["up", "right", "b"]);
    bind(map, "up", "B7");
    pad.axes[6] = 0;
    assert.deepEqual(mappedInputs(map, readInputs(pad), false), ["b"]);
    pad.buttons[7].pressed = true;
    assert.deepEqual(mappedInputs(map, readInputs(pad), false), ["up", "b"]);
});

// Live USB sweep in physical order. L/R have no Genesis protocol bits.
const raw = device("SWITCH CO.,LTD. USB Gamepad (Vendor: 0079 Product: 0011)", 10, 2);
const sweep = ["A1-", "A1+", "A0-", "A0+", "B1", "B2", "B4", "B0", "B3", "B5", "B9", "B8", "B6", "B7"];

test("Genesis presets match the browser USB layout and preserve saved profiles", () => {
    const pad = device(raw.id, 16, 2, "standard");
    const map = bindings(pad);
    const keys = ["up", "down", "left", "right", "a", "b", "c", "start", "x", "y", "z", "mode"];
    const codes = [12, 13, 14, 15, 1, 0, 4, 9, 3, 2, 5, 8];
    for (const [i, key] of keys.entries()) {
        const input = ["B" + codes[i]];
        assert.deepEqual(map[key], input);
        assert.deepEqual(mappedInputs(map, input, true), [key]);
        assert.deepEqual(mappedInputs(map, input, false), i < 8 ? [key] : []);
    }
    assert.deepEqual(bindings(raw).up, ["A1-"]);
    assert.deepEqual(bindings(raw).b, ["B0"]);
    bind(map, "b", "B6");
    assert.deepEqual(bindings(pad, JSON.stringify(map)), map);
});

test("button test waits for release, rejects collisions and keeps edits separate from the saved profile", () => {
    const test = new ButtonTest(["B3"]);
    test.sample(["B3"]);
    assert.equal(test.current, "up");
    test.sample([]);
    test.sample(["A1-", "A0-"]);
    assert.equal(test.conflict, "multiple");
    test.sample(["A1-"]);
    assert.equal(test.current, "up");
    test.sample([]);
    test.sample(["A1-"]);
    test.sample([]);
    test.sample(["A1-"]);
    assert.equal(test.conflict, "up");
    assert.equal(test.current, "down");
    test.back();
    const original = bindings(device("Other", 10, 2));
    for (const code of sweep) {
        test.sample([]);
        test.sample([code]);
        test.sample([code]);
    }
    assert.equal(test.mapping(original), undefined);
    test.sample([]);
    const draft = test.mapping(original);
    assert.equal(draft.six, true);
    const keys = ["up", "down", "left", "right", "a", "b", "c", "x", "y", "z", "start", "mode"];
    for (const [i, code] of sweep.entries()) {
        assert.deepEqual(mappedInputs(draft.map, [code], true), i < keys.length ? [keys[i]] : []);
    }
    assert.deepEqual(original.b, ["B0"]);
});

test("button test allows missing extras, requires a complete face row and ignores resting triggers", () => {
    const test = new ButtonTest(["A2-"]);
    for (const [i, code] of sweep.entries()) {
        test.sample(["A2-"]);
        if (i < 7 || i === 10) test.sample(["A2-", code]);
        else test.skip();
    }
    test.sample(["A2-"]);
    const draft = test.mapping(bindings(raw));
    assert.equal(draft.six, false);
    assert.deepEqual(draft.map.mode, []);
    assert.deepEqual(draft.map.start, ["B9"]);
    for (let i = 0; i < 5; i++) test.back();
    test.sample([]);
    test.sample(["B5"]);
    test.sample([]);
    test.sample(["B9"]);
    for (let i = 0; i < 3; i++) test.skip();
    test.sample([]);
    assert.equal(test.mapping(bindings(raw)), undefined);
});
