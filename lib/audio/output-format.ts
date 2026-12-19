import type { AudioMetadata, OutputFormat, ProcessSettings } from "@/types/audio";

export type ResolvedOutput = {
    format: OutputFormat;
    sampleRate: number;
    channels: 1 | 2;
    pcmBits: 16 | 24;
    mimeType: "audio/mpeg" | "audio/wav" | "audio/flac";
    extension: OutputFormat;
    codecArgs: string[];
};

const MP3_SAMPLE_RATES = new Set([32000, 44100, 48000]);
const MIME_TYPES: Record<OutputFormat, ResolvedOutput["mimeType"]> = { mp3: "audio/mpeg", wav: "audio/wav", flac: "audio/flac" };

function chooseSampleRate(sources: AudioMetadata[], settings: ProcessSettings) {
    const rate = settings.sampleRate === "original" ? Math.max(...sources.map((source) => source.sampleRate)) : settings.sampleRate;
    if (settings.format !== "mp3" || MP3_SAMPLE_RATES.has(rate)) return rate;
    return rate % 48000 === 0 ? 48000 : 44100;
}

function codecArgsFor(format: OutputFormat, pcmBits: 16 | 24, floatSource: boolean, bitrate: ProcessSettings["bitrate"]) {
    if (format === "mp3") return ["-c:a", "libmp3lame", "-b:a", `${bitrate}k`];
    // 32-bit float WAV keeps float sources exact, including peaks above 0 dBFS that integer formats would clip.
    if (format === "wav" && floatSource) return ["-c:a", "pcm_f32le"];
    if (format === "wav") return ["-c:a", pcmBits === 24 ? "pcm_s24le" : "pcm_s16le"];
    return pcmBits === 24
        ? ["-c:a", "flac", "-sample_fmt", "s32", "-bits_per_raw_sample", "24", "-compression_level", "8"]
        : ["-c:a", "flac", "-sample_fmt", "s16", "-compression_level", "8"];
}

/**
 * Picks the output sample rate, channel count and bit depth from the sources actually used,
 * so nothing is resampled, downmixed or truncated unless it has to be.
 */
export function resolveOutput(sources: AudioMetadata[], settings: ProcessSettings): ResolvedOutput {
    const pcmBits: 16 | 24 = sources.some((source) => !source.lossless || source.bitsPerSample > 16) ? 24 : 16;
    return {
        format: settings.format,
        sampleRate: chooseSampleRate(sources, settings),
        channels: sources.some((source) => source.channels >= 2) ? 2 : 1,
        pcmBits,
        mimeType: MIME_TYPES[settings.format],
        extension: settings.format,
        codecArgs: codecArgsFor(settings.format, pcmBits, sources.some((source) => source.codec.startsWith("pcm_f")), settings.bitrate),
    };
}
