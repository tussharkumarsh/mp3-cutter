import { describe, expect, it } from "vitest";
import { qsinFadeCurve } from "@/lib/audio/fade-curve";

describe("qsinFadeCurve", () => {
    it("rises like FFmpeg's qsin fade-in", () => {
        const curve = qsinFadeCurve("in", 65);
        expect(curve[0]).toBe(0);
        expect(curve[64]).toBeCloseTo(1, 6);
        expect(curve[32]).toBeCloseTo(Math.sin(Math.PI / 4), 6);
        expect(curve[16]).toBeCloseTo(Math.sin(Math.PI / 8), 6);
    });

    it("falls as the mirror image for a fade-out", () => {
        const fadeIn = qsinFadeCurve("in", 65);
        const fadeOut = qsinFadeCurve("out", 65);
        expect(fadeOut[0]).toBeCloseTo(1, 6);
        expect(fadeOut[64]).toBeCloseTo(0, 6);
        fadeOut.forEach((value, i) => expect(value).toBeCloseTo(fadeIn[64 - i], 6));
    });
});
