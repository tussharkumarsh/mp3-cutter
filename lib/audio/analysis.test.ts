import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { detectEdgeSilence, measureLoudness, parseEbur128Summary, parseEdgeSilence } from "@/lib/audio/analysis";
import { probeAudio } from "@/lib/audio/ffprobe";
import { ffmpegAvailableSync, makeTone } from "@/lib/audio/test-fixtures";

// Captured from ffmpeg 9.1 (`-af ebur128=peak=true` and `-af silencedetect=noise=-50dB:d=0.3`).
const EBUR128_TONE = `[Parsed_ebur128_0 @ 000002dd25388380] Summary:

  Integrated loudness:
    I:         -21.7 LUFS
    Threshold: -31.7 LUFS

  Loudness range:
    LRA:         0.0 LU
    Threshold:   0.0 LUFS
    LRA low:     0.0 LUFS
    LRA high:    0.0 LUFS

  True peak:
    Peak:      -18.1 dBFS`;
const EBUR128_SILENT = EBUR128_TONE.replace("-21.7 LUFS", "-70.0 LUFS").replace("-18.1 dBFS", " -inf dBFS");
const SILENCE_PADDED = `[Parsed_silencedetect_0 @ 000002b9eb0f1080] silence_start: 0
[Parsed_silencedetect_0 @ 000002b9eb0f1080] silence_end: 2.000045 | silence_duration: 2.000045
[Parsed_silencedetect_0 @ 000002b9eb0f1080] silence_start: 5
[Parsed_silencedetect_0 @ 000002b9eb0f1080] silence_end: 6 | silence_duration: 1`;
const SILENCE_ALL = `[Parsed_silencedetect_0 @ 000002a2b81b1e40] silence_start: 0
[Parsed_silencedetect_0 @ 000002a2b81b1e40] silence_end: 1 | silence_duration: 1`;
const SILENCE_MIDDLE_ONLY = `[Parsed_silencedetect_0 @ 0] silence_start: 2
[Parsed_silencedetect_0 @ 0] silence_end: 3 | silence_duration: 1`;

describe("parseEbur128Summary", () => {
    it("reads integrated loudness and true peak", () => expect(parseEbur128Summary(EBUR128_TONE)).toEqual({ integratedLufs: -21.7, truePeakDbtp: -18.1 }));
    it("treats silence as -Infinity", () => expect(parseEbur128Summary(EBUR128_SILENT)).toEqual({ integratedLufs: -Infinity, truePeakDbtp: -Infinity }));
});

describe("parseEdgeSilence", () => {
    it("finds leading and trailing silence", () => expect(parseEdgeSilence(SILENCE_PADDED, 6_000_000)).toEqual({ startMicroseconds: 2_000_045, endMicroseconds: 5_000_000 }));
    it("returns null when the whole clip is silent", () => expect(parseEdgeSilence(SILENCE_ALL, 1_000_000)).toBeNull());
    it("ignores silence in the middle", () => expect(parseEdgeSilence(SILENCE_MIDDLE_ONLY, 6_000_000)).toBeNull());
    it("returns null with no silence", () => expect(parseEdgeSilence("", 6_000_000)).toBeNull());
});

const ffmpegAvailable = ffmpegAvailableSync();

describe.runIf(ffmpegAvailable)("ffmpeg analysis", () => {
    let dir = "";
    beforeAll(async () => { dir = await mkdtemp(path.join(os.tmpdir(), "analysis-test-")); });
    afterAll(async () => { await rm(dir, { recursive: true, force: true }); });

    it("measures loudness 10 LU apart for tones 10 dB apart", async () => {
        const loud = path.join(dir, "loud.wav");
        const quiet = path.join(dir, "quiet.wav");
        await makeTone(loud, { freq: 440, seconds: 3, volumeDb: -10 });
        await makeTone(quiet, { freq: 440, seconds: 3, volumeDb: -20 });
        const a = await measureLoudness(loud, 0, 3_000_000);
        const b = await measureLoudness(quiet, 0, 3_000_000);
        expect(Math.abs(a.integratedLufs - b.integratedLufs - 10)).toBeLessThanOrEqual(0.5);
        expect(a.truePeakDbtp).toBeLessThan(0);
    });

    it("detects edge silence as an absolute range", async () => {
        const padded = path.join(dir, "padded.wav");
        await makeTone(padded, { freq: 440, seconds: 3, leadingSilence: 2, trailingSilence: 1 });
        const edges = await detectEdgeSilence(padded, 0, 6_000_000);
        expect(Math.abs(edges!.startMicroseconds - 2_000_000)).toBeLessThanOrEqual(100_000);
        expect(Math.abs(edges!.endMicroseconds - 5_000_000)).toBeLessThanOrEqual(100_000);
    });

    it("detects edges within a trimmed range", async () => {
        const padded = path.join(dir, "padded2.wav");
        await makeTone(padded, { freq: 440, seconds: 3, leadingSilence: 2, trailingSilence: 1 });
        const edges = await detectEdgeSilence(padded, 1_000_000, 6_000_000);
        expect(Math.abs(edges!.startMicroseconds - 2_000_000)).toBeLessThanOrEqual(100_000);
    });

    it("probes bit depth and losslessness", async () => {
        const flac = path.join(dir, "hi.flac");
        const mp3 = path.join(dir, "lo.mp3");
        await makeTone(flac, { freq: 440, seconds: 1, codecArgs: ["-c:a", "flac", "-sample_fmt", "s32", "-bits_per_raw_sample", "24"] });
        await makeTone(mp3, { freq: 440, seconds: 1, codecArgs: ["-c:a", "libmp3lame", "-b:a", "192k"] });
        expect(await probeAudio(flac)).toMatchObject({ bitsPerSample: 24, lossless: true });
        expect(await probeAudio(mp3)).toMatchObject({ lossless: false });
    });
});
