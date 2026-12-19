import type { OutputFormat, ProcessSettings, RequestedSegment } from "@/types/audio";
import { UserError } from "./errors";

const FORMATS: OutputFormat[] = ["mp3", "wav", "flac"];
const BITRATES = [128, 192, 256, 320] as const;
const SAMPLE_RATES = ["original", 44100, 48000] as const;
const INVALID_SEGMENTS = "One or more selected segments are invalid.";
export const MAX_SEGMENTS = 50;
const INVALID_SETTINGS = "The output settings are invalid.";

function parseJson(value: string | undefined, fallback: string): unknown {
    try {
        return JSON.parse(value || fallback);
    } catch {
        throw new UserError("The upload could not be read. Please try again.");
    }
}

const isNonNegativeInteger = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0;

function parseSegment(raw: unknown, fileCount: number): RequestedSegment {
    if (!raw || typeof raw !== "object") throw new UserError(INVALID_SEGMENTS);
    const { fileIndex, startMicroseconds, endMicroseconds, fadeInMicroseconds = 0, fadeOutMicroseconds = 0 } = raw as Record<string, unknown>;
    if (!isNonNegativeInteger(fileIndex) || fileIndex >= fileCount) throw new UserError(INVALID_SEGMENTS);
    if (!isNonNegativeInteger(startMicroseconds) || !isNonNegativeInteger(endMicroseconds) || endMicroseconds <= startMicroseconds) throw new UserError(INVALID_SEGMENTS);
    if (!isNonNegativeInteger(fadeInMicroseconds) || !isNonNegativeInteger(fadeOutMicroseconds)) throw new UserError(INVALID_SEGMENTS);
    if (fadeInMicroseconds + fadeOutMicroseconds > endMicroseconds - startMicroseconds) throw new UserError("Fade-in and fade-out together can't be longer than the clip.");
    return { fileIndex, startMicroseconds, endMicroseconds, fadeInMicroseconds, fadeOutMicroseconds };
}

function parseSettings(raw: unknown): ProcessSettings {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new UserError(INVALID_SETTINGS);
    const { format = "mp3", bitrate = 320, sampleRate = "original", matchVolume = false, trimSilence = false, outputName = "audio-mix" } = raw as Record<string, unknown>;
    if (!FORMATS.includes(format as OutputFormat)) throw new UserError(INVALID_SETTINGS);
    if (!BITRATES.includes(bitrate as (typeof BITRATES)[number])) throw new UserError(INVALID_SETTINGS);
    if (!SAMPLE_RATES.includes(sampleRate as (typeof SAMPLE_RATES)[number])) throw new UserError(INVALID_SETTINGS);
    if (typeof matchVolume !== "boolean" || typeof trimSilence !== "boolean" || typeof outputName !== "string") throw new UserError(INVALID_SETTINGS);
    return { format: format as OutputFormat, bitrate: bitrate as ProcessSettings["bitrate"], sampleRate: sampleRate as ProcessSettings["sampleRate"], matchVolume, trimSilence, outputName };
}

/** Parses and validates the multipart text fields of a processing request. Throws UserError on bad input. */
export function parseProcessRequest(fields: Record<string, string>, fileCount: number): { segments: RequestedSegment[]; settings: ProcessSettings; } {
    const rawSegments = parseJson(fields.segments, "[]");
    if (!Array.isArray(rawSegments) || rawSegments.length === 0) throw new UserError("Add at least one audio file and segment.");
    if (rawSegments.length > MAX_SEGMENTS) throw new UserError(`You can join up to ${MAX_SEGMENTS} clips at a time.`);
    const segments = rawSegments.map((segment) => parseSegment(segment, fileCount));
    const settings = parseSettings(parseJson(fields.settings, "{}"));
    return { segments, settings };
}
