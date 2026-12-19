import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { measureLoudness } from "@/lib/audio/analysis";
import { probeAudio } from "@/lib/audio/ffprobe";
import { decodePcm, ffmpegAvailableSync, makeTone, runFfmpeg } from "@/lib/audio/test-fixtures";
import { POST } from "./route";

let dir = "";

async function post(files: string[], segments: Array<Record<string, number>>, settings: Record<string, unknown>) {
    const form = new FormData();
    for (const file of files) form.append("files", new Blob([await readFile(file)]), path.basename(file));
    form.append("segments", JSON.stringify(segments));
    form.append("settings", JSON.stringify(settings));
    return POST(new Request("http://localhost/api/process-audio", { method: "POST", body: form }));
}

async function postAndSave(files: string[], segments: Array<Record<string, number>>, settings: Record<string, unknown>, name: string) {
    const response = await post(files, segments, settings);
    const body = Buffer.from(await response.arrayBuffer());
    if (response.status !== 200) throw new Error(`HTTP ${response.status}: ${body.toString()}`);
    const out = path.join(dir, name);
    await writeFile(out, body);
    return out;
}

const seg = (fileIndex: number, start: number, end: number, extra: Record<string, number> = {}) => ({ fileIndex, startMicroseconds: start, endMicroseconds: end, ...extra });

function rms(samples: Int16Array, from: number, to: number) {
    let sum = 0;
    for (let i = from; i < to; i++) sum += samples[i] * samples[i];
    return Math.sqrt(sum / Math.max(1, to - from));
}

const int16 = (buffer: Buffer) => new Int16Array(buffer.buffer, buffer.byteOffset, buffer.length / 2);

describe.runIf(ffmpegAvailableSync())("POST /api/process-audio", () => {
    beforeAll(async () => { dir = await mkdtemp(path.join(os.tmpdir(), "route-test-")); });
    afterAll(async () => { await rm(dir, { recursive: true, force: true }); });

    it("bit-exact WAV: untouched 16-bit audio is unchanged", async () => {
        const src = path.join(dir, "src16.wav");
        await makeTone(src, { freq: 440, seconds: 3 });
        const out = await postAndSave([src], [seg(0, 500_000, 2_500_000)], { format: "wav" }, "out16.wav");
        const expected = await decodePcm(src, "s16le", ["-ss", "0.5", "-to", "2.5"]);
        const actual = await decodePcm(out, "s16le");
        expect(actual.length).toBe(expected.length);
        expect(actual.equals(expected)).toBe(true);
    });

    it("bit-exact 24-bit FLAC: untouched 24-bit audio is unchanged", async () => {
        const src = path.join(dir, "src24.flac");
        await makeTone(src, { freq: 440, seconds: 3, codecArgs: ["-c:a", "flac", "-sample_fmt", "s32", "-bits_per_raw_sample", "24"] });
        const out = await postAndSave([src], [seg(0, 500_000, 2_500_000)], { format: "flac" }, "out24.flac");
        expect(await probeAudio(out)).toMatchObject({ bitsPerSample: 24 });
        const expected = await decodePcm(src, "s32le", ["-ss", "0.5", "-to", "2.5"]);
        const actual = await decodePcm(out, "s32le");
        expect(actual.length).toBe(expected.length);
        expect(actual.equals(expected)).toBe(true);
    });

    it("bit-exact float WAV: 32-bit float audio above 0 dBFS is not clipped", async () => {
        const src = path.join(dir, "float.wav");
        await makeTone(src, { freq: 440, seconds: 2, volumeDb: 20, codecArgs: ["-c:a", "pcm_f32le"] });
        const out = await postAndSave([src], [seg(0, 0, 2_000_000)], { format: "wav" }, "float-out.wav");
        expect((await probeAudio(out)).codec).toBe("pcm_f32le");
        const expected = await decodePcm(src, "f32le");
        const actual = await decodePcm(out, "f32le");
        expect(actual.length).toBe(expected.length);
        expect(actual.equals(expected)).toBe(true);
    });

    it("keeps 44.1 kHz for a 44.1 kHz MP3", async () => {
        const src = path.join(dir, "src441.mp3");
        await makeTone(src, { freq: 440, seconds: 2, codecArgs: ["-c:a", "libmp3lame", "-b:a", "192k"] });
        const out = await postAndSave([src], [seg(0, 0, 1_500_000)], {}, "out441.mp3");
        expect((await probeAudio(out)).sampleRate).toBe(44100);
    });

    it("fades the edges and leaves the middle untouched", async () => {
        const src = path.join(dir, "fade.wav");
        await makeTone(src, { freq: 440, seconds: 3 });
        const out = await postAndSave([src], [seg(0, 0, 3_000_000, { fadeInMicroseconds: 500_000, fadeOutMicroseconds: 500_000 })], { format: "wav" }, "fade-out.wav");
        const outBytes = await decodePcm(out, "s16le");
        const srcBytes = await decodePcm(src, "s16le");
        const samples = int16(outBytes);
        const frame = 2; // stereo
        const at = (seconds: number) => Math.round(seconds * 44100) * frame;
        const middle = rms(samples, at(1), at(2));
        // qsin rises slowly: the first and last millisecond are near silent, the first 10 ms still quiet.
        expect(rms(samples, 0, at(0.001))).toBeLessThan(middle * 0.01);
        expect(rms(samples, samples.length - at(0.001), samples.length)).toBeLessThan(middle * 0.01);
        expect(rms(samples, 0, at(0.01))).toBeLessThan(middle * 0.03);
        expect(rms(samples, samples.length - at(0.01), samples.length)).toBeLessThan(middle * 0.03);
        expect(outBytes.subarray(at(1) * 2, at(2) * 2).equals(srcBytes.subarray(at(1) * 2, at(2) * 2))).toBe(true);
    });

    it("match volume brings clips within 1 LU without exceeding -1 dBTP", async () => {
        const loud = path.join(dir, "loud.wav");
        const quiet = path.join(dir, "quiet.wav");
        await makeTone(loud, { freq: 440, seconds: 3, volumeDb: 8 });
        await makeTone(quiet, { freq: 550, seconds: 3, volumeDb: -2 });
        const out = await postAndSave([loud, quiet], [seg(0, 0, 3_000_000), seg(1, 0, 3_000_000)], { format: "wav", matchVolume: true }, "matched.wav");
        const first = await measureLoudness(out, 0, 3_000_000);
        const second = await measureLoudness(out, 3_000_000, 6_000_000);
        expect(Math.abs(first.integratedLufs - second.integratedLufs)).toBeLessThanOrEqual(1);
        expect(Math.max(first.truePeakDbtp, second.truePeakDbtp)).toBeLessThanOrEqual(-1 + 0.1);
    });

    it("trim silence starts within 0.1 s of the first sound", async () => {
        const src = path.join(dir, "padded.wav");
        await makeTone(src, { freq: 440, seconds: 3, leadingSilence: 2, trailingSilence: 1 });
        const out = await postAndSave([src], [seg(0, 0, 6_000_000)], { format: "wav", trimSilence: true }, "trimmed.wav");
        const samples = int16(await decodePcm(out, "s16le"));
        const threshold = 32768 * 10 ** (-50 / 20);
        const first = samples.findIndex((value) => Math.abs(value) > threshold);
        expect(first / 2 / 44100).toBeLessThanOrEqual(0.1);
        expect(Math.abs(samples.length / 2 / 44100 - 3)).toBeLessThanOrEqual(0.1);
    });

    it("keeps a silent clip unchanged with both cleanup options on", async () => {
        const src = path.join(dir, "silent.wav");
        await makeTone(src, { freq: 440, seconds: 2, volumeDb: -150 });
        const out = await postAndSave([src], [seg(0, 0, 2_000_000)], { format: "wav", trimSilence: true, matchVolume: true }, "silent-out.wav");
        expect(Math.abs((await probeAudio(out)).durationMicroseconds - 2_000_000)).toBeLessThanOrEqual(50_000);
    });

    it("fades out at the real end when the MP3 is shorter than its probed length", async () => {
        // A VBR MP3 without a length header whose quiet start makes ffprobe (and browsers) over-estimate its length.
        const src = path.join(dir, "overestimated.mp3");
        await runFfmpeg(["-f", "lavfi", "-i", "sine=frequency=440:duration=6:sample_rate=44100", "-f", "lavfi", "-i", "anoisesrc=d=4:c=white:a=0.3:r=44100",
            "-filter_complex", "[0][1]concat=n=2:v=0:a=1,aformat=channel_layouts=stereo", "-c:a", "libmp3lame", "-q:a", "0", "-write_xing", "0", src]);
        const probed = (await probeAudio(src)).durationMicroseconds;
        const out = await postAndSave([src], [seg(0, 0, probed, { fadeOutMicroseconds: 2_000_000 })], { format: "wav" }, "overestimated.wav");
        const pcm = int16(await decodePcm(out, "s16le", []));
        const frames = pcm.length / 2;
        const loud = rms(pcm, Math.round(7 * 44100) * 2, Math.round(7.5 * 44100) * 2);
        expect(rms(pcm, (frames - 441) * 2, frames * 2)).toBeLessThan(loud * 0.05);
    });

    it("downmixes a 5.1 source to stereo", async () => {
        const src = path.join(dir, "surround.flac");
        await makeTone(src, { freq: 440, seconds: 2, channels: 6, codecArgs: ["-c:a", "flac"] });
        const out = await postAndSave([src], [seg(0, 0, 1_000_000)], { format: "wav" }, "surround-out.wav");
        expect((await probeAudio(out)).channels).toBe(2);
    });

    it("sends per-format headers", async () => {
        const src = path.join(dir, "head.wav");
        await makeTone(src, { freq: 440, seconds: 1 });
        const response = await post([src], [seg(0, 0, 500_000)], { format: "flac", outputName: "x" });
        await response.arrayBuffer();
        expect(response.headers.get("content-type")).toBe("audio/flac");
        expect(response.headers.get("content-disposition")).toBe('attachment; filename="x.flac"');
    });

    it("deletes the temp folder after the response has streamed", async () => {
        const src = path.join(dir, "cleanup.wav");
        await makeTone(src, { freq: 440, seconds: 1 });
        const before = new Set((await readdir(os.tmpdir())).filter((name) => name.startsWith("precision-audio-")));
        const response = await post([src], [seg(0, 0, 500_000)], { format: "wav" });
        await response.arrayBuffer();
        const leftover = async () => (await readdir(os.tmpdir())).filter((name) => name.startsWith("precision-audio-") && !before.has(name));
        for (let i = 0; i < 20 && (await leftover()).length; i++) await new Promise((resolve) => setTimeout(resolve, 50));
        expect(await leftover()).toEqual([]);
    });
});
