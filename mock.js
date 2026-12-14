"use strict";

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
    catch { /* File previews also work with storage disabled. */ }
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

// Only short interface tones are synthesized in this preview.
let audio;
let muted = preference("muted", "false") === "true";
volume.value = preference("volume", "50");
function showVolume() {
    const percent = volume.value + "%";
    volume.style.setProperty("--level", percent);
    find("#volume-level").value = percent;
    mute.setAttribute("aria-pressed", String(muted));
    mute.title = muted ? "Unmute" : "Mute";
}
function tone(hz) {
    if (muted || !volume.valueAsNumber || !window.AudioContext || !navigator.userActivation?.hasBeenActive) return;
    audio ??= new AudioContext();
    if (audio.state === "suspended") audio.resume();
    const oscillator = audio.createOscillator();
    const gain = audio.createGain();
    oscillator.type = "square";
    oscillator.frequency.value = hz;
    gain.gain.value = volume.valueAsNumber * 0.00045;
    gain.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + 0.085);
    oscillator.connect(gain).connect(audio.destination);
    oscillator.start();
    oscillator.stop(audio.currentTime + 0.1);
}
showVolume();
volume.addEventListener("input", showVolume);
volume.addEventListener("change", () => {
    remember("volume", volume.value);
    tone(660);
});
mute.addEventListener("click", () => {
    muted = !muted;
    remember("muted", muted);
    showVolume();
    tone(660);
});

// Read only file names and sizes. No cartridge contents leave the file picker.
function showScreen(state) {
    const idle = state === "idle";
    const paused = state === "paused";
    document.body.dataset.state = state;
    find("#info-status").textContent = idle ? "Idle" : paused ? "Paused" : "Preview";
    find("#prompt").textContent = idle ? "Insert cartridge" : paused ? "Paused" : "ROM selected";
    find("#hint").textContent = idle ? "Click or drop a .md, .bin or .smd file" : "Preview only · No emulation";
    find("#pause-btn span").textContent = paused ? "Resume" : "Pause";
    pause.disabled = reset.disabled = eject.hidden = idle;
    error.hidden = true;
}
function selectROM(file) {
    const match = file?.name.match(/^(.+)\.(md|bin|smd)$/i);
    if (!match || !file.size) {
        error.textContent = "Choose a non-empty .md, .bin or .smd file.";
        error.hidden = false;
        return;
    }
    find("#info-title").textContent = match[1];
    find("#info-title").title = file.name;
    find("#metadata").textContent = match[2].toUpperCase() + " · " + Math.ceil(file.size / 1024) + " KiB";
    showScreen("preview");
    screen.focus({ preventScroll: true });
    tone(784);
}

find("#open-screen").addEventListener("click", () => picker.click());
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
    releaseAll();
    find("#info-title").textContent = "No ROM loaded";
    find("#info-title").removeAttribute("title");
    find("#metadata").textContent = "Drop a ROM here";
    showScreen("idle");
    find("#load-rom").focus({ preventScroll: true });
    tone(330);
});
pause.addEventListener("click", () => {
    showScreen(document.body.dataset.state === "paused" ? "preview" : "paused");
});
reset.addEventListener("click", () => {
    releaseAll();
    showScreen("preview");
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
        find(".screen img").animate([{ opacity: 0 }, { opacity: 1 }], 300);
    }
    tone(220);
});

// Each source owns its own holds, including a diagonal from a single pointer.
const keys = {
    ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right",
    KeyZ: "a", KeyX: "b", KeyC: "c", Enter: "start", Space: "pause"
};
const tones = { up: 523, down: 262, left: 330, right: 392, a: 659, b: 784, c: 988, start: 440 };
const inputs = new Map();
const pads = document.querySelectorAll("[data-pad]");
const keycaps = document.querySelectorAll("kbd");

function setHeld(source, buttons) {
    if (!buttons.length) inputs.delete(source);
    else inputs.set(source, buttons);
    const active = new Set([...inputs.values()].flat());
    for (const button of pads) {
        const name = button.dataset.pad;
        if (active.has(name) && !button.classList.contains("held")) tone(tones[name]);
        button.classList.toggle("held", active.has(name));
    }
    for (const cap of keycaps) cap.classList.toggle("held", active.has(keys[cap.dataset.key]));
}
function releaseAll() {
    inputs.clear();
    setHeld("gamepad", []);
}
window.addEventListener("keydown", event => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    let name = keys[event.code];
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

// Poll a standard pad only while attached and the page is active.
let poll;
function updateGamepad() {
    cancelAnimationFrame(poll);
    let pad;
    try {
        pad = Array.from(navigator.getGamepads?.() ?? []).find(p => p?.connected);
    } catch {
        // Embedded previews may not have permission to read controllers.
        find("#gamepad").textContent = "Unavailable";
        setHeld("gamepad", []);
        return;
    }
    const label = !pad ? "Not connected" : pad.mapping === "standard" ? "Connected" : "Unmapped";
    const status = find("#gamepad");
    if (status.textContent !== label) status.textContent = label;
    if (!pad || pad.mapping !== "standard" || !document.hasFocus()) {
        setHeld("gamepad", []);
        return;
    }
    const held = [];
    const pressed = index => pad.buttons[index]?.pressed;
    if (pressed(12) || pad.axes[1] < -0.55) held.push("up");
    if (pressed(13) || pad.axes[1] > 0.55) held.push("down");
    if (pressed(14) || pad.axes[0] < -0.55) held.push("left");
    if (pressed(15) || pad.axes[0] > 0.55) held.push("right");
    if (pressed(0)) held.push("a");
    if (pressed(1)) held.push("b");
    if (pressed(2)) held.push("c");
    if (pressed(9)) held.push("start");
    if (held.join() !== (inputs.get("gamepad") ?? []).join()) setHeld("gamepad", held);
    poll = requestAnimationFrame(updateGamepad);
}
window.addEventListener("blur", () => {
    cancelAnimationFrame(poll);
    releaseAll();
    document.body.classList.remove("dragging");
});
window.addEventListener("focus", updateGamepad);
window.addEventListener("gamepadconnected", updateGamepad);
window.addEventListener("gamepaddisconnected", updateGamepad);
updateGamepad();
