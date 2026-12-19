export type LoudnessMeasurement = { integratedLufs: number; truePeakDbtp: number; };

const MIN_TARGET_LUFS = -16;
const MAX_TRUE_PEAK_DBTP = -1;

const roundDb = (value: number) => Math.round(value * 100) / 100 + 0; // "+ 0" turns -0 into 0

/**
 * One static gain per clip (dB) that brings every clip to a shared loudness:
 * the quietest clip's loudness, but no lower than -16 LUFS. A gain never pushes a clip's
 * true peak above -1 dBTP, so there is no clipping and no limiter. Silent clips get 0.
 */
export function computeGains(measurements: LoudnessMeasurement[]): number[] {
    const audible = measurements.filter((m) => Number.isFinite(m.integratedLufs));
    if (!audible.length) return measurements.map(() => 0);
    const target = Math.max(Math.min(...audible.map((m) => m.integratedLufs)), MIN_TARGET_LUFS);
    return measurements.map((m) => {
        if (!Number.isFinite(m.integratedLufs)) return 0;
        const headroom = Number.isFinite(m.truePeakDbtp) ? MAX_TRUE_PEAK_DBTP - m.truePeakDbtp : Infinity;
        return roundDb(Math.min(target - m.integratedLufs, headroom));
    });
}
