import { describe, expect, it } from "vitest";
import { microsecondsToTimestamp, parseTimestampToMicroseconds } from "./timestamp";
import { sanitizeOutputName, validateFades, validateSegment } from "./validation";

describe("timestamp precision", () => {
    it("parses supported timestamp forms as integer microseconds", () => {
        expect(parseTimestampToMicroseconds("00:00:04")).toBe(4_000_000);
        expect(parseTimestampToMicroseconds("00:00:04.5")).toBe(4_500_000);
        expect(parseTimestampToMicroseconds("4.5")).toBe(4_500_000);
        expect(parseTimestampToMicroseconds("00:00:04.123456")).toBe(4_123_456);
        expect(parseTimestampToMicroseconds("01:23:45.999999")).toBe(5_025_999_999);
        expect(parseTimestampToMicroseconds("00:01:05.1234567")).toBeNull();
    });

    it("round trips display values", () => {
        expect(microsecondsToTimestamp(83_456_789)).toBe("00:01:23.456789");
    });

    it("validates segment bounds and totals durations", () => {
        const values = [54, 15, 21, 14, 18, 5, 26];
        expect(values.reduce((sum, value) => sum + value, 0)).toBe(153);
        expect(validateSegment("00:00:10", "00:00:20", 20_000_000).valid).toBe(true);
        expect(validateSegment("00:00:20", "00:00:10", 30_000_000).valid).toBe(false);
        expect(validateSegment("00:00:10", "00:00:31", 30_000_000).valid).toBe(false);
    });
});

describe("validateFades", () => {
    it("converts seconds to microseconds", () => {
        expect(validateFades("0.5", "1", 2_000_000)).toEqual({ valid: true, fadeInMicroseconds: 500_000, fadeOutMicroseconds: 1_000_000 });
    });
    it("treats empty fields as no fade", () => {
        expect(validateFades("", "", 1_000_000)).toEqual({ valid: true, fadeInMicroseconds: 0, fadeOutMicroseconds: 0 });
    });
    it("rejects negative fades", () => {
        expect(validateFades("-1", "0", 2_000_000)).toEqual({ valid: false, error: "Fade must be 0 or more seconds." });
    });
    it("rejects fades longer than the clip", () => {
        expect(validateFades("1.5", "1", 2_000_000)).toEqual({ valid: false, error: "Fade-in and fade-out together can't be longer than the clip." });
    });
    it("rejects non-numbers", () => {
        expect(validateFades("abc", "0", 2_000_000).valid).toBe(false);
        expect(validateFades("0.123", "0", 2_000_000).valid).toBe(false);
    });
});

describe("sanitizeOutputName", () => {
    it("swaps a typed extension for the chosen format", () => {
        expect(sanitizeOutputName("x.mp3", "flac")).toBe("x.flac");
        expect(sanitizeOutputName("Party Mix.WAV", "mp3")).toBe("Party-Mix.mp3");
    });

    it("falls back to audio-mix for an empty name", () => {
        expect(sanitizeOutputName("  ", "wav")).toBe("audio-mix.wav");
    });
});
