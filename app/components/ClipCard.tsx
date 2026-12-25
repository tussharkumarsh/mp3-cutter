"use client";

import { PointerEvent as ReactPointerEvent } from "react";
import { FileAudio, GripVertical, Pause, Play, Trash2 } from "lucide-react";
import { formatShortDuration, microsecondsToTimestamp, parseTimestampToMicroseconds } from "@/lib/timestamp";
import { MarqueeText } from "./MarqueeText";

export type Track = {
    id: string;
    file: File;
    url: string;
    duration: number;
    status: "loading" | "ready" | "unreadable";
    start: string;
    end: string;
    fadeIn: string;
    fadeOut: string;
    error?: string;
};

export type TrackField = "start" | "end" | "fadeIn" | "fadeOut";

type Props = {
    track: Track;
    index: number;
    dragging: boolean;
    cardRef: (element: HTMLElement | null) => void;
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerUp: () => void;
    onChange: (field: TrackField, value: string) => void;
    onRemove: () => void;
    previewing: boolean;
    canPreview: boolean;
    onPreview: () => void;
    cleanupOn: boolean;
};

const normalizeTimestamp = (value: string) => microsecondsToTimestamp(parseTimestampToMicroseconds(value) || 0, true, 2);

export function ClipCard({ track, index, dragging, cardRef, onPointerDown, onPointerMove, onPointerUp, onChange, onRemove, previewing, canPreview, onPreview, cleanupOn }: Props) {
    const length = (parseTimestampToMicroseconds(track.end) || 0) - (parseTimestampToMicroseconds(track.start) || 0);
    const info = track.status === "ready" ? `Full length ${formatShortDuration(track.duration)}` : track.status === "unreadable" ? "Can't read this file" : "Reading audio...";
    return (
        <article className={`track ${track.error ? "has-error" : ""} ${dragging ? "is-dragging" : ""}`} ref={cardRef} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}>
            <button className="drag-handle" aria-label="Reorder track"><GripVertical size={18} /></button>
            <span className="track-number">{String(index + 1).padStart(2, "0")}</span>
            <div className="track-file">
                <span className="file-icon"><FileAudio size={18} /></span>
                <div className="track-file-text"><strong><MarqueeText text={track.file.name} /></strong><span>{info}</span></div>
            </div>
            <div className="segment-fields">
                <label>Start<input value={track.start} onChange={(event) => onChange("start", event.target.value)} onBlur={(event) => onChange("start", normalizeTimestamp(event.target.value))} /><small>Where the clip begins</small></label>
                <span className="arrow">→</span>
                <label>End<input value={track.end} onChange={(event) => onChange("end", event.target.value)} onBlur={(event) => onChange("end", normalizeTimestamp(event.target.value))} /><small>Where the clip ends</small></label>
            </div>
            <div className="segment-fields fade-fields">
                <label>Fade in<span className="unit-input"><input inputMode="decimal" value={track.fadeIn} onChange={(event) => onChange("fadeIn", event.target.value)} aria-label="Fade in seconds" /><span>s</span></span></label>
                <label>Fade out<span className="unit-input"><input inputMode="decimal" value={track.fadeOut} onChange={(event) => onChange("fadeOut", event.target.value)} aria-label="Fade out seconds" /><span>s</span></span></label>
            </div>
            <div className="clip-footer">
                <button type="button" className="preview-button" onClick={onPreview} disabled={!canPreview} aria-pressed={previewing}>
                    {previewing ? <Pause size={15} /> : <Play size={15} />} {previewing ? "Stop" : "Preview"}
                </button>
                <div className="segment-duration"><strong>{length > 0 ? formatShortDuration(length) : "--"}</strong><span>clip length</span></div>
            </div>
            {cleanupOn && <p className="preview-hint">Cleanup is applied when joining.</p>}
            <button className="icon-button" onClick={onRemove} aria-label={`Remove ${track.file.name}`}><Trash2 size={17} /></button>
            {track.error && <p className="error">{track.error}</p>}
        </article>
    );
}
