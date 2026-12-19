import { spawn } from "node:child_process";
import type { AudioMetadata } from "@/types/audio";
import { ffprobePath as command } from "./binaries";

const LOSSLESS_CODECS = new Set(["flac", "alac", "wavpack", "ape"]);

export function isLosslessCodec(codec: string) {
    return codec.startsWith("pcm_") || LOSSLESS_CODECS.has(codec);
}

export function probeAudio(filePath: string): Promise<AudioMetadata> {
    return new Promise((resolve, reject) => {
        const child = spawn(/* turbopackIgnore: true */ command, ["-v", "error", "-select_streams", "a:0", "-show_entries", "stream=duration,sample_rate,channels,codec_name,bit_rate,bits_per_raw_sample,bits_per_sample:format=format_name,duration", "-of", "json", filePath]);
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk) => { stdout += chunk; });
        child.stderr.on("data", (chunk) => { stderr += chunk; });
        child.on("error", reject);
        child.on("close", (code) => {
            if (code !== 0) return reject(new Error(stderr || "Unable to inspect audio file."));
            try {
                const data = JSON.parse(stdout) as { streams?: Array<Record<string, string>>; format?: Record<string, string>; };
                const stream = data.streams?.[0];
                const duration = Number(stream?.duration || data.format?.duration);
                if (!stream || !Number.isFinite(duration)) return reject(new Error("No readable audio stream found."));
                const codec = stream.codec_name || "unknown";
                const bitsPerSample = Number(stream.bits_per_raw_sample) || Number(stream.bits_per_sample) || 0;
                resolve({ durationMicroseconds: Math.round(duration * 1_000_000), sampleRate: Number(stream.sample_rate || 0), channels: Number(stream.channels || 0), codec, bitrate: stream.bit_rate ? Number(stream.bit_rate) : null, format: data.format?.format_name || "unknown", bitsPerSample, lossless: isLosslessCodec(codec) });
            } catch { reject(new Error("Unable to read audio metadata.")); }
        });
    });
}
