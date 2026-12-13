export interface ClipLink {
  platform: "TikTok" | "YouTube" | "Instagram";
  url: string;
  youtube?: string;
}

/** Mobile share sheets can include a caption. Keep only a single public
 * post URL, discard trackers and never forward the surrounding text. The
 * server enforces its own independent host, path and extractor checks. */
export function clipLink(text: string): ClipLink | null {
  const input = text.trim();
  if (!input || input.length > 8192) return null;
  const links = input.match(/https?:\/\/[^\s<>"“”]+/gi);
  if (links && links.length !== 1) return null;
  const raw = (links?.[0] ?? "https://" + input).replace(/[),.!?;。，！）]+$/u,"");
  if (raw.length > 2048 || /[\s\\\u0000-\u001f]/.test(raw)) return null;
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  if (u.username || u.password || u.port || !/^https?:$/.test(u.protocol)) return null;
  const {hostname: host, pathname: path} = u;
  if (["youtube.com","www.youtube.com","m.youtube.com","youtu.be"].includes(host)) {
    const id = host === "youtu.be" ? path.slice(1).replace(/\/$/,"") :
      path === "/watch" ? u.searchParams.get("v") : path.match(/^\/(?:shorts|watch|live|embed)\/([^/]+)\/?$/)?.[1];
    if (id && /^[a-zA-Z0-9_-]{11}$/.test(id)) return {
      platform:"YouTube", url:"https://www.youtube.com/watch?v="+id, youtube:id,
    };
  }
  if (["www.instagram.com","instagram.com"].includes(host) &&
      /^\/(?:(?!share\/)[\w.]+\/)?reels?\/[\w-]+\/?$/.test(path) &&
      !/\/audio\/?$/.test(path)) return {platform:"Instagram",url:"https://www.instagram.com"+path};
  if ((["vm.tiktok.com","vt.tiktok.com"].includes(host) && /^\/[\w-]+\/?$/.test(path)) ||
      (["www.tiktok.com","m.tiktok.com","tiktok.com"].includes(host) && /^\/(?:t\/[\w-]+|(?:@[\w.-]+|share)\/video\/\d+|embed\/\d+)\/?$/.test(path))) {
    return {platform:"TikTok",url:"https://"+host+path};
  }
  return null;
}
