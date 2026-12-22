const origin = "https://www.tiktok.com";
const marker = "x-tiktok-player";
const maxLead = 0.65;
const seekTolerance = 0.25;
const settleMs = 750;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

export function tikTokPlayer(frame: HTMLIFrameElement, events: {
  ready(): void;
  error(autoplay: boolean): void;
}) {
  const host = frame.ownerDocument.defaultView ?? window;
  const now = () => host.performance.now();
  let state = -1;
  let duration = 0;
  let time = 0;
  let updatedAt = now();
  let ready = false;
  let disposed = false;
  let pauseUntil = 0;
  let seek: { target: number; from: number; until: number; playAt?: number } | null = null;

  const withinDuration = (position: number) => Math.max(0, duration ? Math.min(position, duration) : position);
  const currentTime = () => withinDuration(state === 1 && duration && !seek
    ? time + Math.min(maxLead, (now() - updatedAt) / 1000)
    : time);

  function setState(next: number) {
    if (seek) seek.playAt = next === 1 ? seek.playAt ?? now() : undefined;
    if (next === state) return;
    time = currentTime();
    updatedAt = now();
    state = next;
  }

  function send(type: "play" | "pause" | "seekTo", value?: number) {
    const target = frame.contentWindow;
    if (disposed || !target) return false;
    target.postMessage(value === undefined ? { [marker]: true, type } : { [marker]: true, type, value }, origin);
    return true;
  }

  function handleError(code: number) {
    const autoplay = code === 3002;
    if (!autoplay) ready = false;
    setState(autoplay ? 2 : -1);
    events.error(autoplay);
  }

  function markReady() {
    if (ready) return;
    ready = true;
    events.ready();
  }

  function matchesSeek(position: number, at: number) {
    if (!seek || at >= seek.until) return true;
    // A paused seek reports the target. A playing seek's first sample can
    // already be one update interval ahead of the target.
    const target = withinDuration(seek.target);
    const expected = seek.playAt == null ? target : withinDuration(target + (at - seek.playAt) / 1000);
    const remaining = Math.min(Math.abs(position - target), Math.abs(position - expected));
    return remaining <= seekTolerance && remaining <= Math.abs(position - seek.from);
  }

  function onMessage(event: MessageEvent<unknown>) {
    const source = frame.contentWindow;
    if (event.origin !== origin || !source || event.source !== source ||
        !isRecord(event.data) || event.data[marker] !== true) return;
    const { type, value } = event.data;
    switch (type) {
      case "onPlayerReady":
        markReady();
        break;
      case "onStateChange": {
        if (!isNumber(value) || !Number.isInteger(value) || value < -1 || value > 3) break;
        const at = now();
        if (value === 2) pauseUntil = 0;
        if (at < pauseUntil || (value === 0 && seek && at < seek.until && seek.target < duration)) break;
        setState(value);
        break;
      }
      case "onCurrentTime": {
        if (!isRecord(value) || !isNumber(value.currentTime) || value.currentTime < 0 ||
            !isNumber(value.duration) || value.duration <= 0) break;
        const firstSample = duration === 0;
        duration = value.duration;
        const position = withinDuration(value.currentTime);
        const at = now();
        if (matchesSeek(position, at)) {
          if (firstSample || seek || position !== time) updatedAt = at;
          seek = null;
          time = position;
        }
        markReady();
        break;
      }
      case "onPlayerError":
        if (isRecord(value) && isNumber(value.errorCode) && Number.isSafeInteger(value.errorCode) &&
            typeof value.errorType === "string") handleError(value.errorCode);
        break;
      case "onError":
        if (isNumber(value) && Number.isSafeInteger(value)) handleError(value);
        break;
    }
  }

  host.addEventListener("message", onMessage);
  return {
    getDuration: () => duration,
    getCurrentTime: currentTime,
    getPlayerState: () => state,
    pauseVideo() {
      if (!send("pause")) return;
      if (state === 1 || state === 3) pauseUntil = now() + settleMs;
      setState(2);
    },
    playVideo() {
      if (!send("play")) return;
      pauseUntil = 0;
      if (seek) seek.playAt ??= now();
    },
    seekTo(position: number, _seek: boolean) {
      if (!Number.isFinite(position)) return;
      const target = withinDuration(position);
      if (!send("seekTo", target)) return;
      const at = now();
      seek = { from: currentTime(), target, until: at + settleMs, playAt: state === 1 ? at : undefined };
      time = target;
      if (state === 0 && target < duration) setState(2);
    },
    destroy() {
      disposed = true;
      host.removeEventListener("message", onMessage);
    },
  };
}
