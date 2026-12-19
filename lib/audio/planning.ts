import type { PlannedSegment, RequestedSegment } from "@/types/audio";

export type EdgeRange = { startMicroseconds: number; endMicroseconds: number; };

/**
 * Applies the cleanup results to the requested segments: narrows each to its detected
 * non-silent edges (null keeps the requested range), shrinks fades proportionally when they
 * no longer fit, and attaches the per-clip gain (0 when volume matching is off).
 */
export function planSegments(segments: RequestedSegment[], edges: (EdgeRange | null)[], gainsDb: number[] | null): PlannedSegment[] {
    return segments.map((segment, index) => {
        const range = edges[index] ?? segment;
        const length = range.endMicroseconds - range.startMicroseconds;
        const fadeTotal = segment.fadeInMicroseconds + segment.fadeOutMicroseconds;
        const scale = fadeTotal > length ? length / fadeTotal : 1;
        return {
            fileIndex: segment.fileIndex,
            startMicroseconds: range.startMicroseconds,
            endMicroseconds: range.endMicroseconds,
            fadeInMicroseconds: Math.floor(segment.fadeInMicroseconds * scale),
            fadeOutMicroseconds: Math.floor(segment.fadeOutMicroseconds * scale),
            gainDb: gainsDb?.[index] ?? 0,
        };
    });
}
