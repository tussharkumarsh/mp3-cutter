import { createWriteStream } from "node:fs";
import { mkdir, readFile, rm, stat } from "node:fs/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import path from "node:path";
import os from "node:os";
import Busboy from "busboy";
import { NextResponse } from "next/server";
import { isMissingBinary } from "@/lib/audio/binaries";
import { probeAudio } from "@/lib/audio/ffprobe";
import { measureDecodedDuration, processAudio } from "@/lib/audio/processor";
import { sanitizeOutputName } from "@/lib/validation";
import type { AudioSegment, OutputSettings } from "@/types/audio";

export const runtime = "nodejs";
export const maxDuration = 300;
const GENERIC_ERROR = "We couldn't process your audio. Make sure each file is a valid audio file and try again.";
const UNAVAILABLE_ERROR = "Audio processing is unavailable right now. Please try again later.";
// Browsers and ffmpeg can disagree on an MP3's length by a few frames.
const END_TOLERANCE_MICROSECONDS = 100_000;

// An error whose message is safe and useful to show the user.
class UserError extends Error {}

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
    try {
        const maxBytes = Number(process.env.MAX_FILE_SIZE_MB || 200) * 1024 * 1024;
        await mkdir(workDir, { recursive: true });
        const upload = await readMultipart(request, workDir, maxBytes);
        const segments = JSON.parse(upload.fields.segments || "[]") as AudioSegment[];
        const settings = JSON.parse(upload.fields.settings || "{}") as OutputSettings;
        if (!upload.files.length || !segments.length || upload.files.length > 50) return NextResponse.json({ error: "Add at least one audio file and segment." }, { status: 400, headers: corsHeaders });
        const paths: string[] = upload.files.map((file) => file.path);
        const metadata = [];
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
        const exactDurations = new Map<number, number>();
        for (const segment of segments) {
            const source = metadata[segment.fileIndex];
            if (!source || !Number.isInteger(segment.startMicroseconds) || !Number.isInteger(segment.endMicroseconds) || segment.startMicroseconds < 0 || segment.endMicroseconds <= segment.startMicroseconds) {
                return NextResponse.json({ error: "One or more selected segments are invalid." }, { status: 400, headers: corsHeaders });
            }
            if (segment.endMicroseconds <= source.durationMicroseconds) continue;
            // ffprobe only estimates the length of MP3s without a length header, and the browser's
            // figure can be longer. Decode the file once for its exact length before rejecting.
            if (!exactDurations.has(segment.fileIndex)) exactDurations.set(segment.fileIndex, await measureDecodedDuration(paths[segment.fileIndex]));
            const exact = exactDurations.get(segment.fileIndex)!;
            if (segment.startMicroseconds >= exact || segment.endMicroseconds > exact + END_TOLERANCE_MICROSECONDS) {
                return NextResponse.json({ error: "One or more selected segments are outside the source duration." }, { status: 400, headers: corsHeaders });
            }
        }
        const outputPath = path.join(workDir, "output.mp3");
        await processAudio(paths, segments, outputPath, settings);
        const output = await readFile(outputPath);
        return new NextResponse(output, { headers: { ...corsHeaders, "Content-Type": "audio/mpeg", "Content-Disposition": `attachment; filename="${sanitizeOutputName(settings.outputName)}"` } });
    } catch (error) {
        if (isMissingBinary(error)) {
            console.error("FFmpeg/FFprobe could not be started. Install FFmpeg or set FFMPEG_PATH and FFPROBE_PATH.", error);
            return NextResponse.json({ error: UNAVAILABLE_ERROR }, { status: 503, headers: corsHeaders });
        }
        console.error("Audio processing failed", error);
        if (error instanceof UserError) return NextResponse.json({ error: error.message }, { status: 400, headers: corsHeaders });
        return NextResponse.json({ error: GENERIC_ERROR }, { status: 500, headers: corsHeaders });
    } finally {
        await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
}
