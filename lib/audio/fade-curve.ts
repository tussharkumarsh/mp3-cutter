/**
 * Gain values for FFmpeg's `afade` qsin curve (a quarter of a sine wave), sampled evenly
 * from the start of the fade to its end. Used by the in-browser preview so it sounds like the export.
 */
export function qsinFadeCurve(direction: "in" | "out", points = 128): Float32Array {
    const curve = new Float32Array(points);
    for (let i = 0; i < points; i++) {
        const progress = i / (points - 1);
        curve[i] = Math.sin((direction === "in" ? progress : 1 - progress) * Math.PI / 2);
    }
    return curve;
}
