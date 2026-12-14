import { setupControllers, configuring, sixButtons } from "./controllers.js";
import { checkCartridgeSize } from "./src/cartridge.ts";
import { setupProgress } from "./progress.js";
import { Genesis } from "./src/genesis.ts";

const find = selector => document.querySelector(selector);
const theme = find("#theme-toggle");
const volume = find("#volume");
const mute = find("#mute");
const screen = find(".screen");
const picker = find("#rom-file");
const pause = find("#pause-btn");
const reset = find("#reset-btn");
const eject = find("#eject");
const error = find("#error");
const modes = document.querySelectorAll("[data-mode]");

function preference(name, fallback) {
    try { return localStorage.getItem("gen_" + name) ?? fallback; }
    catch { return fallback; }
}
function remember(name, value) {
    try { localStorage.setItem("gen_" + name, value); }
    catch { /* Local files also work with storage disabled. */ }
}

function setTheme(dark) {
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    find('meta[name="theme-color"]').content = dark ? "#18191f" : "#e7e8eb";
    theme.setAttribute("aria-pressed", String(dark));
    theme.title = dark ? "Switch to light mode" : "Switch to dark mode";
}
setTheme(preference("theme", "light") === "dark");
theme.addEventListener("click", () => {
    setTheme(document.documentElement.dataset.theme !== "dark");
    remember("theme", document.documentElement.dataset.theme);
});

function setDisplay(mode) {
    screen.dataset.display = mode;
    for (const button of modes) button.setAttribute("aria-pressed", String(button.dataset.mode === mode));
}
const preferredMode = preference("display", "pixel");
if (Array.from(modes).some(button => button.dataset.mode === preferredMode)) setDisplay(preferredMode);
for (const button of modes) {
    button.addEventListener("click", () => {
        setDisplay(button.dataset.mode);
        remember("display", screen.dataset.display);
    });
}

const display = find("canvas");
const graphics = display.getContext("2d", { alpha: false });
let cartridge, machine, animation, lastTick;
let selection = 0;
let audio, gain, queuedUntil = 0;
const playing = new Set();
let muted = preference("muted", "false") === "true";
volume.value = preference("volume", "50");

function showVolume() {
    const percent = volume.value + "%";
    volume.style.setProperty("--level", percent);
    find("#volume-level").value = percent;
    mute.setAttribute("aria-pressed", String(muted));
    mute.title = muted ? "Unmute" : "Mute";
    if (gain) gain.gain.value = muted ? 0 : volume.valueAsNumber / 100;
}
showVolume();
volume.addEventListener("input", showVolume);
volume.addEventListener("change", () => remember("volume", volume.value));
mute.addEventListener("click", () => {
    muted = !muted;
    remember("muted", muted);
    showVolume();
});

function unlock() {
    if (!window.AudioContext) return;
    try {
        if (!audio) {
            audio = new AudioContext({ latencyHint: "interactive" });
            gain = audio.createGain();
            gain.connect(audio.destination);
            showVolume();
        }
        if (audio.state === "suspended") audio.resume().catch(() => {});
    } catch { /* A device without sound can still display and control the game. */ }
}
window.addEventListener("pointerdown", unlock, { capture: true });
window.addEventListener("keydown", unlock, { capture: true });

function flush() {
    for (const source of playing) {
        source.stop();
        source.disconnect();
    }
    playing.clear();
    queuedUntil = 0;
}

function enqueue(samples) {
    if (!samples.length || audio?.state !== "running" || !gain) return;
    const now = audio.currentTime;
    if (queuedUntil > now + 0.15) flush();
    if (queuedUntil < now + 0.003) queuedUntil = now + 0.045;
    const block = audio.createBuffer(2, samples.length / 2, machine.audio.sampleRate);
    const left = block.getChannelData(0), right = block.getChannelData(1);
    for (let i = 0; i < left.length; i++) {
        left[i] = samples[2 * i];
        right[i] = samples[2 * i + 1];
    }
    const source = audio.createBufferSource();
    source.buffer = block;
    source.connect(gain);
    source.onended = () => playing.delete(source);
    playing.add(source);
    source.start(queuedUntil);
    queuedUntil += block.duration;
}

function draw(frame) {
    if (!frame) return;
    if (display.width !== frame.width) display.width = frame.width;
    if (display.height !== frame.height) display.height = frame.height;
    const pixels = new Uint8ClampedArray(frame.pixels.buffer, frame.pixels.byteOffset, frame.pixels.length);
    graphics.putImageData(new ImageData(pixels, frame.width, frame.height), 0, 0);
}

function report(message) {
    error.textContent = message;
    error.hidden = false;
}

function animate(now) {
    if (document.body.dataset.state !== "running") return;
    // Use elapsed time across refresh rates, with bounded recovery after a host stall.
    const elapsed = Math.max(0, Math.min(65, now - lastTick));
    lastTick = now;
    try {
        const previous = machine.vdp.frame;
        machine.runMilliseconds(elapsed);
        if (machine.vdp.frame !== previous) draw(machine.vdp.frame);
        enqueue(machine.audio.drain());
        animation = requestAnimationFrame(animate);
    } catch (cause) {
        showScreen("fault");
        report(cause.message);
    }
}

function showScreen(state) {
    cancelAnimationFrame(animation);
    flush();
    releaseAll();
    const idle = state === "idle", paused = state === "paused", stopped = state === "fault";
    document.body.dataset.state = state;
    find(".screen img").hidden = !idle;
    display.hidden = idle;
    const overlay = find("#open-screen");
    overlay.hidden = state === "running";
    overlay.setAttribute("aria-label", paused ? "Resume game" : "Choose a Genesis ROM");
    find("#info-status").textContent = idle ? "Idle" : paused ? "Paused" : stopped ? "Stopped" : "Playing";
    find("#prompt").textContent = paused ? "Paused" : stopped ? "Game stopped" : "Insert cartridge";
    find("#hint").textContent = paused ? "Tap to resume" : stopped ? "Reset or load a different ROM" :
        "Click or drop a .md, .bin or .smd file";
    find("#pause-btn span").textContent = paused ? "Resume" : "Pause";
    pause.disabled = idle || stopped;
    reset.disabled = eject.hidden = idle;
    error.hidden = true;
    progress.update();
    if (paused) progress.flush();
    if (state === "running") {
        lastTick = performance.now();
        screen.focus({ preventScroll: true });
        animation = requestAnimationFrame(animate);
    }
}

function start(candidate, bytes) {
    // Boot through the first frame before retiring the current cartridge.
    const pad = controllers.forCartridge(candidate.cartridge.header?.product);
    candidate.bus.io.setSixButton(1, pad.buttons === "6");
    const battery = progress.prepare(candidate);
    candidate.runFrame();
    candidate.audio.drain();
    machine = candidate;
    progress.attach(battery);
    controllers.applyLayout(pad);
    cartridge = bytes;
    draw(candidate.vdp.frame);
    showScreen("running");
}

async function selectROM(file) {
    const token = ++selection;
    const match = file?.name.match(/^(.+)\.(md|bin|smd)$/i);
    if (!match || !file.size) return report("Choose a non-empty .md, .bin or .smd file.");
    unlock();
    try {
        checkCartridgeSize(file.size);
        const bytes = await file.arrayBuffer();
        if (selection !== token) return;
        const candidate = new Genesis(bytes, { filename: file.name, sampleRate: audio?.sampleRate });
        start(candidate, bytes);
        find("#info-title").textContent = match[1];
        find("#info-title").title = file.name;
        const { layout, sizeBytes, warnings } = candidate.cartridge;
        const metadata = find("#metadata");
        const format = layout === "smd" ? "SMD" : match[2].toUpperCase();
        const size = document.createElement("span");
        size.className = "rom-size";
        size.textContent = " · " + Math.ceil(sizeBytes / 1024) + " KiB";
        metadata.replaceChildren(format, size, " · " + candidate.timing.standard);
        metadata.title = warnings.join(" · ");
    } catch (cause) {
        report("Could not load this cartridge. " + cause.message);
    }
}

find("#open-screen").addEventListener("click", () => {
    if (document.body.dataset.state === "paused") pause.click();
    else picker.click();
});
find("#load-rom").addEventListener("click", () => picker.click());
picker.addEventListener("change", () => {
    if (picker.files.length) selectROM(picker.files[0]);
    picker.value = "";
});
window.addEventListener("dragover", event => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    document.body.classList.add("dragging");
});
window.addEventListener("dragleave", event => {
    if (!event.relatedTarget) document.body.classList.remove("dragging");
});
window.addEventListener("drop", event => {
    event.preventDefault();
    document.body.classList.remove("dragging");
    if (event.dataTransfer.files.length) selectROM(event.dataTransfer.files[0]);
});
eject.addEventListener("click", () => {
    selection++;
    progress.flush();
    progress.attach();
    showScreen("idle");
    machine = cartridge = undefined;
    controllers.applyLayout();
    graphics.clearRect(0, 0, display.width, display.height);
    find("#info-title").textContent = "No ROM loaded";
    find("#info-title").removeAttribute("title");
    find("#metadata").textContent = "Drop a ROM here";
    find("#metadata").removeAttribute("title");
    find("#load-rom").focus({ preventScroll: true });
});
pause.addEventListener("click", () => {
    showScreen(document.body.dataset.state === "paused" ? "running" : "paused");
});
reset.addEventListener("click", () => {
    selection++;
    try {
        start(new Genesis(cartridge, { sampleRate: audio?.sampleRate }), cartridge);
    } catch (cause) {
        report(cause.message);
    }
});

// Each source owns its own holds, including a diagonal from a single pointer.
const keys = {
    ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right",
    KeyA: "x", KeyS: "y", KeyD: "z", KeyM: "mode",
    KeyZ: "a", KeyX: "b", KeyC: "c", Enter: "start", Space: "pause"
};
const inputs = new Map();
const pads = document.querySelectorAll("[data-pad]");
const keycaps = document.querySelectorAll("kbd");

function setHeld(source, buttons) {
    if (!buttons.length) inputs.delete(source);
    else inputs.set(source, buttons);
    const active = new Set([...inputs.values()].flat());
    machine?.bus.io.setPad(1, Object.fromEntries([...active].map(key => [key, true])));
    for (const button of pads) {
        const name = button.dataset.pad;
        button.classList.toggle("held", active.has(name));
    }
    for (const cap of keycaps) {
        const name = keys[cap.dataset.key];
        if (name) cap.classList.toggle("held", active.has(name));
    }
}
function releaseAll() {
    inputs.clear();
    setHeld("gamepad", []);
}
window.addEventListener("keydown", event => {
    if (configuring() || event.ctrlKey || event.metaKey || event.altKey) return;
    let name = keys[event.code];
    if (!sixButtons() && ["x", "y", "z", "mode"].includes(name)) return;
    if (!name || event.target.matches?.("input, select, textarea")) return;
    const button = event.target.closest?.("button");
    if (button && (event.code === "Enter" || event.code === "Space")) {
        if (!button.dataset.pad) return;
        name = button.dataset.pad;
    }
    event.preventDefault();
    if (event.repeat || (name === "pause" && pause.disabled)) return;
    setHeld(event.code, [name]);
    if (name === "pause") pause.click();
});
window.addEventListener("keyup", event => {
    if (inputs.has(event.code)) setHeld(event.code, []);
});

const rocker = find(".rocker");
function directions(event) {
    const rect = rocker.getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width - 0.5;
    const y = (event.clientY - rect.top) / rect.height - 0.5;
    const held = [];
    if (Math.hypot(x, y) < 0.08 || Math.hypot(x, y) > 0.75) return held;
    if (Math.abs(x) > Math.abs(y) * 0.42) held.push(x < 0 ? "left" : "right");
    if (Math.abs(y) > Math.abs(x) * 0.42) held.push(y < 0 ? "up" : "down");
    return held;
}
for (const target of [rocker, ...document.querySelectorAll(".actions button, .switches button, #pause-btn")]) {
    target.addEventListener("pointerdown", event => {
        if (event.button !== 0 || target.disabled) return;
        event.preventDefault();
        if (target !== pause) screen.focus({ preventScroll: true });
        target.setPointerCapture(event.pointerId);
        setHeld(event.pointerId, target === rocker ? directions(event) : [target.dataset.pad ?? "pause"]);
    });
    target.addEventListener("lostpointercapture", event => setHeld(event.pointerId, []));
}
rocker.addEventListener("pointermove", event => {
    if (rocker.hasPointerCapture(event.pointerId)) setHeld(event.pointerId, directions(event));
});
for (const event of ["pointerup", "pointercancel"]) {
    window.addEventListener(event, e => {
        if (inputs.has(e.pointerId)) setHeld(e.pointerId, []);
    });
}
for (const button of pads) {
    // Allow a keyboard or assistive technology to activate a focused button.
    button.addEventListener("click", event => {
        if (event.detail) return;
        const name = button.dataset.pad;
        setHeld(button, [name]);
        setTimeout(() => setHeld(button, []), 100);
    });
}

function suspend() {
    if (document.body.dataset.state === "running") showScreen("paused");
}
document.addEventListener("visibilitychange", () => { if (document.hidden) suspend(); });
window.addEventListener("blur", () => {
    suspend();
    releaseAll();
    document.body.classList.remove("dragging");
});
const progress = setupProgress({
    configuring,
    restored: candidate => {
        candidate.bus.io.setSixButton(1, sixButtons());
        draw(candidate.vdp.frame);
        showScreen(document.body.dataset.state === "paused" ? "paused" : "running");
    }
});
showScreen("idle");
const controllers = setupControllers({
    preference, remember, suspend, resume: () => showScreen("running"),
    changeType: () => machine?.bus.io.setSixButton(1, sixButtons()),
    setHeld: buttons => {
        if (buttons.join() !== (inputs.get("gamepad") ?? []).join()) setHeld("gamepad", buttons);
    }
});
