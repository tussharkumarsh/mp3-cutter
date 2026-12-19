import { describe, expect, it } from "vitest";
import { resolveOutput } from "@/lib/audio/output-format";
import type { AudioMetadata, ProcessSettings } from "@/types/audio";

const src = (o: Partial<AudioMetadata> = {}): AudioMetadata => ({ durationMicroseconds: 1, sampleRate: 44100, channels: 2, codec: "mp3", bitrate: 320000, format: "mp3", bitsPerSample: 0, lossless: false, ...o });
const s = (o: Partial<ProcessSettings> = {}): ProcessSettings => ({ format: "mp3", bitrate: 320, sampleRate: "original", matchVolume: false, trimSilence: false, outputName: "a", ...o });

describe("resolveOutput", () => {
    it("keeps a shared source rate", () => expect(resolveOutput([src(), src()], s()).sampleRate).toBe(44100));
    it("uses the highest rate when sources differ", () => expect(resolveOutput([src(), src({ sampleRate: 48000 })], s()).sampleRate).toBe(48000));
    it("honours an explicit rate", () => expect(resolveOutput([src()], s({ sampleRate: 48000 })).sampleRate).toBe(48000));
    it("maps MP3-illegal rates", () => {
        expect(resolveOutput([src({ sampleRate: 96000, codec: "flac", lossless: true, bitsPerSample: 24 })], s()).sampleRate).toBe(48000);
        expect(resolveOutput([src({ sampleRate: 22050 })], s()).sampleRate).toBe(44100);
        expect(resolveOutput([src({ sampleRate: 96000, lossless: true, bitsPerSample: 24 })], s({ format: "flac" })).sampleRate).toBe(96000);
    });
    it("chooses channels", () => {
        expect(resolveOutput([src({ channels: 1 }), src({ channels: 1 })], s()).channels).toBe(1);
        expect(resolveOutput([src({ channels: 1 }), src({ channels: 6 })], s()).channels).toBe(2);
    });
    it("chooses bit depth", () => {
        expect(resolveOutput([src({ codec: "pcm_s16le", lossless: true, bitsPerSample: 16 })], s({ format: "wav" })).pcmBits).toBe(16);
        expect(resolveOutput([src({ codec: "flac", lossless: true, bitsPerSample: 24 })], s({ format: "wav" })).pcmBits).toBe(24);
        expect(resolveOutput([src()], s({ format: "wav" })).pcmBits).toBe(24);
    });
    it("keeps 32-bit float sources as float WAV", () => {
        const float = src({ codec: "pcm_f32le", lossless: true, bitsPerSample: 32 });
        expect(resolveOutput([float], s({ format: "wav" })).codecArgs).toEqual(["-c:a", "pcm_f32le"]);
        expect(resolveOutput([float, src({ codec: "pcm_s16le", lossless: true, bitsPerSample: 16 })], s({ format: "wav" })).codecArgs).toEqual(["-c:a", "pcm_f32le"]);
        expect(resolveOutput([float], s({ format: "flac" })).pcmBits).toBe(24);
    });
    it("builds codec args", () => {
        expect(resolveOutput([src()], s()).codecArgs).toEqual(["-c:a", "libmp3lame", "-b:a", "320k"]);
        expect(resolveOutput([src({ lossless: true, bitsPerSample: 16 })], s({ format: "wav" })).codecArgs).toEqual(["-c:a", "pcm_s16le"]);
        expect(resolveOutput([src({ lossless: true, bitsPerSample: 24 })], s({ format: "flac" })).codecArgs).toEqual(["-c:a", "flac", "-sample_fmt", "s32", "-bits_per_raw_sample", "24", "-compression_level", "8"]);
        expect(resolveOutput([src()], s({ format: "flac" })).mimeType).toBe("audio/flac");
    });
});
