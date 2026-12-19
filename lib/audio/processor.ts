import { spawn } from "node:child_process";
import type { PlannedSegment } from "@/types/audio";
import { ffmpegPath as ffmpeg } from "./binaries";
import { buildFilterGraph } from "./filter-graph";
import type { ResolvedOutput } from "./output-format";

// Decodes the whole audio stream to find its exact length. ffprobe only estimates the
// length of MP3s without a length header, and can be off by several percent.
export function measureDecodedDuration(filePath: string) {
    return new Promise<number>((resolve, reject) => {
        const child = spawn(/* turbopackIgnore: true */ ffmpeg, ["-v", "error", "-i", filePath, "-map", "0:a:0", "-f", "null", "-", "-progress", "pipe:1", "-nostats"]);
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk) => { stdout += chunk; });
        child.stderr.on("data", (chunk) => { stderr += chunk; });
        child.on("error", reject);
        child.on("close", (code) => {
            const times = [...stdout.matchAll(/out_time_us=(\d+)/g)];
            const last = times.length ? Number(times[times.length - 1][1]) : NaN;
            if (code !== 0 || !Number.isFinite(last)) return reject(new Error(stderr || "Unable to decode audio file."));
            resolve(last);
        });
    });
}

/** Trims, processes and joins the planned segments into one file in the resolved output format. */
export function processAudio(files: string[], segments: PlannedSegment[], sourceRates: number[], sourceChannels: number[], outputPath: string, output: ResolvedOutput) {
    return new Promise<void>((resolve, reject) => {
        const graph = buildFilterGraph(segments, sourceRates, sourceChannels, output);
        const args = ["-y", ...files.flatMap((file) => ["-i", file]), "-filter_complex", graph, "-map", "[out]", "-ar", String(output.sampleRate), "-ac", String(output.channels), ...output.codecArgs, "-nostats", outputPath];
        const child = spawn(/* turbopackIgnore: true */ ffmpeg, args);
        let stderr = "";
        child.stderr.on("data", (chunk) => { stderr += chunk; });
        child.on("error", reject);
        child.on("close", (code) => code === 0 ? resolve() : reject(new Error(stderr || "Audio processing failed.")));
    });
}
