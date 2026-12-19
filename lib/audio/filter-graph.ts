import type { PlannedSegment } from "@/types/audio";
import type { ResolvedOutput } from "./output-format";

const seconds = (microseconds: number) => microseconds / 1_000_000;

function segmentChain(segment: PlannedSegment, sourceRate: number, sourceChannels: number, output: ResolvedOutput) {
    const length = segment.endMicroseconds - segment.startMicroseconds;
    const chain = [`atrim=start=${seconds(segment.startMicroseconds)}:end=${seconds(segment.endMicroseconds)}`, "asetpts=PTS-STARTPTS"];
    if (sourceRate !== output.sampleRate) chain.push(`aresample=${output.sampleRate}:resampler=soxr:precision=28`);
    if (output.channels === 2 && sourceChannels === 1) chain.push("pan=stereo|c0=c0|c1=c0");
    // Float is exact for 16- and 24-bit samples, so untouched audio converts back bit-for-bit.
    chain.push(`aformat=sample_fmts=flt:channel_layouts=${output.channels === 2 ? "stereo" : "mono"}`);
    if (segment.gainDb !== 0) chain.push(`volume=${segment.gainDb}dB`);
    if (segment.fadeInMicroseconds > 0) chain.push(`afade=t=in:st=0:d=${seconds(segment.fadeInMicroseconds)}:curve=qsin`);
    if (segment.fadeOutMicroseconds > 0) chain.push(`afade=t=out:st=${seconds(length - segment.fadeOutMicroseconds)}:d=${seconds(segment.fadeOutMicroseconds)}:curve=qsin`);
    return chain.join(",");
}

/** Builds the -filter_complex graph: one chain per segment, then concat into [out]. */
export function buildFilterGraph(segments: PlannedSegment[], sourceRates: number[], sourceChannels: number[], output: ResolvedOutput): string {
    const chains = segments.map((segment, index) => `[${segment.fileIndex}:a]${segmentChain(segment, sourceRates[segment.fileIndex], sourceChannels[segment.fileIndex], output)}[a${index}]`);
    const inputs = segments.map((_, index) => `[a${index}]`).join("");
    return `${chains.join(";")};${inputs}concat=n=${segments.length}:v=0:a=1[out]`;
}
