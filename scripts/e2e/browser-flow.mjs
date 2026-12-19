// Full-flow regression for the running app, driven in headless Chrome over the DevTools protocol.
// Usage: start the app (npm run dev), then `npm run e2e`.
// Env: E2E_URL (default http://localhost:3000/), CHROME_PATH, FFMPEG_PATH / FFPROBE_PATH (default: on PATH).
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const APP = process.env.E2E_URL || "http://localhost:3000/";
const CHROME = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const FFMPEG = process.env.FFMPEG_PATH || "ffmpeg";
const FFPROBE = process.env.FFPROBE_PATH || "ffprobe";
const PORT = 9333 + Math.floor(Math.random() * 500);
const work = mkdtempSync(path.join(os.tmpdir(), "e2e-flow-"));

let failures = 0;
const step = (text) => console.log(`\n== ${text}`);
const check = (ok, text) => { console.log(`  ${ok ? "PASS" : "FAIL"} ${text}`); if (!ok) failures++; };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function ffmpeg(args) {
    const result = spawnSync(FFMPEG, ["-v", "error", "-y", ...args], { maxBuffer: 1 << 28 });
    if (result.status !== 0) throw new Error(`ffmpeg failed: ${result.stderr}`);
    return result.stdout;
}

function tone(name, freq, seconds) {
    const file = path.join(work, name);
    ffmpeg(["-f", "lavfi", "-i", `sine=frequency=${freq}:duration=${seconds}:sample_rate=44100`, "-af", "aformat=channel_layouts=stereo", "-c:a", "pcm_s16le", file]);
    return file;
}

// Fixtures: four tones with distinct pitches (order is checked by pitch), plus a corrupt file.
const files = [tone("a440.wav", 440, 3), tone("b550.wav", 550, 4), tone("c660.wav", 660, 5), tone("d880.wav", 880, 6)];
const corrupt = path.join(work, "corrupt.mp3");
writeFileSync(corrupt, Buffer.from(Array.from({ length: 50_000 }, (_, i) => (i * 7919) % 251)));

const chrome = spawn(CHROME, ["--headless=new", "--disable-gpu", `--remote-debugging-port=${PORT}`, `--user-data-dir=${path.join(work, "profile")}`, "--window-size=1400,1000", "--autoplay-policy=no-user-gesture-required", "about:blank"], { stdio: "ignore" });

let target;
for (let i = 0; i < 75 && !target; i++) {
    await sleep(200);
    try { target = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).find((t) => t.type === "page"); } catch { /* not up yet */ }
}
if (!target) throw new Error("Chrome did not start. Set CHROME_PATH.");

const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve) => ws.addEventListener("open", resolve));
let nextId = 1;
const pending = new Map();
const problems = [];
ws.addEventListener("message", (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error))); else resolve(msg.result);
    }
    if (msg.method === "Runtime.exceptionThrown") problems.push("EXCEPTION " + (msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text));
    if (msg.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(msg.params.type)) problems.push(`CONSOLE.${msg.params.type} ` + msg.params.args.map((a) => a.value ?? a.description).join(" "));
    if (msg.method === "Log.entryAdded" && msg.params.entry.level === "error") problems.push("LOG " + msg.params.entry.text);
});
const send = (method, params = {}) => new Promise((resolve, reject) => { const id = nextId++; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })); });
const evaluate = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
};
const waitFor = async (expression, label, timeout = 20000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) { if (await evaluate(expression)) return; await sleep(200); }
    throw new Error("Timed out waiting for: " + label);
};
const cards = () => evaluate(`[...document.querySelectorAll("article.track")].map((t) => ({
    name: t.querySelector(".track-file-text strong").textContent,
    info: t.querySelector(".track-file-text > span").textContent,
    infoCut: t.querySelector(".track-file-text > span").scrollWidth > t.querySelector(".track-file-text > span").clientWidth,
    start: t.querySelectorAll(".segment-fields input")[0].value,
    end: t.querySelectorAll(".segment-fields input")[1].value,
    fadeIn: t.querySelectorAll(".fade-fields input")[0].value,
    fadeOut: t.querySelectorAll(".fade-fields input")[1].value,
    preview: t.querySelector(".preview-button").textContent.trim(),
    error: t.querySelector(".error")?.textContent || "",
}))`);
const upload = async (paths) => {
    const { root } = await send("DOM.getDocument", { depth: -1 });
    const { nodeId } = await send("DOM.querySelector", { nodeId: root.nodeId, selector: "input[type=file]" });
    await send("DOM.setFileInputFiles", { nodeId, files: paths });
};
// Types into a card field like a user: focus, select all, type, leave the field.
const fieldSelector = { start: ".segment-fields input", end: ".segment-fields input", fadeIn: ".fade-fields input", fadeOut: ".fade-fields input" };
const fieldIndex = { start: 0, end: 1, fadeIn: 0, fadeOut: 1 };
const typeInto = async (card, field, text) => {
    await evaluate(`(() => { const el = document.querySelectorAll("article.track")[${card}].querySelectorAll(${JSON.stringify(fieldSelector[field])})[${fieldIndex[field]}]; el.scrollIntoView({ block: "center" }); el.focus(); el.select(); })()`);
    await send("Input.insertText", { text });
    await evaluate(`document.activeElement.blur()`);
    await sleep(150);
};
const center = (selector, index) => evaluate(`(() => { const r = document.querySelectorAll(${JSON.stringify(selector)})[${index}].getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
const mouse = (type, { x, y }, buttons = 1) => send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons, clickCount: type === "mouseMoved" ? 0 : 1 });

function pitchOrder(pcm, sampleRate, sections) {
    const samples = new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length / 2);
    let t = 0;
    return sections.map((length) => {
        const from = Math.floor((t + 0.3) * sampleRate);
        const to = Math.floor((t + length - 0.3) * sampleRate);
        let crossings = 0;
        for (let i = from + 1; i < to; i++) if ((samples[i - 1] < 0) !== (samples[i] < 0)) crossings++;
        t += length;
        return Math.round(crossings / 2 / ((to - from) / sampleRate));
    });
}

function rms(pcm, sampleRate, from, to) {
    const samples = new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length / 2);
    let sum = 0;
    const a = Math.floor(from * sampleRate);
    const b = Math.floor(to * sampleRate);
    for (let i = a; i < b; i++) sum += samples[i] * samples[i];
    return Math.sqrt(sum / Math.max(1, b - a));
}

try {
    await send("Runtime.enable"); await send("Log.enable"); await send("Page.enable"); await send("DOM.enable");
    await send("Emulation.setDeviceMetricsOverride", { width: 1400, height: 1000, deviceScaleFactor: 1, mobile: false });

    step("1. Upload four songs");
    await send("Page.navigate", { url: APP });
    await waitFor(`document.readyState === "complete" && !!document.querySelector(".dropzone")`, "page load");
    await sleep(1500); // hydration
    await upload(files);
    await waitFor(`document.querySelectorAll("article.track").length === 4 && [...document.querySelectorAll(".track-file-text > span")].every((s) => s.textContent.startsWith("Full length"))`, "4 clips with lengths");
    let c = await cards();
    check(c.map((x) => x.name).join(",") === "a440.wav,b550.wav,c660.wav,d880.wav", "clips listed in upload order");
    check(c.every((x) => !x.infoCut), "full length text is not cut off");
    check(c.every((x) => x.fadeIn === "0" && x.fadeOut === "0"), "fades default to 0");

    step("2. Corrupt file is flagged, then removed");
    await upload([corrupt]);
    await waitFor(`document.querySelectorAll("article.track").length === 5 && document.querySelectorAll("article.track")[4].querySelector(".track-file-text > span").textContent !== "Reading audio..."`, "corrupt clip settled");
    c = await cards();
    check(c[4].info === "Can't read this file", "corrupt file shows Can't read this file");
    await evaluate(`document.querySelectorAll("article.track")[4].querySelector(".icon-button").click()`);
    await waitFor(`document.querySelectorAll("article.track").length === 4`, "corrupt clip removed");

    step("3. Trim and fade");
    await typeInto(0, "start", "1");
    await typeInto(0, "end", "3");
    await typeInto(0, "fadeIn", "1");
    await typeInto(1, "start", "0.5");
    await typeInto(1, "end", "3.5");
    await typeInto(1, "fadeOut", "1");
    c = await cards();
    check(c[0].start === "00:00:01.00" && c[0].end === "00:00:03.00" && c[0].fadeIn === "1", "clip 1 trimmed to 1-3 s with a 1 s fade-in");
    check(c[1].start === "00:00:00.50" && c[1].end === "00:00:03.50" && c[1].fadeOut === "1", "clip 2 trimmed to 0.5-3.5 s with a 1 s fade-out");

    step("4. A fade longer than the clip is blocked");
    await typeInto(2, "fadeIn", "10");
    await evaluate(`document.querySelector(".process-button").click()`);
    await sleep(500);
    c = await cards();
    check(c[2].error === "Fade-in and fade-out together can't be longer than the clip.", "fade error shown");
    check(await evaluate(`!document.querySelector(".progress") && !document.querySelector(".result")`), "nothing was sent");
    await typeInto(2, "fadeIn", "0");

    step("5. Preview starts and stops");
    await evaluate(`document.querySelectorAll("article.track")[0].querySelector(".preview-button").click()`);
    await waitFor(`document.querySelectorAll("article.track")[0].querySelector(".preview-button").getAttribute("aria-pressed") === "true"`, "preview playing", 5000);
    check(true, "preview button shows Stop while playing");
    await evaluate(`document.querySelectorAll("article.track")[0].querySelector(".preview-button").click()`);
    await waitFor(`document.querySelectorAll("article.track")[0].querySelector(".preview-button").getAttribute("aria-pressed") === "false"`, "preview stopped", 5000);
    check(true, "preview stops when clicked again");

    step("6. Drag the 3rd clip to the top");
    await evaluate(`document.querySelectorAll("article.track")[0].scrollIntoView({ block: "start" })`);
    await sleep(200);
    const from = await center("article.track .track-number", 2);
    const to = await center("article.track .track-number", 0);
    await mouse("mousePressed", from);
    for (let i = 1; i <= 12; i++) { await mouse("mouseMoved", { x: from.x + ((to.x - from.x) * i) / 12, y: from.y + ((to.y - from.y) * i) / 12 }); await sleep(30); }
    await mouse("mouseReleased", to, 0);
    await sleep(300);
    c = await cards();
    check(c.map((x) => x.name).join(",") === "c660.wav,a440.wav,b550.wav,d880.wav", "order is c660, a440, b550, d880");
    check(c[1].fadeIn === "1" && c[2].fadeOut === "1", "fades moved with their cards");

    step("7. Join as FLAC with matched volume");
    await evaluate(`document.querySelector(".settings-toggle").click()`);
    await sleep(200);
    await evaluate(`(() => { const el = document.querySelector(".settings-panel select"); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(el, "192"); el.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    await sleep(200);
    const mp3Label = await evaluate(`document.querySelector("input[name=format][value=mp3]").parentElement.textContent`);
    check(mp3Label === "MP3 192 kbps", `MP3 label follows the bitrate (got ${mp3Label})`);
    await evaluate(`(() => { const el = [...document.querySelectorAll(".settings-panel label")].find((l) => l.textContent.startsWith("File name")).querySelector("input"); el.focus(); el.select(); })()`);
    await send("Input.insertText", { text: "my mix.mp3" });
    await evaluate(`document.activeElement.blur()`);
    await evaluate(`document.querySelector('input[name=format][value=flac]').click()`);
    await evaluate(`document.querySelectorAll(".check-option input")[0].click()`);
    await sleep(200);
    check(await evaluate(`document.body.innerText.includes("WAV and FLAC keep the original quality exactly. MP3 is smaller but lossy.")`), "format note shown");
    check(await evaluate(`document.querySelectorAll(".preview-hint").length === 4`), "cards say cleanup is applied when joining");
    await evaluate(`document.querySelector(".process-button").click()`);
    await waitFor(`!!document.querySelector(".result") || [...document.querySelectorAll("article.track .error")].length > 0`, "join result", 90000);
    c = await cards();
    check(c.every((x) => !x.error), "no clip errors" + (c.find((x) => x.error) ? `: ${c.find((x) => x.error).error}` : ""));
    const result = await evaluate(`({ name: document.querySelector(".download-button").getAttribute("download"), title: document.querySelector(".result h2").textContent })`);
    check(result.name === "my-mix.flac", `typed name "my mix.mp3" downloads as my-mix.flac (got ${result.name})`);
    const played = await evaluate(`new Promise((r) => { const a = document.querySelector(".result audio"); if (a.readyState >= 1) return r(a.duration); a.onloadedmetadata = () => r(a.duration); a.onerror = () => r("error"); setTimeout(() => r("timeout"), 5000); })`);
    check(typeof played === "number" && Math.abs(played - 16) < 0.1, `result plays and is 16 s long (got ${played})`);

    step("8. Downloaded file");
    const b64 = await evaluate(`fetch(document.querySelector(".download-button").href).then((r) => r.arrayBuffer()).then((buf) => { let s = ""; const u = new Uint8Array(buf); for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); })`);
    const output = path.join(work, "download.flac");
    writeFileSync(output, Buffer.from(b64, "base64"));
    const probe = spawnSync(FFPROBE, ["-v", "error", "-show_entries", "stream=codec_name,sample_rate,channels", "-of", "csv=p=0", output]).stdout.toString().trim();
    check(probe === "flac,44100,2", `FLAC at the source rate, stereo (got ${probe})`);
    const pcm = ffmpeg(["-i", output, "-ac", "1", "-f", "s16le", "-"]);
    const pitches = pitchOrder(pcm, 44100, [5, 2, 3, 6]);
    check(JSON.stringify(pitches) === JSON.stringify([660, 440, 550, 880]), `clips joined in dragged order (pitches ${pitches.join(", ")})`);
    const middle = rms(pcm, 44100, 6.2, 6.8);
    check(rms(pcm, 44100, 5.0, 5.01) < middle * 0.05, "fade-in on the a440 clip starts near silent");
    check(rms(pcm, 44100, 9.99, 10.0) < middle * 0.05, "fade-out on the b550 clip ends near silent");
} catch (error) {
    console.log(`\nDRIVER ERROR: ${error.message}`);
    failures++;
} finally {
    console.log(`\n== Browser console errors/warnings: ${problems.length ? "" : "none"}`);
    problems.forEach((p) => console.log("  " + p.slice(0, 300)));
    if (problems.length) failures++;
    ws.close();
    chrome.kill();
    await sleep(500);
    try { rmSync(work, { recursive: true, force: true }); } catch { /* Chrome may still hold the profile on Windows */ }
    console.log(failures ? `\n${failures} check(s) failed` : "\nAll checks passed");
    process.exitCode = failures ? 1 : 0;
}
