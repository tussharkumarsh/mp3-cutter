import { spawn } from "node:child_process";
import { ffmpegPath } from "./binaries";
import type { LoudnessMeasurement } from "./loudness";
import type { EdgeRange } from "./planning";

// ebur128 reports -70 LUFS (its gate floor) for silence rather than -inf.
const SILENCE_FLOOR_LUFS = -70;
// silencedetect timestamps are printed with microsecond precision; allow for rounding at the edges.
const EDGE_EPSILON_SECONDS = 0.01;

const toMicroseconds = (seconds: number) => Math.round(seconds * 1_000_000);
const seconds = (microseconds: number) => String(microseconds / 1_000_000);

function readNumber(text: string | undefined) {
    if (!text || /-?inf/i.test(text)) return -Infinity;
    return Number(text);
}

/** Reads the integrated loudness and true peak from ebur128's summary. Silence becomes -Infinity. */
export function parseEbur128Summary(stderr: string): LoudnessMeasurement {
    const summary = stderr.slice(stderr.lastIndexOf("Summary:"));
    const integrated = readNumber(summary.match(/I:\s*(-?inf|-?[\d.]+)\s*LUFS/i)?.[1]);
    const peak = readNumber(summary.match(/Peak:\s*(-?inf|-?[\d.]+)\s*dBFS/i)?.[1]);
    const silent = !Number.isFinite(integrated) || integrated <= SILENCE_FLOOR_LUFS;
    return { integratedLufs: silent ? -Infinity : integrated, truePeakDbtp: silent ? -Infinity : peak };
}

/**
 * Finds silence touching the start or end of a clip in silencedetect's log, relative to the clip.
 * Returns null when there is no edge silence or when the whole clip is silent.
 */
export function parseEdgeSilence(stderr: string, lengthMicroseconds: number): EdgeRange | null {
    const length = lengthMicroseconds / 1_000_000;
    const silences: Array<{ start: number; end: number; }> = [];
    for (const match of stderr.matchAll(/silence_(start|end): (-?[\d.]+)/g)) {
        const value = Number(match[2]);
        if (match[1] === "start") silences.push({ start: value, end: length });
        else if (silences.length) silences[silences.length - 1].end = value;
    }
    let start = 0;
    let end = length;
    const leading = silences.find((silence) => silence.start <= EDGE_EPSILON_SECONDS);
    const trailing = [...silences].reverse().find((silence) => silence.end >= length - EDGE_EPSILON_SECONDS);
    if (leading) start = leading.end;
    if (trailing) end = trailing.start;
    if (!leading && !trailing) return null;
    if (end - start <= EDGE_EPSILON_SECONDS) return null; // the whole clip is silent: keep it as requested
    return { startMicroseconds: toMicroseconds(start), endMicroseconds: toMicroseconds(end) };
}

function runAnalysis(filePath: string, startMicroseconds: number, endMicroseconds: number, filter: string) {
    return new Promise<string>((resolve, reject) => {
        const args = ["-hide_banner", "-nostats", "-ss", seconds(startMicroseconds), "-to", seconds(endMicroseconds), "-i", filePath, "-map", "0:a:0", "-af", filter, "-f", "null", "-"];
        const child = spawn(/* turbopackIgnore: true */ ffmpegPath, args);
        let stderr = "";
        child.stderr.on("data", (chunk) => { stderr += chunk; });
        child.on("error", reject);
        child.on("close", (code) => code === 0 ? resolve(stderr) : reject(new Error(stderr || "Audio analysis failed.")));
    });
}

/** Integrated loudness and true peak of one clip's range. */
export async function measureLoudness(filePath: string, startMicroseconds: number, endMicroseconds: number): Promise<LoudnessMeasurement> {
    return parseEbur128Summary(await runAnalysis(filePath, startMicroseconds, endMicroseconds, "ebur128=peak=true"));
}

/** The non-silent part of a clip's range, as an absolute range in the file, or null to keep the range. */
export async function detectEdgeSilence(filePath: string, startMicroseconds: number, endMicroseconds: number): Promise<EdgeRange | null> {
    const stderr = await runAnalysis(filePath, startMicroseconds, endMicroseconds, "silencedetect=noise=-50dB:d=0.3");
    const relative = parseEdgeSilence(stderr, endMicroseconds - startMicroseconds);
    if (!relative) return null;
    return { startMicroseconds: startMicroseconds + relative.startMicroseconds, endMicroseconds: startMicroseconds + relative.endMicroseconds };
}
