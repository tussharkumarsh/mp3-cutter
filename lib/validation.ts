import type { OutputFormat } from "@/types/audio";
import { parseTimestampToMicroseconds } from "./timestamp";

export function validateSegment(start: string, end: string, durationMicroseconds: number) {
    const startMicroseconds = parseTimestampToMicroseconds(start);
    const endMicroseconds = parseTimestampToMicroseconds(end);
    if (startMicroseconds === null || endMicroseconds === null) return { valid: false, error: "Use HH:MM:SS with up to 2 decimal places." };
    if (startMicroseconds < 0) return { valid: false, error: "Start time cannot be negative." };
    if (endMicroseconds <= startMicroseconds) return { valid: false, error: "End time must be after start time." };
    if (endMicroseconds > durationMicroseconds) return { valid: false, error: "End time exceeds the source duration." };
    return { valid: true, startMicroseconds, endMicroseconds };
}

type FadeResult = { valid: true; fadeInMicroseconds: number; fadeOutMicroseconds: number; } | { valid: false; error: string; };

function parseFadeSeconds(value: string): number | "negative" | null {
    const text = value.trim();
    if (!text) return 0;
    if (text.startsWith("-")) return "negative";
    if (!/^\d+(?:\.\d{1,2})?$/.test(text)) return null;
    return Math.round(Number(text) * 1_000_000);
}

/** Validates the fade fields of a clip (seconds, up to 2 decimals, empty = no fade). */
export function validateFades(fadeIn: string, fadeOut: string, clipLengthMicroseconds: number): FadeResult {
    const fadeInMicroseconds = parseFadeSeconds(fadeIn);
    const fadeOutMicroseconds = parseFadeSeconds(fadeOut);
    if (fadeInMicroseconds === "negative" || fadeOutMicroseconds === "negative") return { valid: false, error: "Fade must be 0 or more seconds." };
    if (fadeInMicroseconds === null || fadeOutMicroseconds === null) return { valid: false, error: "Fade must be a number of seconds, like 1.5." };
    if (fadeInMicroseconds + fadeOutMicroseconds > clipLengthMicroseconds) return { valid: false, error: "Fade-in and fade-out together can't be longer than the clip." };
    return { valid: true, fadeInMicroseconds, fadeOutMicroseconds };
}

export function sanitizeOutputName(name: string, extension: OutputFormat = "mp3") {
    const base = name.trim().replace(/[^a-zA-Z0-9._-]/g, "-").replace(/-+/g, "-");
    return `${(base || "audio-mix").replace(/\.(mp3|wav|flac)$/i, "")}.${extension}`;
}
