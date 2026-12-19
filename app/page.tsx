"use client";

import { ChangeEvent, DragEvent, PointerEvent as ReactPointerEvent, useMemo, useRef, useState } from "react";
import { AudioLines, Check, ChevronDown, ChevronUp, Download, GripVertical, Layers, ListOrdered, LoaderCircle, Merge, Plus, Scissors, Upload, WandSparkles } from "lucide-react";
import { ClipCard, Track, TrackField } from "@/app/components/ClipCard";
import { useClipPreview } from "@/app/components/useClipPreview";
import { microsecondsToTimestamp, parseTimestampToMicroseconds } from "@/lib/timestamp";
import { sanitizeOutputName, validateFades, validateSegment } from "@/lib/validation";
import type { OutputFormat, ProcessSettings } from "@/types/audio";

const ACCEPT = ".mp3,.wav,.m4a,.aac,.flac,.ogg,.webm,audio/*";
const defaultSettings: ProcessSettings = { format: "mp3", bitrate: 320, sampleRate: "original", matchVolume: false, trimSilence: false, outputName: "audio-mix" };
const FORMAT_OPTIONS: Array<{ value: OutputFormat; label: string; }> = [
  { value: "mp3", label: "MP3" },
  { value: "wav", label: "WAV" },
  { value: "flac", label: "FLAC" },
];
const VERCEL_BODY_LIMIT = 4 * 1024 * 1024;
const MAX_FILE_SIZE = 200 * 1024 * 1024;
const METADATA_TIMEOUT_MS = 15_000;
const UNREADABLE_MESSAGE = "Your browser can't read this audio file. Convert it to MP3 or WAV and upload it again.";
const processingEndpoint = process.env.NEXT_PUBLIC_AUDIO_API_URL || "/api/process-audio";

const WORKFLOW = [
  { icon: Upload, label: "Upload" },
  { icon: Scissors, label: "Trim" },
  { icon: ListOrdered, label: "Arrange" },
  { icon: Merge, label: "Join" },
  { icon: Download, label: "Download" },
];

const HOW_IT_WORKS = [
  { icon: Upload, title: "Upload your audio", text: "Pick any song or audio file from your device to start your mix." },
  { icon: Scissors, title: "Trim the clip", text: "Set the start and end points to keep only the part you want." },
  { icon: Plus, title: "Add more clips", text: "Upload as many songs as you like and trim each one the same way." },
  { icon: GripVertical, title: "Arrange the order", text: "Drag your clips into the order you want them to play." },
  { icon: Merge, title: "Join everything", text: "Combine every trimmed clip into one seamless audio file." },
  { icon: Download, title: "Download your mix", text: "Save the finished audio to your device and you're done." },
];

export default function Home() {
  const inputRef = useRef<HTMLInputElement>(null);
  const [tracks, setTracks] = useState<Track[]>([]);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const trackRefs = useRef<Record<string, HTMLElement | null>>({});
  const [settings, setSettings] = useState<ProcessSettings>(defaultSettings);
  const preview = useClipPreview();
  const cleanupOn = settings.matchVolume || settings.trimSilence;
  const [advanced, setAdvanced] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [progress, setProgress] = useState(0);
  const [result, setResult] = useState<{ url: string; name: string; } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const total = useMemo(() => tracks.reduce((sum, track) => sum + ((parseTimestampToMicroseconds(track.end) || 0) - (parseTimestampToMicroseconds(track.start) || 0)), 0), [tracks]);
  const currentStep = !tracks.length ? 1 : processing ? 3 : result ? 4 : 2;

  const notify = (message: string) => { if (toastTimer.current) clearTimeout(toastTimer.current); setToast(message); toastTimer.current = setTimeout(() => setToast(null), 3200); };

  const addFiles = (files: FileList | File[]) => {
    const list = Array.from(files);
    if (!list.length) return;
    list.forEach((file) => {
      const url = URL.createObjectURL(file);
      const error = file.size > MAX_FILE_SIZE ? "This file exceeds the 200 MB per-file limit." : undefined;
      setTracks((current) => [...current, { id: crypto.randomUUID(), file, url, duration: 0, status: "loading", start: "00:00:00.00", end: "00:00:00.00", fadeIn: "0", fadeOut: "0", error }]);
      const audio = new Audio();
      let settled = false;
      const finish = (duration: number | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        audio.onloadedmetadata = null;
        audio.onerror = null;
        audio.removeAttribute("src");
        audio.load();
        setTracks((current) => current.map((track) => {
          if (track.url !== url) return track;
          if (duration === null) return { ...track, status: "unreadable", error: track.error || UNREADABLE_MESSAGE };
          return { ...track, status: "ready", duration, end: microsecondsToTimestamp(duration, true, 2) };
        }));
      };
      const timeout = setTimeout(() => finish(null), METADATA_TIMEOUT_MS);
      audio.onloadedmetadata = () => finish(Number.isFinite(audio.duration) && audio.duration > 0 ? Math.round(audio.duration * 1_000_000) : null);
      audio.onerror = () => finish(null);
      audio.preload = "metadata";
      audio.src = url;
    });
    notify(list.length > 1 ? "Songs added. Set the portion you want to keep for each." : "Song added. Set the portion you want to keep.");
  };
  const onInput = (event: ChangeEvent<HTMLInputElement>) => { if (event.target.files) addFiles(event.target.files); event.target.value = ""; };
  const onDrop = (event: DragEvent<HTMLDivElement>) => { event.preventDefault(); if (event.dataTransfer.files.length) addFiles(event.dataTransfer.files); };
  const onCardPointerDown = (event: ReactPointerEvent<HTMLElement>, id: string) => {
    const target = event.target as HTMLElement;
    if (target.closest("input, select, textarea, .icon-button, .preview-button")) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    setDraggingId(id);
  };
  const onHandlePointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    if (!draggingId) return;
    const { clientX, clientY } = event;
    let overId: string | null = null;
    for (const [id, el] of Object.entries(trackRefs.current)) {
      if (!el) continue;
      const rect = el.getBoundingClientRect();
      if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) { overId = id; break; }
    }
    if (overId && overId !== draggingId) {
      setTracks((current) => {
        const from = current.findIndex((track) => track.id === draggingId);
        const to = current.findIndex((track) => track.id === overId);
        if (from === -1 || to === -1) return current;
        const next = [...current];
        const [item] = next.splice(from, 1);
        next.splice(to, 0, item);
        return next;
      });
    }
  };
  const onHandlePointerUp = () => setDraggingId(null);
  const update = (index: number, key: TrackField, value: string) => setTracks((current) => current.map((track, i) => i === index ? { ...track, [key]: value, error: undefined } : track));
  const remove = (index: number) => { URL.revokeObjectURL(tracks[index].url); setTracks((current) => current.filter((_, i) => i !== index)); };
  const process = async () => {
    const checked = tracks.map((track) => {
      const check = validateSegment(track.start, track.end, track.duration);
      const fades = validateFades(track.fadeIn, track.fadeOut, check.valid ? check.endMicroseconds! - check.startMicroseconds! : Infinity);
      return { ...track, check, fades };
    });
    const trackError = (track: (typeof checked)[number]) => track.file.size > MAX_FILE_SIZE ? "This file exceeds the 200 MB per-file limit." : track.status === "unreadable" ? UNREADABLE_MESSAGE : track.status === "loading" ? "Still reading this file. Wait a moment, then try again." : track.check.error || (track.fades.valid ? undefined : track.fades.error);
    if (!tracks.length || checked.some((track) => trackError(track))) { setTracks(checked.map((track) => ({ ...track, error: trackError(track) }))); return; }
    if (window.location.hostname.endsWith("vercel.app") && processingEndpoint === "/api/process-audio" && tracks.reduce((sum, track) => sum + track.file.size, 0) > VERCEL_BODY_LIMIT) { setTracks((current) => current.map((track) => ({ ...track, error: "Large files cannot be sent through a Vercel serverless function. Set NEXT_PUBLIC_AUDIO_API_URL to your Node/FFmpeg worker URL." }))); return; }
    setProcessing(true); setProgress(8); setResult(null);
    const form = new FormData();
    tracks.forEach((track) => form.append("files", track.file));
    form.append("segments", JSON.stringify(checked.map((track, fileIndex) => ({ fileIndex, startMicroseconds: track.check.startMicroseconds, endMicroseconds: track.check.endMicroseconds, fadeInMicroseconds: track.fades.valid ? track.fades.fadeInMicroseconds : 0, fadeOutMicroseconds: track.fades.valid ? track.fades.fadeOutMicroseconds : 0 }))));
    form.append("settings", JSON.stringify(settings));
    try {
      const response = await fetch(processingEndpoint, { method: "POST", body: form });
      if (!response.ok) { const body = await response.json().catch(() => null) as { error?: string; } | null; setTracks((current) => current.map((track) => ({ ...track, error: body?.error || (response.status === 413 ? "The processing server rejected this upload because it is too large." : "Audio processing failed.") }))); return; }
      const blob = await response.blob();
      setProgress(100);
      setResult({ url: URL.createObjectURL(blob), name: sanitizeOutputName(settings.outputName, settings.format) });
      notify("Your audio has been successfully combined.");
    } catch {
      setTracks((current) => current.map((track) => ({ ...track, error: "Could not reach the processing server. Check your connection and try again." })));
    } finally {
      setProcessing(false);
    }
  };

  const clipNames = tracks.map((track) => track.file.name.replace(/\.[^/.]+$/, ""));

  return (
    <main className="shell">
      <header className="topbar">
        <div className="brand"><span className="brand-mark"><AudioLines size={22} /></span><span>Audio <strong>Mix Maker</strong></span></div>
        <span className="status"><span className="status-dot" /> Secure processing</span>
      </header>

      <section className="hero">
        <p className="eyebrow">CREATE YOUR OWN AUDIO MIX</p>
        <h1>Trim. Arrange. Join.<br /><em>Create your perfect audio.</em></h1>
        <p className="lede">Upload any songs or audio clips, trim each one to the exact part you want, arrange them in your preferred order, and join everything into one seamless track — all in a few simple steps.</p>
        <div className="hero-actions">
          <a href="#workspace" className="hero-cta"><Scissors size={17} /> Start Creating</a>
          <p className="hero-hint">No sign-up needed · files are deleted right after your mix is made</p>
        </div>
        <ol className="workflow-strip">
          {WORKFLOW.map((step, index) => (
            <li key={step.label}>
              <span className="workflow-icon"><step.icon size={16} /></span>
              <span>{step.label}</span>
              {index < WORKFLOW.length - 1 && <span className="workflow-arrow">→</span>}
            </li>
          ))}
        </ol>
      </section>

      <section className="how-it-works">
        <div className="section-heading centered">
          <div>
            <p className="eyebrow">HOW IT WORKS</p>
            <h2>Six simple steps to your custom audio</h2>
          </div>
        </div>
        <div className="how-grid">
          {HOW_IT_WORKS.map((step, index) => (
            <div className="how-card" key={step.title}>
              <span className="how-number">{String(index + 1).padStart(2, "0")}</span>
              <span className="how-icon"><step.icon size={19} /></span>
              <strong>{step.title}</strong>
              <p>{step.text}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="workspace" id="workspace">
        <ol className="stepper">
          <li className={currentStep >= 1 ? "done" : ""}><span>1</span>Upload</li>
          <li className={currentStep >= 2 ? (currentStep === 2 ? "active" : "done") : ""}><span>2</span>Trim &amp; Arrange</li>
          <li className={currentStep >= 3 ? (currentStep === 3 ? "active" : "done") : ""}><span>3</span>Join</li>
          <li className={currentStep >= 4 ? "active" : ""}><span>4</span>Download</li>
        </ol>

        <div className="section-heading">
          <div><span className="section-number">01</span><div><h2>Upload your song</h2><p>Choose an MP3, WAV, or other supported audio file to begin trimming.</p></div></div>
          <span className="format-note">MP3 · WAV · M4A · FLAC · OGG · WEBM</span>
        </div>
        <div className="dropzone" onDragOver={(event) => event.preventDefault()} onDrop={onDrop} onClick={() => inputRef.current?.click()}>
          <input ref={inputRef} hidden type="file" multiple accept={ACCEPT} onChange={onInput} />
          <span className="upload-icon"><Upload size={24} /></span>
          <strong>Drop your audio files here</strong>
          <span>or <u>browse from your device</u> · up to 200 MB per file</span>
        </div>

        {tracks.length === 0 && (
          <div className="empty-state">
            <span className="empty-icon"><Layers size={20} /></span>
            <strong>Ready to create your audio mix?</strong>
            <p>Upload your first song above to get started. Trim the part you want, then add more clips and join them together.</p>
          </div>
        )}

        {tracks.length > 0 && (
          <>
            <div className="section-heading">
              <div><span className="section-number">02</span><div><h2>Trim &amp; arrange your clips</h2><p>Set the start and end for each clip below — this is the order they&apos;ll be joined in, so drag any card to rearrange.</p></div></div>
              <span className="format-note">{tracks.length} clip{tracks.length === 1 ? "" : "s"}</span>
            </div>
            <div className="tracks">
              {tracks.map((track, index) => {
                const startUs = parseTimestampToMicroseconds(track.start);
                const endUs = parseTimestampToMicroseconds(track.end);
                const fades = startUs !== null && endUs !== null ? validateFades(track.fadeIn, track.fadeOut, endUs - startUs) : null;
                const canPreview = track.status === "ready" && startUs !== null && endUs !== null && endUs > startUs && endUs <= track.duration && !!fades?.valid;
                return (
                  <ClipCard key={track.id} track={track} index={index} dragging={draggingId === track.id}
                    cardRef={(el) => { trackRefs.current[track.id] = el; }}
                    onPointerDown={(event) => onCardPointerDown(event, track.id)} onPointerMove={onHandlePointerMove} onPointerUp={onHandlePointerUp}
                    onChange={(field, value) => update(index, field, value)} onRemove={() => remove(index)}
                    previewing={preview.playingId === track.id} canPreview={canPreview} cleanupOn={cleanupOn}
                    onPreview={() => { if (canPreview && fades?.valid) void preview.toggle({ id: track.id, url: track.url, startMicroseconds: startUs!, endMicroseconds: endUs!, fadeInMicroseconds: fades.fadeInMicroseconds, fadeOutMicroseconds: fades.fadeOutMicroseconds }); }} />
                );
              })}
            </div>
            <button className="add-button" onClick={() => inputRef.current?.click()}><Plus size={16} /> Add another song<small>Trim another song and add it to your mix</small></button>

            {tracks.length > 1 && (
              <p className="recipe">
                {clipNames.map((name, index) => <span key={index}><span className="recipe-clip">{name}</span>{index < clipNames.length - 1 && <span className="recipe-plus">+</span>}</span>)}
                <span className="recipe-arrow">→ Join →</span>
                <span className="recipe-result">{sanitizeOutputName(settings.outputName, settings.format)}</span>
              </p>
            )}
          </>
        )}
      </section>

      {tracks.length > 0 && (
        <section className="summary">
          <div>
            <p className="eyebrow">03 — JOIN YOUR CLIPS</p>
            <h2>Your combined mix length</h2>
            <strong className="total-time">{microsecondsToTimestamp(total, true, 2)}</strong>
            <p className="muted">{tracks.length} clip{tracks.length === 1 ? "" : "s"} · joined with no gaps in between</p>
          </div>
          <div className="settings">
            <fieldset className="output-options">
              <legend>Output</legend>
              <div className="format-options">
                {FORMAT_OPTIONS.map((option) => (
                  <label key={option.value} className={settings.format === option.value ? "is-selected" : ""}>
                    <input type="radio" name="format" value={option.value} checked={settings.format === option.value} onChange={() => setSettings({ ...settings, format: option.value })} />{option.value === "mp3" ? `MP3 ${settings.bitrate} kbps` : option.label}
                  </label>
                ))}
              </div>
              <p className="format-note-text">WAV and FLAC keep the original quality exactly. MP3 is smaller but lossy.</p>
            </fieldset>
            <fieldset className="output-options">
              <legend>Cleanup</legend>
              <label className="check-option"><input type="checkbox" checked={settings.matchVolume} onChange={(e) => setSettings({ ...settings, matchVolume: e.target.checked })} />Match volume across clips</label>
              <label className="check-option"><input type="checkbox" checked={settings.trimSilence} onChange={(e) => setSettings({ ...settings, trimSilence: e.target.checked })} />Trim silence at clip edges</label>
            </fieldset>
            <button className="settings-toggle" onClick={() => setAdvanced(!advanced)}><WandSparkles size={17} /> Advanced settings {advanced ? <ChevronUp size={16} /> : <ChevronDown size={16} />}</button>
            {advanced && (
              <div className="settings-panel">
                {settings.format === "mp3" && <label>Bitrate<select value={settings.bitrate} onChange={(e) => setSettings({ ...settings, bitrate: Number(e.target.value) as ProcessSettings["bitrate"] })}><option value="128">128 kbps</option><option value="192">192 kbps</option><option value="256">256 kbps</option><option value="320">320 kbps</option></select></label>}
                <label>Sample rate<select value={String(settings.sampleRate)} onChange={(e) => setSettings({ ...settings, sampleRate: e.target.value === "original" ? "original" : Number(e.target.value) as 44100 | 48000 })}><option value="original">Original (recommended)</option><option value="44100">44.1 kHz</option><option value="48000">48 kHz</option></select></label>
                <label>File name<input value={settings.outputName} onChange={(e) => setSettings({ ...settings, outputName: e.target.value })} /></label>
              </div>
            )}
          </div>
        </section>
      )}

      {tracks.length > 0 && (
        <>
          <button className="process-button" disabled={processing || !tracks.length} onClick={process}>
            {processing ? <><LoaderCircle className="spin" size={19} /> Creating your mix {progress}%</> : <><Merge size={19} /> Join Clips &amp; Create My Mix</>}
          </button>
          <p className="process-hint">{processing ? "Trimming and joining your clips — this only takes a moment." : "This trims every clip to your chosen range and joins them into one audio file, in the order shown above."}</p>
        </>
      )}

      {processing && (
        <div className="progress">
          <div className="progress-label"><span>Creating your mix</span><span>{progress}%</span></div>
          <div className="progress-track"><span style={{ width: `${progress}%` }} /></div>
        </div>
      )}

      {result && (
        <section className="result">
          <div className="result-check"><Check size={17} /></div>
          <div>
            <p className="eyebrow">04 — YOUR AUDIO IS READY</p>
            <h2>{result.name}</h2>
            <p className="muted">Your final audio has been successfully combined. Listen below, then download it.</p>
            <audio controls src={result.url} />
          </div>
          <a className="download-button" href={result.url} download={result.name}><Download size={18} /> Download Your Audio</a>
        </section>
      )}

      <section className="how-to-use">
        <p className="eyebrow">QUICK RECAP</p>
        <h2>How to create your custom audio</h2>
        <ol className="recap-list">
          <li><strong>Upload</strong> one or more songs from your device.</li>
          <li><strong>Trim</strong> each one by setting a start and end point.</li>
          <li><strong>Arrange</strong> your clips by dragging them into order.</li>
          <li><strong>Join</strong> all clips with one tap of the mix button.</li>
          <li><strong>Download</strong> your finished audio and you&apos;re done.</li>
        </ol>
      </section>

      <footer><span>Audio Mix Maker</span><span>Files are processed on our server and deleted right away · Nothing is stored</span></footer>

      {toast && <div className="toast"><Check size={15} />{toast}</div>}
    </main>
  );
}
