# Fades, Cleanup and Original-Quality Output Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add per-clip fades and preview, optional volume matching and edge-silence trimming, and MP3/WAV/FLAC output that keeps each source's sample rate and bit depth, so untouched audio comes out bit-exact in WAV/FLAC.

**Architecture:** The server pipeline is split into small modules:

- pure planning: request parsing, output-format resolution, loudness gains and the filter graph
- an analysis module that runs FFmpeg measurement passes
- the existing processor and route, rewired to use these

The browser gets fade fields, a Web Audio preview, and format/cleanup controls. A committed headless-Chrome script re-runs the full browser flow.

**Tech Stack:** Next.js 16.3 (App Router, Node runtime), React 19, TypeScript, Vitest 4, FFmpeg/FFprobe (libmp3lame, libsoxr), Chrome DevTools Protocol via Node 22's global `WebSocket`.

**Spec:** `docs/superpowers/specs/2026-12-19-audio-editor-quality-design.md`

## Global Constraints

- Defaults: format `"mp3"`, bitrate `320`, sampleRate `"original"`, matchVolume `false`, trimSilence `false`, fades `0`.
- Resample only when a clip's rate differs from the output rate, with `aresample=<rate>:resampler=soxr:precision=28`.
- WAV/FLAC use 24-bit if any used source has more than 16 bits or is lossy; otherwise 16-bit. No dither anywhere.
- Process every segment as `flt` (32-bit float) internally. This is exact for 16- and 24-bit integer samples.
- A clip with zero fades and no cleanup gets no `volume` or `afade` filter.
- Volume matching uses target = max(quietest integrated loudness, −16 LUFS), one static gain per clip, and gain ≤ (−1 − truePeak) dB. No `loudnorm`.
- Silence detection uses `silencedetect=noise=-50dB:d=0.3`, at clip edges only.
- Fade curve: `qsin`.
- FLAC uses `-compression_level 8`. MP3 uses `libmp3lame` CBR `-b:a <bitrate>k`.
- MIME types `audio/mpeg`, `audio/wav`, `audio/flac`; extensions `mp3`, `wav`, `flac`.
- Max 200 MB per file, `maxDuration = 300`. User-facing errors stay plain (no paths or ffmpeg output), and missing ffmpeg returns 503 (already implemented).
- FFmpeg-backed tests run with `FFMPEG_PATH`/`FFPROBE_PATH` set, or ffmpeg on `PATH`. They are skipped (reported as skipped) when unavailable.

## Review Focus

1. **Fades longer than the clip after silence trimming:** a 2 s + 2 s fade on a clip trimmed to 3 s scales both fades down proportionally, with no error. Test owned by Task 3.
2. **Sources at rates MP3 can't store (96 kHz FLAC, 22.05 kHz):** MP3 output uses 48000 when the rate is a multiple of 48000, else 44100. WAV/FLAC keep the source rate. Test owned by Task 2.
3. **A 5.1 or other multi-channel source:** downmixed to stereo, and the join succeeds. Test owned by Task 5.
4. **Large lossless output (a 50-min, 24-bit WAV is about 860 MB):** the response streams from disk instead of buffering, and the temp folder is deleted after the stream ends. Test owned by Task 5.
5. **A clip that is silent throughout, with both cleanup options on:** it is kept unchanged, gets no `-Infinity` gain, and causes no crash. Tests owned by Tasks 3, 4 and 5.

---

## File Structure

| File | Responsibility |
|---|---|
| `vitest.config.ts` (create) | `@/` path alias for tests |
| `types/audio.ts` (modify) | shared types; `ProcessSettings` replaces `OutputSettings` in Task 5 |
| `lib/audio/errors.ts` (create) | `UserError`, moved out of the route |
| `lib/audio/request.ts` (create) | parse and validate the multipart fields into typed segments and settings |
| `lib/audio/output-format.ts` (create) | choose rate, channels, bit depth, codec args, MIME and extension |
| `lib/audio/loudness.ts` (create) | pure gain computation for volume matching |
| `lib/audio/planning.ts` (create) | pure: narrow edges, clamp fades, attach gains → `PlannedSegment[]` |
| `lib/audio/filter-graph.ts` (create) | pure: build the `-filter_complex` string |
| `lib/audio/analysis.ts` (create) | FFmpeg passes: loudness (`ebur128`) and edge silence (`silencedetect`), plus their log parsers |
| `lib/audio/ffprobe.ts` (modify) | also return `bitsPerSample` and `lossless` |
| `lib/audio/processor.ts` (modify) | run FFmpeg with the graph and codec args |
| `lib/audio/test-fixtures.ts` (create) | test helpers to generate tones and decode PCM |
| `app/api/process-audio/route.ts` (modify) | orchestrate; stream the response; per-format headers |
| `lib/validation.ts` (modify) | `validateFades`, `sanitizeOutputName(name, extension)` |
| `app/components/ClipCard.tsx` (create) | one clip card: trim fields, fade fields, preview button |
| `app/components/useClipPreview.ts` (create) | Web Audio preview with fade ramps |
| `app/page.tsx` (modify) | state, format and cleanup controls, request building |
| `scripts/e2e/browser-flow.mjs` (create) | headless-Chrome regression of the full flow |

---

### Task 1: Types, errors, test alias and request parsing

**Files:**
- Create: `vitest.config.ts`, `lib/audio/errors.ts`, `lib/audio/request.ts`, `lib/audio/request.test.ts`
- Modify: `types/audio.ts`, `lib/audio/ffprobe.ts` (return `bitsPerSample` = `bits_per_raw_sample || bits_per_sample || 0`, and `lossless` = codec is `pcm_*`, `flac`, `alac`, `wavpack` or `ape`; add those two fields to `-show_entries`), `app/api/process-audio/route.ts` (import `UserError` from `lib/audio/errors.ts`; no behaviour change)

**Interfaces:**
- Produces, in `types/audio.ts` (additive; `OutputSettings` stays until Task 5):

```ts
export type OutputFormat = "mp3" | "wav" | "flac";
export type ProcessSettings = {
    format: OutputFormat;
    bitrate: 128 | 192 | 256 | 320;
    sampleRate: "original" | 44100 | 48000;
    matchVolume: boolean;
    trimSilence: boolean;
    outputName: string;
};
export type RequestedSegment = AudioSegment & { fadeInMicroseconds: number; fadeOutMicroseconds: number };
export type PlannedSegment = RequestedSegment & { gainDb: number };
// AudioMetadata gains: bitsPerSample: number; lossless: boolean;  (probeAudio fills them in this task)
```

- Produces: `class UserError extends Error {}` in `lib/audio/errors.ts`.
- Produces: `parseProcessRequest(fields: Record<string, string>, fileCount: number): { segments: RequestedSegment[]; settings: ProcessSettings }` in `lib/audio/request.ts`. It throws `UserError` on invalid input.

- [ ] **Step 1: Create `vitest.config.ts`** with `resolve.alias` mapping `@` to the repo root (`fileURLToPath(new URL("./", import.meta.url))`) and `test.environment = "node"`.

- [ ] **Step 2: Write failing tests in `lib/audio/request.test.ts`**

```ts
const seg = (o = {}) => ({ fileIndex: 0, startMicroseconds: 0, endMicroseconds: 2_000_000, ...o });
const parse = (segments: unknown, settings: unknown = {}, files = 1) =>
    parseProcessRequest({ segments: JSON.stringify(segments), settings: JSON.stringify(settings) }, files);

it("fills defaults", () => {
    const r = parse([seg()]);
    expect(r.settings).toEqual({ format: "mp3", bitrate: 320, sampleRate: "original", matchVolume: false, trimSilence: false, outputName: "audio-mix" });
    expect(r.segments[0]).toMatchObject({ fadeInMicroseconds: 0, fadeOutMicroseconds: 0 });
});
it("keeps valid fades and options", () => {
    const r = parse([seg({ fadeInMicroseconds: 500_000, fadeOutMicroseconds: 1_000_000 })], { format: "flac", sampleRate: 44100, matchVolume: true, trimSilence: true, outputName: "x" });
    expect(r.segments[0].fadeOutMicroseconds).toBe(1_000_000);
    expect(r.settings).toMatchObject({ format: "flac", sampleRate: 44100, matchVolume: true, trimSilence: true });
});
it.each([
    [[seg({ fadeInMicroseconds: -1 })]],
    [[seg({ fadeInMicroseconds: 1_500_000, fadeOutMicroseconds: 1_000_000 })]], // fades longer than the clip
    [[seg({ fileIndex: 1 })]],                                                   // no such file
    [[seg({ endMicroseconds: 0 })]],
    [[]],
])("rejects bad segments %#", (segments) => { expect(() => parse(segments)).toThrow(UserError); });
it.each([[{ format: "ogg" }], [{ bitrate: 200 }], [{ sampleRate: 22050 }]])("rejects bad settings %#", (settings) => {
    expect(() => parse([seg()], settings)).toThrow(UserError);
});
it("rejects malformed JSON with a UserError", () => {
    expect(() => parseProcessRequest({ segments: "[", settings: "{}" }, 1)).toThrow(UserError);
});
```

- [ ] **Step 3: Run** `npx vitest run lib/audio/request.test.ts`. Expected: FAIL (module not found).
- [ ] **Step 4: Implement** `errors.ts`, the types, and `parseProcessRequest`. All integers are checked with `Number.isInteger`. Messages are plain English, for example "One or more selected segments are invalid." The duration-vs-source check stays in the route, because it needs probe data.
- [ ] **Step 5: Run** `npx vitest run && npx tsc --noEmit && npx eslint`. Expected: all pass.
- [ ] **Step 6: Commit** with message `Add request parsing and types for fades, formats and cleanup`.

---

### Task 2: Output format resolution

**Files:**
- Create: `lib/audio/output-format.ts`, `lib/audio/output-format.test.ts`

**Interfaces:**
- Consumes: `ProcessSettings`, `AudioMetadata` (with `bitsPerSample`, `lossless`) from Task 1.
- Produces:

```ts
export type ResolvedOutput = {
    format: OutputFormat; sampleRate: number; channels: 1 | 2; pcmBits: 16 | 24;
    mimeType: "audio/mpeg" | "audio/wav" | "audio/flac"; extension: OutputFormat; codecArgs: string[];
};
export function resolveOutput(sources: AudioMetadata[], settings: ProcessSettings): ResolvedOutput;
```

`sources` holds only the files actually used by segments (the caller filters them).

- [ ] **Step 1: Write failing tests**

```ts
const src = (o: Partial<AudioMetadata> = {}): AudioMetadata => ({ durationMicroseconds: 1, sampleRate: 44100, channels: 2, codec: "mp3", bitrate: 320000, format: "mp3", bitsPerSample: 0, lossless: false, ...o });
const s = (o: Partial<ProcessSettings> = {}): ProcessSettings => ({ format: "mp3", bitrate: 320, sampleRate: "original", matchVolume: false, trimSilence: false, outputName: "a", ...o });

it("keeps a shared source rate", () => expect(resolveOutput([src(), src()], s()).sampleRate).toBe(44100));
it("uses the highest rate when sources differ", () => expect(resolveOutput([src(), src({ sampleRate: 48000 })], s()).sampleRate).toBe(48000));
it("honours an explicit rate", () => expect(resolveOutput([src()], s({ sampleRate: 48000 })).sampleRate).toBe(48000));
it("maps MP3-illegal rates", () => {
    expect(resolveOutput([src({ sampleRate: 96000, codec: "flac", lossless: true, bitsPerSample: 24 })], s()).sampleRate).toBe(48000);
    expect(resolveOutput([src({ sampleRate: 22050 })], s()).sampleRate).toBe(44100);
    expect(resolveOutput([src({ sampleRate: 96000, lossless: true, bitsPerSample: 24 })], s({ format: "flac" })).sampleRate).toBe(96000);
});
it("chooses channels", () => {
    expect(resolveOutput([src({ channels: 1 }), src({ channels: 1 })], s()).channels).toBe(1);
    expect(resolveOutput([src({ channels: 1 }), src({ channels: 6 })], s()).channels).toBe(2);
});
it("chooses bit depth", () => {
    expect(resolveOutput([src({ codec: "pcm_s16le", lossless: true, bitsPerSample: 16 })], s({ format: "wav" })).pcmBits).toBe(16);
    expect(resolveOutput([src({ codec: "flac", lossless: true, bitsPerSample: 24 })], s({ format: "wav" })).pcmBits).toBe(24);
    expect(resolveOutput([src()], s({ format: "wav" })).pcmBits).toBe(24); // lossy source
});
it("builds codec args", () => {
    expect(resolveOutput([src()], s()).codecArgs).toEqual(["-c:a", "libmp3lame", "-b:a", "320k"]);
    expect(resolveOutput([src({ lossless: true, bitsPerSample: 16 })], s({ format: "wav" })).codecArgs).toEqual(["-c:a", "pcm_s16le"]);
    expect(resolveOutput([src({ lossless: true, bitsPerSample: 24 })], s({ format: "flac" })).codecArgs).toEqual(["-c:a", "flac", "-sample_fmt", "s32", "-bits_per_raw_sample", "24", "-compression_level", "8"]);
    expect(resolveOutput([src()], s({ format: "flac" })).mimeType).toBe("audio/flac");
});
```

- [ ] **Step 2: Run** `npx vitest run lib/audio/output-format.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `resolveOutput`. 16-bit FLAC args: `["-c:a","flac","-sample_fmt","s16","-compression_level","8"]`. 24-bit WAV: `["-c:a","pcm_s24le"]`.
- [ ] **Step 4: Run** `npx vitest run`. Expected: PASS.
- [ ] **Step 5: Commit** with message `Resolve output format, rate, channels and bit depth from sources`.

---

### Task 3: Pure planning: loudness gains, fades, filter graph

**Files:**
- Create: `lib/audio/loudness.ts`, `lib/audio/planning.ts`, `lib/audio/filter-graph.ts`, and a `.test.ts` beside each

**Interfaces:**
- Consumes: `RequestedSegment`, `PlannedSegment` (Task 1), `ResolvedOutput` (Task 2).
- Produces:

```ts
// loudness.ts
export type LoudnessMeasurement = { integratedLufs: number; truePeakDbtp: number }; // -Infinity when silent
export function computeGains(measurements: LoudnessMeasurement[]): number[]; // dB per clip, 0 for silent clips
// planning.ts
export type EdgeRange = { startMicroseconds: number; endMicroseconds: number };
export function planSegments(segments: RequestedSegment[], edges: (EdgeRange | null)[], gainsDb: number[] | null): PlannedSegment[];
// filter-graph.ts
export function buildFilterGraph(segments: PlannedSegment[], sourceRates: number[], sourceChannels: number[], output: ResolvedOutput): string;
```

- [ ] **Step 1: Write failing tests**

```ts
// loudness.test.ts
it("brings clips to max(quietest, -16)", () => {
    expect(computeGains([{ integratedLufs: -10, truePeakDbtp: -3 }, { integratedLufs: -20, truePeakDbtp: -15 }])).toEqual([-6, 4]);
    expect(computeGains([{ integratedLufs: -8, truePeakDbtp: -2 }, { integratedLufs: -12, truePeakDbtp: -4 }])).toEqual([-4, 0]);
});
it("caps boosts at -1 dBTP", () => expect(computeGains([{ integratedLufs: -10, truePeakDbtp: -1 }, { integratedLufs: -20, truePeakDbtp: -3 }])[1]).toBe(2));
it("leaves silent clips alone", () => expect(computeGains([{ integratedLufs: -Infinity, truePeakDbtp: -Infinity }, { integratedLufs: -14, truePeakDbtp: -2 }])).toEqual([0, 0]));

// planning.test.ts
const r = (o = {}) => ({ fileIndex: 0, startMicroseconds: 0, endMicroseconds: 10_000_000, fadeInMicroseconds: 0, fadeOutMicroseconds: 0, ...o });
it("narrows to detected edges", () => expect(planSegments([r()], [{ startMicroseconds: 2_000_000, endMicroseconds: 9_000_000 }], null)[0]).toMatchObject({ startMicroseconds: 2_000_000, endMicroseconds: 9_000_000, gainDb: 0 }));
it("scales fades down when the clip got shorter", () => {
    const [p] = planSegments([r({ fadeInMicroseconds: 2_000_000, fadeOutMicroseconds: 2_000_000 })], [{ startMicroseconds: 0, endMicroseconds: 3_000_000 }], null);
    expect(p.fadeInMicroseconds + p.fadeOutMicroseconds).toBeLessThanOrEqual(3_000_000);
    expect(p.fadeInMicroseconds).toBe(p.fadeOutMicroseconds);
});
it("keeps the range when edges are null (all silent or trim off)", () => expect(planSegments([r()], [null], [1.5])[0]).toMatchObject({ endMicroseconds: 10_000_000, gainDb: 1.5 }));

// filter-graph.test.ts
const out = (o = {}) => ({ format: "wav", sampleRate: 44100, channels: 2, pcmBits: 16, mimeType: "audio/wav", extension: "wav", codecArgs: [], ...o }) as ResolvedOutput;
const p = (o = {}) => ({ ...r(), endMicroseconds: 2_000_000, gainDb: 0, ...o });
it("untouched clip: trim and float only", () => {
    expect(buildFilterGraph([p()], [44100], [2], out())).toBe("[0:a]atrim=start=0:end=2,asetpts=PTS-STARTPTS,aformat=sample_fmts=flt:channel_layouts=stereo[a0];[a0]concat=n=1:v=0:a=1[out]");
});
it("resamples only mismatched clips", () => {
    const g = buildFilterGraph([p(), p({ fileIndex: 1 })], [44100, 48000], [2, 2], out());
    expect(g.match(/aresample/g)).toHaveLength(1);
    expect(g).toContain("[1:a]atrim=start=0:end=2,asetpts=PTS-STARTPTS,aresample=44100:resampler=soxr:precision=28");
});
it("duplicates mono into stereo exactly", () => expect(buildFilterGraph([p()], [44100], [1], out())).toContain("pan=stereo|c0=c0|c1=c0"));
it("adds gain then fades", () => {
    expect(buildFilterGraph([p({ gainDb: -6, fadeInMicroseconds: 500_000, fadeOutMicroseconds: 250_000 })], [44100], [2], out()))
        .toContain("volume=-6dB,afade=t=in:st=0:d=0.5:curve=qsin,afade=t=out:st=1.75:d=0.25:curve=qsin");
});
```

- [ ] **Step 2: Run** `npx vitest run lib/audio`. Expected: FAIL.
- [ ] **Step 3: Implement** the three modules. In `computeGains`, round gains to 0.01 dB. For a multi-channel source with more than 2 channels and `channels: 2` output, use `aformat=...:channel_layouts=stereo` (the default downmix). For `channels: 1` output, use `channel_layouts=mono`. Order within a segment: `atrim, asetpts, [aresample], [pan], aformat(flt, layout), [volume], [afade in], [afade out]`.
- [ ] **Step 4: Run** `npx vitest run`. Expected: PASS.
- [ ] **Step 5: Commit** with message `Add pure planning: loudness gains, fade clamping and filter graph`.

---

### Task 4: FFmpeg analysis passes and richer probe

**Files:**
- Create: `lib/audio/analysis.ts`, `lib/audio/analysis.test.ts`, `lib/audio/test-fixtures.ts`
- Test only: `lib/audio/ffprobe.ts` (fields added in Task 1)

**Interfaces:**
- Consumes: `ffmpegPath`, `ffprobePath`, `isBinaryAvailable` from `lib/audio/binaries.ts`; `LoudnessMeasurement`, `EdgeRange` (Task 3).
- Produces:

```ts
export function parseEbur128Summary(stderr: string): LoudnessMeasurement;                    // reads "I: x LUFS" and the true peak "Peak: y dBFS"; "-inf" → -Infinity
export function parseEdgeSilence(stderr: string, lengthMicroseconds: number): EdgeRange | null; // relative to the clip; null if no edge silence or all silent
export function measureLoudness(path: string, startUs: number, endUs: number): Promise<LoudnessMeasurement>;   // ebur128=peak=true
export function detectEdgeSilence(path: string, startUs: number, endUs: number): Promise<EdgeRange | null>;      // absolute range
// test-fixtures.ts
export function makeTone(path: string, o: { freq: number; seconds: number; sampleRate?: number; channels?: number; volumeDb?: number; codecArgs?: string[]; leadingSilence?: number; trailingSilence?: number }): Promise<void>;
export function decodePcm(path: string, fmt: "s16le" | "s32le" | "f32le", extraArgs?: string[]): Promise<Buffer>;

```

- [ ] **Step 1: Write failing tests.** The parser tests use real captured stderr snippets: run the two FFmpeg commands once on a fixture and paste the summary lines into the test as strings. The integration tests are wrapped in `describe.runIf(await isBinaryAvailable(ffmpegPath))` and use a temp dir under `os.tmpdir()`:
  - `measureLoudness` on tones at `volumeDb` −10 and −20 returns integrated values 10 ± 0.5 LU apart.
  - `detectEdgeSilence` on a 3 s tone with 2 s leading and 1 s trailing silence returns a start within 0.1 s of 2.0 s and an end within 0.1 s of 5.0 s.
  - `parseEdgeSilence` on an all-silent clip's log returns `null`.
  - `parseEbur128Summary` on silent audio gives `integratedLufs === -Infinity`.
  - `probeAudio` returns `bitsPerSample: 24, lossless: true` for a 24-bit FLAC fixture, and `lossless: false` for an MP3.
- [ ] **Step 2: Run** `npx vitest run lib/audio/analysis.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Both passes use `-ss <start> -to <end> -i <path>` (input seeking), `-f null -`, and read stderr. Spawn through the shared binary paths so missing binaries still surface `isMissingBinary` errors.
- [ ] **Step 4: Run** `npx vitest run`. Expected: PASS, with ffmpeg tests run, not skipped.
- [ ] **Step 5: Commit** with message `Add loudness and edge-silence analysis and bit-depth probing`.

---

### Task 5: Wire the server: processor, route, streaming

**Files:**
- Modify: `lib/audio/processor.ts`, `app/api/process-audio/route.ts`, `lib/validation.ts`, `types/audio.ts` (delete `OutputSettings`)
- Create: `app/api/process-audio/route.test.ts`

**Interfaces:**
- Consumes: everything above.
- Produces: `processAudio(files: string[], segments: PlannedSegment[], sourceRates: number[], sourceChannels: number[], outputPath: string, output: ResolvedOutput): Promise<void>`, and `sanitizeOutputName(name: string, extension: OutputFormat): string`.
- Route order:
  1. parse request
  2. probe files
  3. duration checks (existing exact-length fallback)
  4. if `trimSilence`, `detectEdgeSilence` per segment
  5. if `matchVolume`, `measureLoudness` on the narrowed ranges, then `computeGains`
  6. `planSegments`
  7. `resolveOutput` on the used sources
  8. `processAudio`
  9. stream the file

- [ ] **Step 1: Write failing route tests.** Call `POST(new Request("http://x/api/process-audio", { method: "POST", body: formData }))` directly. The fixtures come from `makeTone`. Gate the tests on ffmpeg availability. Tests:
  - `bit-exact WAV`: a 16-bit 44.1 kHz WAV source, segment 0.5–2.5 s, format wav. `decodePcm(output,"s16le")` equals `decodePcm(source,"s16le",["-ss","0.5","-to","2.5"])` byte for byte.
  - `bit-exact 24-bit FLAC`: the same with a 24-bit FLAC source, format flac, compared as `s32le`.
  - `keeps 44.1 kHz`: a 44.1 kHz MP3 source with mp3 output is probed at `sampleRate 44100`.
  - `fades`: a tone with a 0.5 s fade-in and fade-out. The RMS of the first and last 10 ms is under 1% of the RMS of the middle second, and the middle second equals the source.
  - `match volume`: tones at −10 and −20 LUFS. Each output half measures within 1 LU of the other, and the true peak is at most −1 dBTP.
  - `trim silence`: a tone with 2 s of leading silence, full range. The output's first sample above −50 dBFS is within 0.1 s of the start.
  - `silent clip with both cleanup options`: returns 200, and the output length equals the requested length.
  - `5.1 source`: a 6-channel FLAC fixture joins to a stereo output.
  - `headers`: flac output has `content-type: audio/flac` and filename `x.flac`.
  - `temp cleanup after streaming`: after `await response.arrayBuffer()`, no `precision-audio-*` folder created by this request remains in `os.tmpdir()`.
- [ ] **Step 2: Run** `npx vitest run app/api`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - `processAudio` builds args: `-y`, the inputs, `-filter_complex <graph>`, `-map [out]`, `-ar <rate>`, `-ac <channels>`, `...codecArgs`, `-progress pipe:1 -nostats <outputPath>`. The output path extension follows the format.
  - The route returns `new NextResponse(Readable.toWeb(createReadStream(outputPath)) as ReadableStream, { headers: { "Content-Type": output.mimeType, "Content-Length": String(size), "Content-Disposition": ... } })`.
  - Move the `rm(workDir)` from `finally` into the stream's `close`/`error` handlers on the success path. Keep it in `catch` for failures.
  - Map `UserError` to 400, missing binaries to 503, and anything else to 500 with the generic message (already in place).
- [ ] **Step 4: Run** `npx vitest run && npx tsc --noEmit && npx eslint`. Expected: PASS.
- [ ] **Step 5: Commit** with message `Process fades, cleanup and lossless formats on the server and stream the result`.

---

### Task 6: UI: fade fields, preview, format and cleanup controls

**Files:**
- Create: `app/components/ClipCard.tsx`, `app/components/useClipPreview.ts`
- Modify: `app/page.tsx`, `app/globals.css`, `lib/validation.ts`, `lib/timestamp.test.ts` (add the fade validation tests there)

**Interfaces:**
- Consumes: `ProcessSettings`, `OutputFormat` (Task 1); the route contract (Task 5).
- Produces:
  - `validateFades(fadeIn: string, fadeOut: string, clipLengthMicroseconds: number): { valid: true; fadeInMicroseconds: number; fadeOutMicroseconds: number } | { valid: false; error: string }`. Fade inputs are seconds with up to 2 decimals, `""` means 0.
  - `useClipPreview(): { playingId: string | null; toggle(track: { id: string; url: string; startMicroseconds: number; endMicroseconds: number; fadeInMicroseconds: number; fadeOutMicroseconds: number }): void }`.
- Copy (exact):
  - fade labels `FADE IN` / `FADE OUT` with unit `s`
  - errors "Fade must be 0 or more seconds." and "Fade-in and fade-out together can't be longer than the clip."
  - format note "WAV and FLAC keep the original quality exactly. MP3 is smaller but lossy."
  - cleanup labels "Match volume across clips" and "Trim silence at clip edges"
  - preview hint when cleanup is on: "Cleanup is applied when joining."
  - sample rate option "Original (recommended)"

- [ ] **Step 1: Write failing tests** for `validateFades`:
  - `("0.5","1","2000000")` gives 500000 / 1000000.
  - `("", "", 1_000_000)` gives 0 / 0.
  - `("-1","0",…)` gives the first error.
  - `("1.5","1",2_000_000)` gives the second error.
  - `("abc","0",…)` is invalid.
- [ ] **Step 2: Run** `npx vitest run lib`. Expected: FAIL.
- [ ] **Step 3: Implement** `validateFades` and the components.
  - `Track` gains `fadeIn: string`, `fadeOut: string`.
  - Settings state becomes `ProcessSettings`, with the defaults from Global Constraints.
  - Output format radios and cleanup checkboxes sit in the summary section. Bitrate (shown only for MP3) and sample rate go under Advanced. The `channels` control is removed.
  - The result name and download extension use the `format`.
  - Preview: one shared `AudioContext`, a `MediaElementAudioSourceNode` per preview, and a `GainNode` that ramps linearly 0→1 over the fade-in and 1→0 over the fade-out. It starts at `startMicroseconds`, stops at `endMicroseconds`, and starting another preview stops the current one.
  - The card layout follows the spec's UI sketch.
- [ ] **Step 4: Run** `npx vitest run && npx tsc --noEmit && npx eslint`. Expected: PASS.
- [ ] **Step 5: Commit** with message `Add fade fields, clip preview, and format and cleanup controls`.

---

### Task 7: Committed browser regression script and full verification

**Files:**
- Create: `scripts/e2e/browser-flow.mjs`
- Modify: `package.json` (add `"e2e": "node scripts/e2e/browser-flow.mjs"`), `README.md` (one paragraph: how to run e2e, needs Chrome and ffmpeg)

**Interfaces:**
- Consumes: the running app at `E2E_URL` (default `http://localhost:3000/`), `CHROME_PATH` (default Windows Chrome path), and ffmpeg via `FFMPEG_PATH`/`PATH` to generate fixtures into a fresh `os.tmpdir()` folder.

- [ ] **Step 1: Write the script.** It drives Chrome over the DevTools protocol: `--headless=new --remote-debugging-port`, a global `WebSocket`, `DOM.setFileInputFiles`, `Input.insertText` for fields, and `Input.dispatchMouseEvent` drags interpolating both x and y. It prints PASS/FAIL lines and exits 1 on any FAIL. Checks:
  1. Upload 4 tones of different frequencies. Lengths show, and the "Full length" text is not truncated.
  2. A corrupt file shows "Can't read this file", then is removed.
  3. Trim two clips, and set a 1 s fade-in on one and a 1 s fade-out on another.
  4. A fade longer than the clip shows the fade error, and nothing is sent.
  5. Preview starts and stops (the button toggles `playingId`).
  6. Drag the 3rd card to the top. Order and values move with the card.
  7. Choose FLAC with match volume on and join. The result is `<name>.flac`, it plays, and there are no console errors.
  8. Download and decode with ffmpeg: clip order by zero-crossing frequency, the result is FLAC at the source rate, and the faded edges are quiet.
- [ ] **Step 2: Run** the dev server with ffmpeg available, then `npm run e2e`. Expected: all PASS, exit code 0.
- [ ] **Step 3: Run** `npx vitest run && npx tsc --noEmit && npx eslint && npm run build`. Expected: all pass.
- [ ] **Step 4: Commit** with message `Add browser regression script for the full edit-and-join flow`.
