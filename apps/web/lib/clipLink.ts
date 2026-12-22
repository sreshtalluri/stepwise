export interface ClipLink {
  platform: "TikTok" | "YouTube" | "Instagram";
  url: string;
  youtube?: string;
  tiktok?: string;
}

// Post IDs are larger than Number.MAX_SAFE_INTEGER. Keep every digit.
export const isTikTokPost = (id: unknown): id is string =>
  typeof id === "string" && /^[0-9]{6,22}$/.test(id);

/** Short share links do not include a post number. On explicit request,
 * ask TikTok for metadata. Never render the HTML returned by oEmbed. */
export async function tikTokPost(url: string, signal: AbortSignal): Promise<string | null> {
  const post = clipLink(url);
  if (post?.platform !== "TikTok") return null;
  if (post.tiktok) return post.tiktok;
  const result = await fetch("https://www.tiktok.com/oembed?url=" + encodeURIComponent(post.url), {
    credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store", redirect: "error", signal,
  });
  if (!result.ok) return null;
  const data = await result.json();
  return data?.type === "video" && data.provider_name === "TikTok" &&
    isTikTokPost(data.embed_product_id) ? data.embed_product_id : null;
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
    const post = path.match(/\/(?:video|embed)\/(\d+)\/?$/)?.[1];
    return {platform:"TikTok",url:"https://"+host+path, ...(isTikTokPost(post) ? { tiktok: post } : {})};
  }
  return null;
}
