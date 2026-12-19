import { describe, expect, it } from "vitest";
import { UserError } from "@/lib/audio/errors";
import { parseProcessRequest } from "@/lib/audio/request";

const seg = (o: Record<string, unknown> = {}) => ({ fileIndex: 0, startMicroseconds: 0, endMicroseconds: 2_000_000, ...o });
const parse = (segments: unknown, settings: unknown = {}, files = 1) =>
    parseProcessRequest({ segments: JSON.stringify(segments), settings: JSON.stringify(settings) }, files);

describe("parseProcessRequest", () => {
    it("fills defaults", () => {
        const r = parse([seg()]);
        expect(r.settings).toEqual({ format: "mp3", bitrate: 320, sampleRate: "original", matchVolume: false, trimSilence: false, outputName: "audio-mix" });
        expect(r.segments[0]).toMatchObject({ fadeInMicroseconds: 0, fadeOutMicroseconds: 0 });
    });

    it("keeps valid fades and options", () => {
        const r = parse([seg({ fadeInMicroseconds: 500_000, fadeOutMicroseconds: 1_000_000 })], { format: "flac", sampleRate: 44100, matchVolume: true, trimSilence: true, outputName: "x" });
        expect(r.segments[0].fadeOutMicroseconds).toBe(1_000_000);
        expect(r.settings).toMatchObject({ format: "flac", sampleRate: 44100, matchVolume: true, trimSilence: true });
    });

    it.each([
        [[seg({ fadeInMicroseconds: -1 })]],
        [[seg({ fadeInMicroseconds: 1_500_000, fadeOutMicroseconds: 1_000_000 })]],
        [[seg({ fileIndex: 1 })]],
        [[seg({ endMicroseconds: 0 })]],
        [[]],
    ])("rejects bad segments %#", (segments) => {
        expect(() => parse(segments)).toThrow(UserError);
    });

    it.each([[{ format: "ogg" }], [{ bitrate: 200 }], [{ sampleRate: 22050 }]])("rejects bad settings %#", (settings) => {
        expect(() => parse([seg()], settings)).toThrow(UserError);
    });

    it("accepts up to 50 segments and rejects more", () => {
        expect(parse(Array.from({ length: 50 }, () => seg())).segments).toHaveLength(50);
        expect(() => parse(Array.from({ length: 51 }, () => seg()))).toThrow("You can join up to 50 clips at a time.");
    });

    it("rejects malformed JSON with a UserError", () => {
        expect(() => parseProcessRequest({ segments: "[", settings: "{}" }, 1)).toThrow(UserError);
    });
});
