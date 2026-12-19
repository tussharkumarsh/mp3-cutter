# Lightweight audio editor with original-quality output — design

Date: 2026-12-19 · Status: approved by the project owner in conversation

## Intent

Turn Audio Mix Maker into a lightweight, Audacity-style editor for making song mixes:
cut and join songs, fade clips in and out, and do basic cleanup. The overriding rule
is that the downloaded audio must sound like the originals: music, tone and detail
unchanged. Users are people making mixes (events, parties, videos) who will notice
any dull or degraded sound.

## Goals

- **Fade-in / fade-out per clip.** Each clip card gets two fields in seconds
  (default 0 = no fade).
- **Preview per clip.** A "Preview" button on each card plays only the trimmed range,
  with its fades, before joining. It is played in the browser from the original file.
- **Basic cleanup, both off by default:**
  - **Match volume:** bring each clip to the same loudness so no song is noticeably
    louder or quieter than the others.
  - **Trim silence:** remove silence at the start and end of each clip.
- **Output format choice:** MP3 320 kbps (default, smallest), WAV (exactly original
  quality), FLAC (original quality, smaller than WAV). The UI says in one line which
  formats keep the original quality exactly.
- **Quality rules:**
  - Keep each song's own sample rate and bit depth. Resample only when clips with
    different sample rates are joined, and then with the best resampler (soxr).
  - Where a clip has no fade or cleanup, its audio is not changed at all.

## Non-goals

- Noise removal, EQ, compression, or any effect that changes tone. Noise removal was
  considered and dropped because it alters the music, against the "original sound" rule.
- Waveform display with drag-to-cut (Audacity's signature feature): beyond this request.
- Crossfades between clips, multi-track mixing, undo history.
- Lossless MP3 frame-copy cutting (no re-encode). It cannot apply fades and is only
  accurate to about 26 ms.

## Anti-goals (a failure even if it works)

- Any audible change to a clip the user did not fade or clean up.
- Clipping or distortion introduced by volume matching.
- Downsampling, bit-depth reduction or mono/stereo changes the user did not ask for.
- Hiding that MP3 output is lossy.

## Constraints

- Processing stays in the existing Next.js route `POST /api/process-audio`, using
  FFmpeg/FFprobe (`lib/audio/*`). Same 200 MB per-file limit and 300 s max duration.
- MP3 is lossy: an MP3 download is always re-encoded once. Only WAV and FLAC
  downloads can be bit-exact.
- Fades and volume matching change samples by definition. "Original" applies to the
  regions with no fade and no cleanup.
- The Docker image uses Debian's ffmpeg, which includes libsoxr; the Windows dev
  machine has the Gyan full build (soxr and libmp3lame confirmed).

## Findings in today's pipeline (what degrades quality now)

From `lib/audio/processor.ts` and `app/page.tsx`:

1. Output is always re-encoded to MP3.
2. The default sample rate is 48 kHz, while most MP3s are 44.1 kHz, so every typical
   song is resampled (with the default resampler).
3. Audio is forced to `s16` stereo, so 24-bit WAV/FLAC sources lose bit depth.

All three are fixed by this design.

## Approaches considered

1. **Server-side FFmpeg filter graph (chosen).** Extend the existing pipeline with
   `afade`, gain from a loudness measurement pass, and silence trimming, and pick the
   encoder by format. It builds on what already works and keeps one processing path.
   The trade-off is that cleanup is not audible in the browser preview.
2. **Client-side processing (Web Audio + an in-browser encoder).** Instant previews
   with everything applied, and no upload. Rejected: browsers decode to 32-bit float
   at the context's sample rate (resampling), large files strain memory, and quality
   control is much weaker than FFmpeg's.
3. **Loudness normalisation with `loudnorm`.** Rejected for volume matching: in its
   default dynamic mode it compresses dynamics and resamples internally to 192 kHz,
   which changes the sound. A single static gain per clip changes only volume.

## Design decisions

### Request contract

Each segment gains `fadeInMicroseconds` and `fadeOutMicroseconds` (integers ≥ 0,
together not longer than the segment). Settings change to:

- `format`: `"mp3" | "wav" | "flac"` (default `"mp3"`)
- `bitrate`: MP3 only (default 320)
- `sampleRate`: `"original"` (default) or 44100 / 48000
- `matchVolume`: boolean (default false)
- `trimSilence`: boolean (default false)
- `outputName`

The old `channels` setting is removed; channel layout is automatic (see below).

### Processing rules

- **Sample rate:** with `"original"`, use the sources' rate if they all share one.
  Otherwise use the highest rate among them and resample the others with
  `aresample=resampler=soxr` (high precision). Never resample a clip already at the
  output rate.
- **Bit depth (WAV/FLAC):** 24-bit if any source is above 16-bit (or is a lossy
  source decoded to float); otherwise 16-bit. Process in float internally. Do not
  dither, so untouched 16-bit regions convert back bit-exactly.
- **Channels:** stereo if any clip is stereo (mono clips are copied to both channels
  unchanged); mono if all clips are mono.
- **Fades:** `afade` in and out within each clip's trimmed range, using a gentle curve
  (`qsin` or `tri`; the builder's call after listening).
- **Match volume:** first measure each clip's integrated loudness over its trimmed
  range (`ebur128`, with true peak). Then apply one static gain per clip toward a
  common target: the quietest clip's loudness, but no lower than −16 LUFS. Cap each
  gain so the clip's true peak stays at or below −1 dBTP. That means no limiter, no
  compression, and no clipping.
- **Trim silence:** detect leading and trailing silence within each trimmed range
  (`silencedetect`, about −50 dB, at least 0.3 s), then narrow the range before the
  fades are applied. Never remove silence in the middle of a clip.
- **Encoders:** MP3 uses `libmp3lame` at CBR with the chosen bitrate, at the output
  sample rate (44.1 or 48 kHz). WAV uses PCM s16le or s24le. FLAC uses compression
  level 8. Response `Content-Type`s are `audio/mpeg`, `audio/wav` and `audio/flac`,
  and the file extension follows the format.

### UI

```
┌ 01  song.mp3                                  🗑 ┐
│ START 00:00:01.00  →  END 00:00:03.50           │
│ FADE IN [ 0.0 ] s      FADE OUT [ 2.0 ] s       │
│ ▶ Preview          clip length 00:02.500        │
└──────────────────────────────────────────────────┘

Output:  (•) MP3 320 kbps   ( ) WAV   ( ) FLAC
         WAV and FLAC keep the original quality exactly. MP3 is smaller but lossy.
Cleanup: [ ] Match volume across clips   [ ] Trim silence at clip edges
Advanced: bitrate (MP3) · sample rate (Original — recommended)
```

- Fade fields are validated client-side (≥ 0, fade-in + fade-out ≤ clip length).
- Preview uses an `<audio>` element on the original file plus a Web Audio gain ramp
  for the fades. It stops at the clip end, and only one clip previews at a time.
  Cleanup is not previewed; the preview shows "cleanup is applied when joining" when
  cleanup is on.
- The result section's file name and download extension follow the chosen format.

## Verification the builder must include

- **Bit-exact:** a 16-bit and a 24-bit WAV/FLAC source with no fade and no cleanup,
  output as WAV/FLAC at the original rate, decode to identical samples to the
  trimmed source.
- **No surprise resampling:** a 44.1 kHz MP3 source with `"original"` produces
  44.1 kHz output.
- **Fades:** the first and last samples of a faded clip are near silent, and the
  middle is unchanged.
- **Match volume:** clips at, say, −10 and −20 LUFS come out within 1 LU of each
  other, and no output true peak exceeds −1 dBTP.
- **Trim silence:** a clip with 2 s of leading silence starts within 0.1 s of the
  first sound.
- **Regressions:** the existing browser flow (upload, trim, reorder, join, download)
  still passes, and the clip order is still correct.

## Left to the builder

- Exact fade curve, silence threshold and minimum duration, within the ranges above.
- How the loudness and silence measurement passes are run (separate FFmpeg runs per
  clip, or combined), as long as total processing stays within the 300 s limit for
  the max file sizes.
- Component structure in `app/page.tsx` (it is large; extracting the clip card is fine).
