import { spawn } from "node:child_process";

export const ffmpegPath = process.env.FFMPEG_PATH || "ffmpeg";
export const ffprobePath = process.env.FFPROBE_PATH || "ffprobe";

// True when spawning ffmpeg/ffprobe failed because the binary could not be found or run,
// as opposed to the binary running and rejecting the input file.
export function isMissingBinary(error: unknown) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    const syscall = (error as NodeJS.ErrnoException | null)?.syscall;
    return typeof syscall === "string" && syscall.startsWith("spawn") && (code === "ENOENT" || code === "EACCES");
}

// Resolves true when the binary starts and exits cleanly with -version.
export function isBinaryAvailable(command: string, timeoutMs = 5000) {
    return new Promise<boolean>((resolve) => {
        const child = spawn(/* turbopackIgnore: true */ command, ["-version"], { stdio: "ignore" });
        const timer = setTimeout(() => { child.kill(); resolve(false); }, timeoutMs);
        child.on("error", () => { clearTimeout(timer); resolve(false); });
        child.on("close", (code) => { clearTimeout(timer); resolve(code === 0); });
    });
}
