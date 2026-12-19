import { describe, expect, it } from "vitest";
import { planSegments } from "@/lib/audio/planning";

const r = (o = {}) => ({ fileIndex: 0, startMicroseconds: 0, endMicroseconds: 10_000_000, fadeInMicroseconds: 0, fadeOutMicroseconds: 0, ...o });

describe("planSegments", () => {
    it("narrows to detected edges", () => {
        expect(planSegments([r()], [{ startMicroseconds: 2_000_000, endMicroseconds: 9_000_000 }], null)[0]).toMatchObject({ startMicroseconds: 2_000_000, endMicroseconds: 9_000_000, gainDb: 0 });
    });
    it("scales fades down when the clip got shorter", () => {
        const [p] = planSegments([r({ fadeInMicroseconds: 2_000_000, fadeOutMicroseconds: 2_000_000 })], [{ startMicroseconds: 0, endMicroseconds: 3_000_000 }], null);
        expect(p.fadeInMicroseconds + p.fadeOutMicroseconds).toBeLessThanOrEqual(3_000_000);
        expect(p.fadeInMicroseconds).toBe(p.fadeOutMicroseconds);
    });
    it("keeps the range when edges are null (all silent or trim off)", () => {
        expect(planSegments([r()], [null], [1.5])[0]).toMatchObject({ startMicroseconds: 0, endMicroseconds: 10_000_000, gainDb: 1.5 });
    });
});
