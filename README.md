# Precision Audio Cutter

Next.js App Router application for trimming multiple local audio files and merging selected segments, with optional fades and cleanup, into one MP3, WAV or FLAC file.

## Setup

Install Node.js 20+ and FFmpeg. On Windows, install FFmpeg and ensure `ffmpeg` and `ffprobe` are on `PATH`. Then run `npm install`, copy `.env.example` to `.env.local`, and run `npm run dev`.

Production commands are `npm run build` and `npm run start`. Tests use `npm test`; lint uses `npm run lint`.

Tests that run FFmpeg (bit-exact output, fades, volume matching, silence trimming) are skipped when FFmpeg is not found, so set `FFMPEG_PATH`/`FFPROBE_PATH` or put FFmpeg on `PATH` before `npm test`. For a full browser check, start the app with `npm run dev` and run `npm run e2e` in another terminal. It drives headless Chrome through upload, trim, fades, preview, reorder, a FLAC join with volume matching and the download, then checks the downloaded file with FFmpeg. It needs Chrome (`CHROME_PATH` if not in the default Windows location) and FFmpeg; `E2E_URL` points it at another address.

## Architecture

The browser sends original files plus integer-microsecond segment metadata to `POST /api/process-audio`. The Node.js route writes safe temporary filenames, validates each stream with FFprobe, uses FFmpeg `atrim` and `asetpts`, normalizes decoded audio, concatenates it, and encodes one MP3. Temporary files are removed after processing.

## Precision

Timestamp input supports up to six fractional digits and is represented as integer microseconds. Digital audio is sample-based, so arbitrary microsecond boundaries cannot physically exist between samples. FFmpeg resolves each requested boundary to the closest valid sample boundary. At 44.1 kHz a sample is about 22.676 microseconds; at 48 kHz it is about 20.833 microseconds.

The default upload limit is 200 MB per file and can be changed with `MAX_FILE_SIZE_MB`. Only user-provided local files are accepted; the app does not download from or extract audio from YouTube.

## Large files and Vercel deployment

The Vercel serverless request-body limit is much smaller than the local 200 MB setting (approximately 4.5 MB), and serverless execution is not suitable for 50-minute FFmpeg jobs. Vercel rejects larger multipart requests with HTTP 413 before the route runs. For the full 200 MB / 50-minute scope, deploy this Next.js app on a Node server/container with at least 512 MB memory and a 5-minute request timeout. The route streams multipart files to disk, so it does not buffer all uploads in memory.

Vercel can still host the UI: deploy this project to a long-running Node host as the processing worker, then set `NEXT_PUBLIC_AUDIO_API_URL` on Vercel to that worker URL. The route includes permissive CORS for this split deployment. For very high traffic, use object storage for upload chunks and a queue-backed FFmpeg worker instead.

### Docker worker deployment

This repository includes a `Dockerfile` for the large-file worker. Deploy it to Railway, Render, Fly.io, or another Docker host with at least 512 MB RAM and persistent temporary disk:

```bash
docker build -t precision-audio-cutter .
docker run -p 3000:3000 -e MAX_FILE_SIZE_MB=200 precision-audio-cutter
```

Verify the worker at `/api/health`. Then set this exact URL in Vercel project settings, including the route path:

```env
NEXT_PUBLIC_AUDIO_API_URL=https://your-worker-host.example.com/api/process-audio
```

Redeploy Vercel after adding the variable. Do not set it to the Vercel URL itself. The worker must be publicly reachable over HTTPS and must allow request bodies of at least 200 MB.
