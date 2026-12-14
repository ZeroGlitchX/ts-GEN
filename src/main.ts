/** Manages the active cartridge, screen controls and input sources. */
import { setupControllers, configuring, sixButtons } from "./controllers.js";
import { checkCartridgeSize } from "./cartridge.js";
import { setupProgress } from "./progress.js";
import { createBrowserHost } from "./browser.js";
import { editing, errorMessage, find } from "./dom.js";
import { controls } from "./gamepads.js";
import type { Button, Pad } from "./io.js";
import { Genesis } from "./genesis.js";

interface Session {
    machine: Genesis;
    bytes: ArrayBuffer;
}
let session: Session | undefined;

const theme = find("#theme-toggle");
const volume = find<HTMLInputElement>("#volume");
const mute = find("#mute");
const screen = find(".screen");
const picker = find<HTMLInputElement>("#rom-file");
const pause = find<HTMLButtonElement>("#pause-btn");
const reset = find<HTMLButtonElement>("#reset-btn");
const eject = find("#eject");
const error = find("#error");
const modes = document.querySelectorAll<HTMLButtonElement>("[data-mode]");

function preference(name: string, fallback: string) {
    try { return localStorage.getItem("gen_" + name) ?? fallback; }
    catch { return fallback; }
}
function remember(name: string, value: string | boolean) {
    try { localStorage.setItem("gen_" + name, String(value)); }
    catch { /* Local files also work with storage disabled. */ }
}

function setTheme(dark: boolean) {
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    find<HTMLMetaElement>('meta[name="theme-color"]').content = dark ? "#18191f" : "#e7e8eb";
    theme.setAttribute("aria-pressed", String(dark));
    theme.title = dark ? "Switch to light mode" : "Switch to dark mode";
}
setTheme(preference("theme", "light") === "dark");
theme.addEventListener("click", () => {
    const dark = document.documentElement.dataset.theme !== "dark";
    setTheme(dark);
    remember("theme", dark ? "dark" : "light");
});

function setDisplay(mode: string) {
    screen.dataset.display = mode;
    for (const button of modes) button.setAttribute("aria-pressed", String(button.dataset.mode === mode));
}
const preferredMode = preference("display", "pixel");
if (Array.from(modes).some(button => button.dataset.mode === preferredMode)) setDisplay(preferredMode);
for (const button of modes) {
    button.addEventListener("click", () => {
        const mode = button.dataset.mode;
        if (!mode) return;
        setDisplay(mode);
        remember("display", mode);
    });
}

const display = find<HTMLCanvasElement>("canvas");
const host = createBrowserHost(display, cause => {
    showScreen("fault");
    report(errorMessage(cause));
});
let selection = 0;

let muted = preference("muted", "false") === "true";
volume.value = preference("volume", "50");

function showVolume() {
    const percent = volume.value + "%";
    volume.style.setProperty("--level", percent);
    find<HTMLOutputElement>("#volume-level").value = percent;
    mute.setAttribute("aria-pressed", String(muted));
    mute.title = muted ? "Unmute" : "Mute";
    host.setVolume(muted ? 0 : volume.valueAsNumber / 100);
}
showVolume();
volume.addEventListener("input", showVolume);
volume.addEventListener("change", () => remember("volume", volume.value));
mute.addEventListener("click", () => {
    muted = !muted;
    remember("muted", muted);
    showVolume();
});

window.addEventListener("pointerdown", host.unlock, { capture: true });
window.addEventListener("keydown", host.unlock, { capture: true });

function report(message: string) {
    error.textContent = message;
    error.hidden = false;
}

function showScreen(state: "idle" | "running" | "paused" | "fault") {
    host.stop();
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
    if (state === "running" && session) {
        screen.focus({ preventScroll: true });
        host.play(session.machine);
    }
}

function start(candidate: Genesis, bytes: ArrayBuffer) {
    // Boot through the first frame before retiring the current cartridge.
    const pad = controllers.forCartridge(candidate.cartridge.header?.product);
    candidate.bus.io.setSixButton(1, pad.buttons === "6");
    const battery = progress.prepare(candidate);
    candidate.runFrame();
    candidate.audio.drain();
    session = { machine: candidate, bytes };
    progress.attach(battery);
    controllers.applyLayout(pad);
    host.draw(candidate.vdp.frame);
    showScreen("running");
}

async function selectROM(file: File) {
    const token = ++selection;
    const match = file.name.match(/^(.+)\.(md|bin|smd)$/i);
    if (!match || !file.size) return report("Choose a non-empty .md, .bin or .smd file.");
    host.unlock();
    try {
        checkCartridgeSize(file.size);
        const bytes = await file.arrayBuffer();
        if (selection !== token) return;
        const candidate = new Genesis(bytes, { filename: file.name, sampleRate: host.sampleRate });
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
        if (selection !== token) return;
        report("Could not load this cartridge. " + errorMessage(cause));
    }
}

find("#open-screen").addEventListener("click", () => {
    if (document.body.dataset.state === "paused") pause.click();
    else picker.click();
});
find("#load-rom").addEventListener("click", () => picker.click());
picker.addEventListener("change", () => {
    if (picker.files?.length) selectROM(picker.files[0]);
    picker.value = "";
});
window.addEventListener("dragover", event => {
    if (!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    document.body.classList.add("dragging");
});
window.addEventListener("dragleave", event => {
    if (!event.relatedTarget) document.body.classList.remove("dragging");
});
window.addEventListener("drop", event => {
    event.preventDefault();
    document.body.classList.remove("dragging");
    const file = event.dataTransfer?.files[0];
    if (file) selectROM(file);
});
eject.addEventListener("click", () => {
    selection++;
    progress.flush();
    progress.attach();
    session = undefined;
    showScreen("idle");
    controllers.applyLayout();
    host.clear();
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
        if (session) start(new Genesis(session.bytes, { sampleRate: host.sampleRate }), session.bytes);
    } catch (cause) {
        report(errorMessage(cause));
    }
});

// Each source owns its own holds, including a diagonal from a single pointer.
type Input = Button | "pause";
type Source = string | number | HTMLElement;
const keys: Partial<Record<string, Input>> = {
    ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right",
    KeyA: "x", KeyS: "y", KeyD: "z", KeyM: "mode",
    KeyZ: "a", KeyX: "b", KeyC: "c", Enter: "start", Space: "pause"
};
const inputs = new Map<Source, Input[]>();
const pads = controls.map(name => ({ name, button: find<HTMLButtonElement>(`[data-pad="${name}"]`) }));
const keycaps = document.querySelectorAll("kbd");

function setHeld(source: Source, buttons: Input[]) {
    if (!buttons.length) inputs.delete(source);
    else inputs.set(source, buttons);
    const active = new Set([...inputs.values()].flat());
    const pad: Pad = {};
    for (const key of active) if (key !== "pause") pad[key] = true;
    session?.machine.bus.io.setPad(1, pad);
    for (const { name, button } of pads) button.classList.toggle("held", active.has(name));
    for (const cap of keycaps) {
        const name = keys[cap.dataset.key ?? ""];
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
    if (!name || editing(event.target)) return;
    if (!sixButtons() && ["x", "y", "z", "mode"].includes(name)) return;
    const button = event.target instanceof Element ? event.target.closest("button") : null;
    if (button && (event.code === "Enter" || event.code === "Space")) {
        name = pads.find(pad => pad.button === button)?.name;
        if (!name) return;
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
function directions(event: PointerEvent) {
    const rect = rocker.getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width - 0.5;
    const y = (event.clientY - rect.top) / rect.height - 0.5;
    const held: Button[] = [];
    if (Math.hypot(x, y) < 0.08 || Math.hypot(x, y) > 0.75) return held;
    if (Math.abs(x) > Math.abs(y) * 0.42) held.push(x < 0 ? "left" : "right");
    if (Math.abs(y) > Math.abs(x) * 0.42) held.push(y < 0 ? "up" : "down");
    return held;
}
function bindPointer(target: HTMLElement, input?: Input) {
    target.addEventListener("pointerdown", event => {
        if (event.button !== 0 || target.matches(":disabled")) return;
        event.preventDefault();
        if (target !== pause) screen.focus({ preventScroll: true });
        target.setPointerCapture(event.pointerId);
        setHeld(event.pointerId, input ? [input] : directions(event));
    });
    target.addEventListener("lostpointercapture", event => setHeld(event.pointerId, []));
}
bindPointer(rocker);
bindPointer(pause, "pause");
rocker.addEventListener("pointermove", event => {
    if (rocker.hasPointerCapture(event.pointerId)) setHeld(event.pointerId, directions(event));
});
for (const event of ["pointerup", "pointercancel"] as const) {
    window.addEventListener(event, e => {
        if (inputs.has(e.pointerId)) setHeld(e.pointerId, []);
    });
}
for (const { name, button } of pads) {
    if (!rocker.contains(button)) bindPointer(button, name);
    // Allow a keyboard or assistive technology to activate a focused button.
    button.addEventListener("click", event => {
        if (event.detail) return;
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
        host.draw(candidate.vdp.frame);
        showScreen(document.body.dataset.state === "paused" ? "paused" : "running");
    }
});
showScreen("idle");
const controllers = setupControllers({
    preference, remember, suspend, resume: () => showScreen("running"),
    changeType: () => session?.machine.bus.io.setSixButton(1, sixButtons()),
    setHeld: buttons => {
        if (buttons.join() !== (inputs.get("gamepad") ?? []).join()) setHeld("gamepad", buttons);
    }
});
