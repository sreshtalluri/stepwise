/** Metadata only. This deliberately does not decode a long file into memory. */
export interface VideoInfo {
  width: number;
  height: number;
  durationS: number;
}

/**
 * Ask for a decoded first frame without playing video or audio. On iOS
 * Safari, even preload="auto" can stop at HAVE_METADATA until Play, so a
 * paused seek before that first tap loses the poster and paints black.
 * Media fragments stay in the browser, including on signed and blob URLs.
 * Leave the underlying decode URL and the lesson's count clock untouched.
 */
export function frameSource(src: string) {
  return !src || src.includes("#") ? src : src + "#t=0.001";
}

const earlySeeks = new WeakMap<HTMLVideoElement, { src: string; time: number }>();

/** WebKit applies a media fragment after loadedmetadata. Reapply the most
 * recent user seek once the first frame arrives so a cold tap wins. */
export function seekFrame(video: HTMLVideoElement, time: number) {
  if (video.readyState < 2) {
    if (!earlySeeks.has(video)) {
      // The fragment seek can run between loadeddata and canplay.
      video.addEventListener("loadeddata", () => requestAnimationFrame(() => {
        const last = earlySeeks.get(video);
        earlySeeks.delete(video);
        if (last?.src === video.src && Math.abs(video.currentTime - last.time) > .01) {
          video.currentTime = last.time;
        }
      }), { once: true });
    }
    earlySeeks.set(video, { src: video.src, time });
  } else {
    earlySeeks.delete(video);
  }
  video.currentTime = time;
}

export function probeVideo(src: string, signal: AbortSignal, timeoutMs = 8000): Promise<VideoInfo | null> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve(null);
    const video = document.createElement("video");
    video.preload = "metadata";
    video.playsInline = true;
    video.muted = true;
    video.crossOrigin = "anonymous";
    const abort = () => finish(null);
    const timer = window.setTimeout(abort, timeoutMs);
    const finish = (data: VideoInfo | null) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      video.onloadedmetadata = video.onerror = null;
      video.removeAttribute("src");
      video.load();
      resolve(data);
    };
    signal.addEventListener("abort", abort, { once: true });
    video.onerror = abort;
    video.onloadedmetadata = () => {
      const { duration, videoWidth, videoHeight } = video;
      finish(Number.isFinite(duration) && duration > 0 && videoWidth && videoHeight ?
        { durationS: duration, width: videoWidth, height: videoHeight } : null);
    };
    video.src = src;
  });
}

/** A local lesson's saved grid and notebook can be found when the file
 * is opened again. No video or filename is put in storage or sent upstairs. */
export async function localKey(file: File) {
  const size = 65536;
  const data = new Blob([String(file.size), file.slice(0, size), file.slice(-size)]);
  if (globalThis.crypto?.subtle) {
    const hash = await crypto.subtle.digest("SHA-256", await data.arrayBuffer());
    const slug = [...new Uint8Array(hash).slice(0, 16)].map((n) => n.toString(16).padStart(2, "0")).join("");
    return "local-" + slug;
  }
  return "local-" + file.size + "-" + file.lastModified;
}
