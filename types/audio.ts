export type AudioMetadata = {
    durationMicroseconds: number;
    sampleRate: number;
    channels: number;
    codec: string;
    bitrate: number | null;
    format: string;
    /** Bits per sample of the source, or 0 when unknown or not meaningful (lossy codecs). */
    bitsPerSample: number;
    /** True for lossless codecs (PCM, FLAC, ALAC, WavPack, APE). */
    lossless: boolean;
};

export type AudioSegment = {
    fileIndex: number;
    startMicroseconds: number;
    endMicroseconds: number;
};

export type OutputSettings = {
    bitrate: 128 | 192 | 256 | 320;
    sampleRate: 44100 | 48000;
    channels: 1 | 2;
    outputName: string;
};

export type OutputFormat = "mp3" | "wav" | "flac";

export type ProcessSettings = {
    format: OutputFormat;
    bitrate: 128 | 192 | 256 | 320;
    sampleRate: "original" | 44100 | 48000;
    matchVolume: boolean;
    trimSilence: boolean;
    outputName: string;
};

export type RequestedSegment = AudioSegment & { fadeInMicroseconds: number; fadeOutMicroseconds: number; };

export type PlannedSegment = RequestedSegment & { gainDb: number; };
