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
  const { data } = await sharp(buffer)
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
  const source = sharp(buffer).rotate();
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
  const filePath = path.join(businessDir, `${slug}.${extension}`);
  await writeFile(filePath, encoded);

  return {
    filePath,
    phash: await averageHash(encoded),
    width: info.width,
    height: info.height,
  };
}

/**
 * Download `url` and normalize+store it, or return `null` if it's a
 * near-duplicate (by perceptual hash) of an already-stored image for the
 * same business — `existingHashes` is whatever `business_media.phash`
 * values `db/queries.ts`'s `listBusinessMedia` already has on file.
 */
export async function downloadAndDedupe(
  url: string,
  businessDir: string,
  slug: string,
  existingHashes: string[],
  fetchImpl: typeof fetch = fetch,
): Promise<NormalizeResult | null> {
  const response = await fetchImpl(url);
  if (!response.ok) {
    throw new Error(`failed to download ${url}: ${response.status}`);
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  const hash = await averageHash(buffer);
  if (existingHashes.some((existing) => isDuplicateHash(hash, existing))) {
    return null;
  }
  return normalizeAndStore(buffer, businessDir, slug);
}
