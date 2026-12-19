import { NextResponse } from "next/server";
import { ffmpegPath, ffprobePath, isBinaryAvailable } from "@/lib/audio/binaries";

export const runtime = "nodejs";

export async function GET() {
    const [ffmpeg, ffprobe] = await Promise.all([isBinaryAvailable(ffmpegPath), isBinaryAvailable(ffprobePath)]);
    const ok = ffmpeg && ffprobe;
    return NextResponse.json({
        ok,
        service: "precision-audio-worker",
        maxFileSizeMb: Number(process.env.MAX_FILE_SIZE_MB || 200),
        ffmpeg,
        ffprobe,
    }, { status: ok ? 200 : 503 });
}
