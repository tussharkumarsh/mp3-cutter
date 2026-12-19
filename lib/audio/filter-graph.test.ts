import { describe, expect, it } from "vitest";
import { buildFilterGraph } from "@/lib/audio/filter-graph";
import type { ResolvedOutput } from "@/lib/audio/output-format";
import type { PlannedSegment } from "@/types/audio";

const out = (o: Partial<ResolvedOutput> = {}) => ({ format: "wav", sampleRate: 44100, channels: 2, pcmBits: 16, mimeType: "audio/wav", extension: "wav", codecArgs: [], ...o }) as ResolvedOutput;
const p = (o: Partial<PlannedSegment> = {}): PlannedSegment => ({ fileIndex: 0, startMicroseconds: 0, endMicroseconds: 2_000_000, fadeInMicroseconds: 0, fadeOutMicroseconds: 0, gainDb: 0, ...o });

describe("buildFilterGraph", () => {
    it("untouched clip: trim and float only", () => {
        expect(buildFilterGraph([p()], [44100], [2], out())).toBe("[0:a]atrim=start=0:end=2,asetpts=PTS-STARTPTS,aformat=sample_fmts=flt:channel_layouts=stereo[a0];[a0]concat=n=1:v=0:a=1[out]");
    });
    it("resamples only mismatched clips", () => {
        const g = buildFilterGraph([p(), p({ fileIndex: 1 })], [44100, 48000], [2, 2], out());
        expect(g.match(/aresample/g)).toHaveLength(1);
        expect(g).toContain("[1:a]atrim=start=0:end=2,asetpts=PTS-STARTPTS,aresample=44100:resampler=soxr:precision=28");
    });
    it("duplicates mono into stereo exactly", () => {
        expect(buildFilterGraph([p()], [44100], [1], out())).toContain("pan=stereo|c0=c0|c1=c0");
    });
    it("downmixes to mono when the output is mono", () => {
        expect(buildFilterGraph([p()], [44100], [1], out({ channels: 1 }))).toContain("channel_layouts=mono");
    });
    it("adds gain then fades", () => {
        expect(buildFilterGraph([p({ gainDb: -6, fadeInMicroseconds: 500_000, fadeOutMicroseconds: 250_000 })], [44100], [2], out()))
            .toContain("volume=-6dB,afade=t=in:st=0:d=0.5:curve=qsin,afade=t=out:st=1.75:d=0.25:curve=qsin");
    });
    it("joins several clips in order", () => {
        expect(buildFilterGraph([p(), p({ fileIndex: 1 })], [44100, 44100], [2, 2], out())).toMatch(/\[a0\]\[a1\]concat=n=2:v=0:a=1\[out\]$/);
    });
});
