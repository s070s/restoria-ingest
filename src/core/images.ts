/**
 * Image download, perceptual-hash dedupe, and normalization to the site
 * template's `sharp` sizes (plan 02 §5).
 *
 * "Normalize to the template's sharp sizes" means: store one **master**
 * file per image at a resolution no smaller than the site repo's largest
 * responsive width (`TEMPLATE_MASTER_WIDTH` below, matching
 * `Restoria/src/lib/media-optimize.ts`'s `RESPONSIVE_WIDTHS`, checked
 * 2026-09-07) — that repo's own build-time `scripts/optimize-media.mjs`
 * derives all four responsive variants from a `content/media/` source
 * file every time a site builds, so this module's job stops at producing
 * a good master, never at generating the variants themselves.
 */

import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

/** The largest width the site repo's own build-time optimizer produces —
 * this pipeline's floor, so a stored master is never too small to derive
 * every responsive variant from without upscaling. */
export const TEMPLATE_MASTER_WIDTH = 1600;

/** Master JPEG quality: high enough that the site build's own re-encode stays clean.
 * (mozjpeg was tried and measured ~1.7x slower here, so it is left off.) */
const JPEG_QUALITY = 85;

/** Largest image download accepted (20 MB) — a real photo is far smaller. */
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

/** Every sharp() call on untrusted bytes uses these options: 50 megapixels caps a
 * "decompression bomb" (a tiny file that expands to a huge image). sharp's default
 * `failOn: "warning"` (its strictest level) already rejects corrupt files. */
export const SHARP_INPUT_OPTIONS = { limitInputPixels: 50_000_000 };

const MAX_SLUG_LENGTH = 80;

/** Hosts that point at this computer or a private network: loopback, private IPv4
 * ranges, link-local, IPv6 loopback/unique-local/link-local, and .local/.internal
 * names. A public name that resolves to a private address is not caught here. */
const PRIVATE_HOST =
  /^(localhost$|127\.|10\.|0\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.0\.0\.0$|\[(::1?|f[cd][0-9a-f]*:.*|fe80:.*)\]$)|\.(local|internal|localhost)$/i;

/** Throw unless `url` is an http(s) address on a public host; returns the parsed URL. */
export function assertSafeImageUrl(url: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`refusing image url (unparseable): ${url}`);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`refusing image url (scheme ${parsed.protocol}): ${url}`);
  }
  if (PRIVATE_HOST.test(parsed.hostname)) {
    throw new Error(`refusing image url (private/loopback host): ${url}`);
  }
  return parsed;
}

/** A file-name-safe slug: keeps letters and digits of any script (Greek item names
 * stay readable) and turns everything else into "-", so it can never contain a
 * path separator or a ".." that escapes the business folder. */
export function safeSlug(slug: string): string {
  const cleaned = slug
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_SLUG_LENGTH);
  if (!cleaned) {
    throw new Error(`slug "${slug}" has no safe characters`);
  }
  return cleaned;
}

export interface NormalizeResult {
  filePath: string;
  phash: string;
  width: number;
  height: number;
}

/**
 * A perceptual hash cheap enough to need zero extra dependencies: an aHash
 * — downsample to an 8x8 grayscale grid and threshold each pixel against
 * the grid's mean. Not as robust as a full DCT pHash, but "reject a
 * byte-identical or near-identical re-download" (plan 02 §10) doesn't need
 * more than that, and every dependency this repo doesn't add is one less
 * thing to audit before it ever touches a real scrape.
 */
export async function averageHash(buffer: Buffer): Promise<string> {
  // `.rotate()` applies the EXIF orientation first, so a rotated re-download
  // hashes the same as the upright master `normalizeAndStore` stored.
  const { data } = await sharp(buffer, SHARP_INPUT_OPTIONS)
    .rotate()
    .grayscale()
    .resize(8, 8, { fit: "fill" })
    .raw()
    .toBuffer({ resolveWithObject: true });

  let sum = 0;
  for (const value of data) sum += value;
  const mean = sum / data.length;

  let bits = "";
  for (const value of data) bits += value >= mean ? "1" : "0";

  let hex = "";
  for (let i = 0; i < bits.length; i += 4) {
    hex += Number.parseInt(bits.slice(i, i + 4), 2).toString(16);
  }
  return hex;
}

/** Hamming distance between two same-length hex hashes, in bits. */
export function hammingDistance(a: string, b: string): number {
  if (a.length !== b.length) {
    throw new Error(`hash length mismatch: "${a}" (${a.length}) vs "${b}" (${b.length})`);
  }
  let distance = 0;
  for (let i = 0; i < a.length; i++) {
    let bits = Number.parseInt(a[i], 16) ^ Number.parseInt(b[i], 16);
    while (bits) {
      distance += bits & 1;
      bits >>= 1;
    }
  }
  return distance;
}

/** Two hashes close enough to call "the same photo" — a re-download of
 * the exact same source image, or a trivially re-encoded copy of it. */
export function isDuplicateHash(a: string, b: string, threshold = 4): boolean {
  return hammingDistance(a, b) <= threshold;
}

/** A deterministic fallback hash for content that isn't decodable as an
 * image at all (a broken download) — still lets exact-byte duplicates
 * dedupe even when `sharp` can't parse the file. */
export function sha256Hex(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

/**
 * Normalize a downloaded image buffer: resize down to
 * `TEMPLATE_MASTER_WIDTH` when larger (never upscale a smaller source),
 * re-encode, and write it under `<businessDir>/<slug>.<ext>` — a
 * per-business path prefix, never a global slug namespace (plan 02 §5),
 * so two businesses' "gyros.jpg" never collide.
 */
export async function normalizeAndStore(
  buffer: Buffer,
  businessDir: string,
  slug: string,
): Promise<NormalizeResult> {
  const source = sharp(buffer, SHARP_INPUT_OPTIONS).rotate();
  const metadata = await source.metadata();
  // The width after EXIF rotation: a portrait photo stored sideways is narrower once upright.
  const uprightWidth = metadata.autoOrient?.width ?? metadata.width ?? TEMPLATE_MASTER_WIDTH;
  const resized = uprightWidth > TEMPLATE_MASTER_WIDTH ? source.resize({ width: TEMPLATE_MASTER_WIDTH }) : source;
  const isPng = metadata.format === "png";
  const encoder = isPng ? resized.png({ compressionLevel: 9 }) : resized.jpeg({ quality: JPEG_QUALITY });
  // `resolveWithObject` returns the output size too, so the encoded file is not parsed a second time.
  const { data: encoded, info } = await encoder.toBuffer({ resolveWithObject: true });

  await mkdir(businessDir, { recursive: true });
  const extension = isPng ? "png" : "jpg";
  const filePath = path.join(businessDir, `${safeSlug(slug)}.${extension}`);
  // Second guard: the file must sit directly inside the business folder.
  if (path.dirname(path.resolve(filePath)) !== path.resolve(businessDir)) {
    throw new Error("image path escaped businessDir");
  }
  await writeFile(filePath, encoded);

  return {
    filePath,
    phash: await averageHash(encoded),
    width: info.width,
    height: info.height,
  };
}

/** Throw unless the response says it is a raster image (SVG can carry scripts). */
function assertImageContentType(url: string, response: Response): void {
  const header = response.headers.get("content-type") ?? "";
  const type = header.split(";")[0].trim().toLowerCase();
  if (!type.startsWith("image/") || type === "image/svg+xml") {
    throw new Error(`refusing ${url}: content-type "${type || "(none)"}"`);
  }
}

/** Read the whole body, but stop and throw as soon as it passes MAX_IMAGE_BYTES. */
async function readBodyWithLimit(url: string, response: Response): Promise<Buffer> {
  const declaredBytes = Number(response.headers.get("content-length") ?? 0);
  if (declaredBytes > MAX_IMAGE_BYTES) {
    throw new Error(`refusing ${url}: ${declaredBytes} bytes > MAX_IMAGE_BYTES`);
  }
  if (!response.body) {
    return Buffer.alloc(0);
  }

  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > MAX_IMAGE_BYTES) {
      await reader.cancel();
      throw new Error(`refusing ${url}: body exceeded MAX_IMAGE_BYTES`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/**
 * Download `url` and normalize+store it, or return `null` if it's a
 * near-duplicate (by perceptual hash) of an already-stored image for the
 * same business — `existingHashes` is whatever `business_media.phash`
 * values `db/queries.ts`'s `listBusinessMedia` already has on file.
 * Untrusted input: only public http(s) URLs, only raster image types, at most
 * MAX_IMAGE_BYTES, and every decode capped by SHARP_INPUT_OPTIONS.
 */
export async function downloadAndDedupe(
  url: string,
  businessDir: string,
  slug: string,
  existingHashes: string[],
  fetchImpl: typeof fetch = fetch,
): Promise<NormalizeResult | null> {
  assertSafeImageUrl(url);
  const response = await fetchImpl(url, { redirect: "follow" });
  // A redirect may have landed somewhere else: check the final address too.
  if (response.url) {
    assertSafeImageUrl(response.url);
  }
  if (!response.ok) {
    throw new Error(`failed to download ${url}: ${response.status}`);
  }
  assertImageContentType(url, response);
  const buffer = await readBodyWithLimit(url, response);
  const hash = await averageHash(buffer);
  if (existingHashes.some((existing) => isDuplicateHash(hash, existing))) {
    return null;
  }
  return normalizeAndStore(buffer, businessDir, slug);
}
