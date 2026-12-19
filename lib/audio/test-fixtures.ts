// Test-only helpers: generate audio fixtures and decode audio to raw PCM with ffmpeg.
import { spawn, spawnSync } from "node:child_process";
import { ffmpegPath } from "./binaries";

type ToneOptions = {
    freq: number;
    seconds: number;
    sampleRate?: number;
    channels?: number;
    volumeDb?: number;
    codecArgs?: string[];
    leadingSilence?: number;
    trailingSilence?: number;
};

const LAYOUTS: Record<number, string> = { 1: "mono", 2: "stereo", 6: "5.1" };

function run(args: string[]) {
    return new Promise<Buffer>((resolve, reject) => {
        const child = spawn(ffmpegPath, args);
        const chunks: Buffer[] = [];
        let stderr = "";
        child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
        child.stderr.on("data", (chunk) => { stderr += chunk; });
        child.on("error", reject);
        child.on("close", (code) => code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error(stderr)));
    });
}

/** Writes a sine tone (optionally padded with digital silence) to `path`. Defaults: 44.1 kHz, stereo, 16-bit WAV. */
export async function makeTone(path: string, o: ToneOptions) {
    const rate = o.sampleRate ?? 44100;
    const filters = [`aformat=channel_layouts=${LAYOUTS[o.channels ?? 2]}`];
    if (o.volumeDb !== undefined) filters.push(`volume=${o.volumeDb}dB`);
    if (o.leadingSilence) filters.push(`adelay=${Math.round(o.leadingSilence * 1000)}:all=1`);
    if (o.trailingSilence) filters.push(`apad=pad_dur=${o.trailingSilence}`);
    await run(["-v", "error", "-y", "-f", "lavfi", "-i", `sine=frequency=${o.freq}:duration=${o.seconds}:sample_rate=${rate}`, "-af", filters.join(","), ...(o.codecArgs ?? ["-c:a", "pcm_s16le"]), path]);
}

/** Decodes `path` to raw interleaved PCM. `inputArgs` go before `-i` (for example `-ss`/`-to`). */
export function decodePcm(path: string, fmt: "s16le" | "s32le" | "f32le", inputArgs: string[] = []) {
    return run(["-v", "error", ...inputArgs, "-i", path, "-f", fmt, "-"]);
}

/** Synchronous check used to gate ffmpeg-backed test suites at collection time. */
export function ffmpegAvailableSync() {
    return spawnSync(ffmpegPath, ["-version"], { stdio: "ignore" }).status === 0;
}

/** Runs ffmpeg with the given arguments (after `-v error -y`) and resolves with stdout. */
export function runFfmpeg(args: string[]) {
    return run(["-v", "error", "-y", ...args]);
}
