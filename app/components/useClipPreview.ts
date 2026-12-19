"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { qsinFadeCurve } from "@/lib/audio/fade-curve";

export type PreviewClip = {
    id: string;
    url: string;
    startMicroseconds: number;
    endMicroseconds: number;
    fadeInMicroseconds: number;
    fadeOutMicroseconds: number;
};

type Playing = { id: string; audio: HTMLAudioElement; source: MediaElementAudioSourceNode; gain: GainNode; timer: number; };

/**
 * Plays one clip's trimmed range from the original file, with its fades as the same qsin curves the export uses.
 * Only one clip plays at a time; toggling the playing clip stops it.
 */
export function useClipPreview() {
    const [playingId, setPlayingId] = useState<string | null>(null);
    const contextRef = useRef<AudioContext | null>(null);
    const playingRef = useRef<Playing | null>(null);

    const stop = useCallback(() => {
        const playing = playingRef.current;
        if (!playing) return;
        playingRef.current = null;
        window.clearTimeout(playing.timer);
        playing.audio.onended = null;
        playing.audio.ontimeupdate = null;
        playing.audio.pause();
        playing.source.disconnect();
        playing.gain.disconnect();
        playing.audio.removeAttribute("src");
        playing.audio.load();
        setPlayingId(null);
    }, []);

    useEffect(() => stop, [stop]);

    const toggle = useCallback(async (clip: PreviewClip) => {
        const wasPlaying = playingRef.current?.id === clip.id;
        stop();
        if (wasPlaying) return;
        const context = contextRef.current ?? (contextRef.current = new AudioContext());
        await context.resume();
        const audio = new Audio(clip.url);
        const source = context.createMediaElementSource(audio);
        const gain = context.createGain();
        source.connect(gain).connect(context.destination);
        const start = clip.startMicroseconds / 1_000_000;
        const end = clip.endMicroseconds / 1_000_000;
        const length = end - start;
        const fadeIn = clip.fadeInMicroseconds / 1_000_000;
        const fadeOut = clip.fadeOutMicroseconds / 1_000_000;
        gain.gain.value = fadeIn > 0 ? 0 : 1;
        const playing: Playing = { id: clip.id, audio, source, gain, timer: 0 };
        playingRef.current = playing;
        setPlayingId(clip.id);
        audio.currentTime = start;
        try {
            await audio.play();
        } catch {
            if (playingRef.current === playing) stop();
            return;
        }
        if (playingRef.current !== playing) return;
        // Same qsin curves as the export. The gain is 0 from the clip's end, so nothing past
        // the end is heard even if the element runs on until the timer stops it.
        const t0 = context.currentTime;
        if (fadeIn > 0) gain.gain.setValueCurveAtTime(qsinFadeCurve("in"), t0, fadeIn);
        else gain.gain.setValueAtTime(1, t0);
        if (fadeOut > 0) {
            const fadeOutStart = Math.max(t0 + length - fadeOut, t0 + fadeIn);
            gain.gain.setValueCurveAtTime(qsinFadeCurve("out"), fadeOutStart, t0 + length - fadeOutStart);
        } else {
            gain.gain.setValueAtTime(0, t0 + length);
        }
        audio.ontimeupdate = () => { if (audio.currentTime >= end) stop(); };
        audio.onended = stop;
        playing.timer = window.setTimeout(stop, length * 1000);
    }, [stop]);

    return { playingId, toggle };
}
