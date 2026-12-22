import { build } from "esbuild";
import { createHash, randomUUID } from "node:crypto";
import { copyFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("../", import.meta.url));
const out = path.join(app, "public/device-counts");
const require = createRequire(import.meta.url);
const ortDist = path.dirname(require.resolve("onnxruntime-web/wasm"));
const { version } = JSON.parse(await readFile(path.join(ortDist, "../package.json"), "utf8"));
if (version !== "1.31.1") throw new Error(`Update the ONNX Runtime notices and asset build for version ${version}`);

const modelSource = "https://huggingface.co/ashudesai/songbird-models";
const modelRevision = "813eff2f8a91c564783f6194b062ade2b46a3ed6";
const ortSource = "https://raw.githubusercontent.com/microsoft/onnxruntime/6af1a932e2286d5c58166085d24c68783033edee";

// Check even cached files. A failed or interrupted download must never become a
// published model; moving a verified temporary file into place is atomic.
async function pinnedFile(name, url, sha256) {
  const destination = path.join(out, name);
  let bytes = await readFile(destination).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  const cached = bytes !== null;
  if (!cached) {
    const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
    if (!response.ok) throw new Error(`${name} download: HTTP ${response.status}`);
    bytes = Buffer.from(await response.arrayBuffer());
  }
  const actual = createHash("sha256").update(bytes).digest("hex");
  if (actual !== sha256) {
    throw new Error(`${name}: SHA-256 mismatch (expected ${sha256}, got ${actual})`);
  }
  if (cached) return;
  const temp = `${destination}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, bytes);
    await rename(temp, destination);
  } finally {
    await rm(temp, { force: true });
  }
  console.log(`wrote public/device-counts/${name}`);
}

await mkdir(out, { recursive: true });
await Promise.all([
  pinnedFile("small0-v2.onnx", `${modelSource}/resolve/${modelRevision}/small0-v2.onnx`,
    "1138c0f1ff13b392accc703819fc85044a2a3cfe5bfc5b68a42ef6287e546354"),
  pinnedFile("MODEL-README.md", `${modelSource}/raw/${modelRevision}/README.md`,
    "1b7e38e9492d039fcb19277e43c2df021dc4c00999814016497112ed16b90146"),
  pinnedFile("ONNX-RUNTIME-LICENSE.txt", `${ortSource}/LICENSE`,
    "2f07c72751aed99790b8a4869cf2311df85a860b22ded05fa22803587a48922c"),
  pinnedFile("ONNX-RUNTIME-THIRD-PARTY-NOTICES.txt", `${ortSource}/ThirdPartyNotices.txt`,
    "143764b952fdb1a7c69ce653bfba74a7744d6a8a573bfb73e235fba356c83de3"),
  copyFile(path.join(app, "scripts/BEAT-THIS-LICENSE.txt"), path.join(out, "BEAT-THIS-LICENSE.txt")),
  ...["ort-wasm-simd-threaded.wasm", "ort-wasm-simd-threaded.mjs"].map((name) =>
    copyFile(path.join(ortDist, name), path.join(out, name))),
]);

await build({
  entryPoints: [path.join(app, "lib/deviceDetector.worker.ts")],
  outfile: path.join(out, "worker.mjs"),
  bundle: true,
  format: "esm",
  platform: "browser",
  conditions: ["onnxruntime-web-use-extern-wasm"],
  minify: true,
  legalComments: "inline",
});
