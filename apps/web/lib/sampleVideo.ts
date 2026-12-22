/**
 * Cloudflare's static binding returns a full file for Range requests.
 * Safari can probe the first two bytes before deciding to play. This
 * handler is scoped to the small public example. Real jobs stream from R2.
 */
export const SAMPLE_FILM = "/sample/side-to-side.mp4";

type Binding = { fetch(request: Request): Promise<Response> };

export async function sampleResponse(request: Request, assets: Binding): Promise<Response> {
  const probe = request.headers.get("range");
  const ifRange = request.headers.get("if-range");
  const headers = new Headers(request.headers);
  headers.delete("range");
  headers.delete("if-range");
  const asset = await assets.fetch(new Request(request, { headers }));
  if (asset.status !== 200) return asset;

  const out = new Headers(asset.headers);
  out.set("accept-ranges", "bytes");
  const full = () => new Response(asset.body, { headers: out });
  if (request.method !== "GET" || !probe ||
      (ifRange && ifRange !== out.get("etag") && ifRange !== out.get("last-modified"))) return full();

  const parsed = /^bytes=(\d*)-(\d*)$/i.exec(probe.trim());
  // Unsupported units and multipart requests can be answered with the full resource.
  if (!parsed || (!parsed[1] && !parsed[2])) return full();

  const body = await asset.arrayBuffer();
  const size = body.byteLength;
  const from = parsed[1] ? Number(parsed[1]) : Math.max(0, size - Number(parsed[2]));
  const to = parsed[1] && parsed[2] ? Math.min(Number(parsed[2]), size - 1) : size - 1;
  if (!(0 <= from && from <= to && from < size)) {
    return new Response(null, { status: 416, headers: {
      "accept-ranges": "bytes", "content-range": "bytes */" + size,
    } });
  }
  out.set("content-range", "bytes " + from + "-" + to + "/" + size);
  out.set("content-length", String(to - from + 1));
  out.delete("content-encoding");
  return new Response(body.slice(from, to + 1), { status: 206, headers: out });
}
