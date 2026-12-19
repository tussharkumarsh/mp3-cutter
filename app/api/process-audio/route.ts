import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rm, stat } from "node:fs/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import path from "node:path";
import os from "node:os";
import Busboy from "busboy";
import { NextResponse } from "next/server";
import { isMissingBinary } from "@/lib/audio/binaries";
import { UserError } from "@/lib/audio/errors";
import { probeAudio } from "@/lib/audio/ffprobe";
import { detectEdgeSilence, measureLoudness } from "@/lib/audio/analysis";
import { computeGains } from "@/lib/audio/loudness";
import { resolveOutput } from "@/lib/audio/output-format";
import { planSegments } from "@/lib/audio/planning";
import { measureDecodedDuration, processAudio } from "@/lib/audio/processor";
import { parseProcessRequest } from "@/lib/audio/request";
import { sanitizeOutputName } from "@/lib/validation";
import type { AudioMetadata } from "@/types/audio";

export const runtime = "nodejs";
export const maxDuration = 300;
const GENERIC_ERROR = "We couldn't process your audio. Make sure each file is a valid audio file and try again.";
const UNAVAILABLE_ERROR = "Audio processing is unavailable right now. Please try again later.";
// Browsers and ffmpeg can disagree on an MP3's length by a few frames.
const END_TOLERANCE_MICROSECONDS = 100_000;
// A lossy segment ending within the last 10% of the probed length gets its real end measured.
const NEAR_END_FRACTION = 0.9;

const corsHeaders = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type" };

export function OPTIONS() {
    return new NextResponse(null, { status: 204, headers: corsHeaders });
}

async function readMultipart(request: Request, workDir: string, maxBytes: number) {
    const contentType = request.headers.get("content-type");
    if (!contentType?.startsWith("multipart/form-data")) throw new UserError("Expected a multipart audio upload.");
    const fields: Record<string, string> = {};
    const files: Array<{ name: string; path: string; size: number; } | undefined> = [];
    const writes: Promise<void>[] = [];
    let fileIndex = 0;
    await new Promise<void>((resolve, reject) => {
        const parser = Busboy({ headers: { "content-type": contentType }, limits: { files: 50, fileSize: maxBytes } });
        parser.on("field", (name, value) => { fields[name] = value; });
        parser.on("file", (name, stream, info) => {
            if (name !== "files") { stream.resume(); return; }
            const currentIndex = fileIndex++;
            const filePath = path.join(workDir, `input-${currentIndex}`);
            let size = 0;
            stream.on("data", (chunk: Buffer) => { size += chunk.length; });
            stream.on("limit", () => reject(new UserError(`${info.filename} exceeds the maximum file size.`)));
            writes.push(pipeline(stream, createWriteStream(filePath)).then(() => { files[currentIndex] = { name: info.filename, path: filePath, size }; }));
        });
        parser.on("error", reject);
        parser.on("finish", () => { Promise.all(writes).then(() => resolve()).catch(reject); });
        if (!request.body) return reject(new UserError("The upload body is empty."));
        Readable.fromWeb(request.body as never).pipe(parser);
    });
    return { fields, files: files.filter((file): file is { name: string; path: string; size: number; } => Boolean(file)) };
}

export async function POST(request: Request) {
    const workDir = path.join(os.tmpdir(), `precision-audio-${crypto.randomUUID()}`);
    let streaming = false;
    try {
        const maxBytes = Number(process.env.MAX_FILE_SIZE_MB || 200) * 1024 * 1024;
        await mkdir(workDir, { recursive: true });
        const upload = await readMultipart(request, workDir, maxBytes);
        if (!upload.files.length || upload.files.length > 50) return NextResponse.json({ error: "Add at least one audio file and segment." }, { status: 400, headers: corsHeaders });
        const { segments, settings } = parseProcessRequest(upload.fields, upload.files.length);
        const paths: string[] = upload.files.map((file) => file.path);
        const metadata: AudioMetadata[] = [];
        for (const [index, filePath] of paths.entries()) {
            const file = await stat(filePath);
            if (file.size > maxBytes) return NextResponse.json({ error: "A file exceeds the maximum file size." }, { status: 413, headers: corsHeaders });
            try {
                metadata.push(await probeAudio(filePath));
            } catch (error) {
                if (isMissingBinary(error)) throw error;
                console.error("Audio probe failed", error);
                throw new UserError(`"${upload.files[index].name}" couldn't be read as audio. Convert it to MP3 or WAV and try again.`);
            }
        }
        // ffprobe (and browsers) only estimate the length of MP3s without a length header, in either
        // direction. Decode the file once for its exact length when a segment ends past the estimate,
        // or ends near it on a lossy source where a fade-out or edge trim depends on where the audio stops.
        const exactDurations = new Map<number, number>();
        for (const [index, segment] of segments.entries()) {
            const source = metadata[segment.fileIndex];
            const pastEstimate = segment.endMicroseconds > source.durationMicroseconds;
            const nearLossyEnd = !source.lossless && segment.endMicroseconds >= source.durationMicroseconds * NEAR_END_FRACTION && (segment.fadeOutMicroseconds > 0 || settings.trimSilence);
            if (!pastEstimate && !nearLossyEnd) continue;
            if (!exactDurations.has(segment.fileIndex)) exactDurations.set(segment.fileIndex, await measureDecodedDuration(paths[segment.fileIndex]));
            const exact = exactDurations.get(segment.fileIndex)!;
            const limit = Math.max(exact, source.durationMicroseconds) + END_TOLERANCE_MICROSECONDS;
            if (segment.startMicroseconds >= exact || segment.endMicroseconds > limit) {
                return NextResponse.json({ error: "One or more selected segments are outside the source duration." }, { status: 400, headers: corsHeaders });
            }
            // Stop at the real end of the audio so fades and edge trimming line up with what is actually there.
            segments[index] = { ...segment, endMicroseconds: Math.min(segment.endMicroseconds, exact) };
        }
        // Cleanup runs per segment, in order: narrow to the non-silent edges, then measure loudness on what is left.
        const edges = [];
        for (const segment of segments) edges.push(settings.trimSilence ? await detectEdgeSilence(paths[segment.fileIndex], segment.startMicroseconds, segment.endMicroseconds) : null);
        let gainsDb: number[] | null = null;
        if (settings.matchVolume) {
            const measurements = [];
            for (const [index, segment] of segments.entries()) {
                const range = edges[index] ?? segment;
                measurements.push(await measureLoudness(paths[segment.fileIndex], range.startMicroseconds, range.endMicroseconds));
            }
            gainsDb = computeGains(measurements);
        }
        const planned = planSegments(segments, edges, gainsDb);
        const usedSources = [...new Set(segments.map((segment) => segment.fileIndex))].map((index) => metadata[index]);
        const output = resolveOutput(usedSources, settings);
        const outputPath = path.join(workDir, `output.${output.extension}`);
        await processAudio(paths, planned, metadata.map((m) => m.sampleRate), metadata.map((m) => m.channels), outputPath, output);
        const { size } = await stat(outputPath);
        // Stream from disk (lossless output can be hundreds of MB) and delete the work folder once the stream closes.
        const stream = createReadStream(outputPath);
        stream.once("close", () => { rm(workDir, { recursive: true, force: true }).catch(() => undefined); });
        streaming = true;
        return new NextResponse(Readable.toWeb(stream) as ReadableStream, { headers: { ...corsHeaders, "Content-Type": output.mimeType, "Content-Length": String(size), "Content-Disposition": `attachment; filename="${sanitizeOutputName(settings.outputName, output.extension)}"` } });
    } catch (error) {
        if (isMissingBinary(error)) {
            console.error("FFmpeg/FFprobe could not be started. Install FFmpeg or set FFMPEG_PATH and FFPROBE_PATH.", error);
            return NextResponse.json({ error: UNAVAILABLE_ERROR }, { status: 503, headers: corsHeaders });
        }
        console.error("Audio processing failed", error);
        if (error instanceof UserError) return NextResponse.json({ error: error.message }, { status: 400, headers: corsHeaders });
        return NextResponse.json({ error: GENERIC_ERROR }, { status: 500, headers: corsHeaders });
    } finally {
        if (!streaming) await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
}
