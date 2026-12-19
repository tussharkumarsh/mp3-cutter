import { describe, expect, it } from "vitest";
import { computeGains } from "@/lib/audio/loudness";

describe("computeGains", () => {
    it("brings clips to max(quietest, -16)", () => {
        expect(computeGains([{ integratedLufs: -10, truePeakDbtp: -3 }, { integratedLufs: -20, truePeakDbtp: -15 }])).toEqual([-6, 4]);
        expect(computeGains([{ integratedLufs: -8, truePeakDbtp: -2 }, { integratedLufs: -12, truePeakDbtp: -4 }])).toEqual([-4, 0]);
    });
    it("caps boosts at -1 dBTP", () => {
        expect(computeGains([{ integratedLufs: -10, truePeakDbtp: -1 }, { integratedLufs: -20, truePeakDbtp: -3 }])[1]).toBe(2);
    });
    it("leaves silent clips alone", () => {
        expect(computeGains([{ integratedLufs: -Infinity, truePeakDbtp: -Infinity }, { integratedLufs: -14, truePeakDbtp: -2 }])).toEqual([0, 0]);
    });
    it("rounds to 0.01 dB", () => {
        expect(computeGains([{ integratedLufs: -10.123, truePeakDbtp: -5 }, { integratedLufs: -12.5, truePeakDbtp: -5 }])).toEqual([-2.38, 0]);
    });
});
