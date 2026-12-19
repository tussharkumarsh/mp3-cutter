export type LoudnessMeasurement = { integratedLufs: number; truePeakDbtp: number; };

const MIN_TARGET_LUFS = -16;
const MAX_TRUE_PEAK_DBTP = -1;

const roundDb = (value: number) => Math.round(value * 100) / 100 + 0; // "+ 0" turns -0 into 0

/**
 * One static gain per clip (dB) that brings every clip to a shared loudness:
 * the quietest clip's loudness, but no lower than -16 LUFS. If any clip would then peak above
 * -1 dBTP, the shared target is lowered for every clip by the same amount, so the clips still
 * match and nothing clips, with no limiter. Silent clips get 0.
 */
export function computeGains(measurements: LoudnessMeasurement[]): number[] {
    const audible = measurements.filter((m) => Number.isFinite(m.integratedLufs));
    if (!audible.length) return measurements.map(() => 0);
    const target = Math.max(Math.min(...audible.map((m) => m.integratedLufs)), MIN_TARGET_LUFS);
    const headroom = (m: LoudnessMeasurement) => Number.isFinite(m.truePeakDbtp) ? MAX_TRUE_PEAK_DBTP - m.truePeakDbtp : Infinity;
    const deficit = Math.max(0, ...audible.map((m) => target - m.integratedLufs - headroom(m)));
    return measurements.map((m) => Number.isFinite(m.integratedLufs) ? roundDb(target - deficit - m.integratedLufs) : 0);
}
