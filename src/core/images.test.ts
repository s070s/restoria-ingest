import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import sharp from "sharp";
import {
  averageHash,
  downloadAndDedupe,
  hammingDistance,
  isDuplicateHash,
  normalizeAndStore,
  TEMPLATE_MASTER_WIDTH,
} from "./images.js";

function makeTestImage(
  width: number,
  height: number,
  color: { r: number; g: number; b: number },
): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: color } }).jpeg().toBuffer();
}

/** A solid color is a degenerate case for `averageHash` — every pixel
 * equals the mean exactly, so it hashes to all-1s regardless of which
 * color it is. Real "is this a different photo" comparisons need actual
 * spatial variation, hence this small procedural gradient instead. */
function makeGradientImage(width: number, height: number, seed: number): Promise<Buffer> {
  const channels = 3;
  const raw = Buffer.alloc(width * height * channels);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = (y * width + x) * channels;
      const value = (x * 3 + y * 5 + seed * 97) % 256;
      raw[index] = value;
      raw[index + 1] = (value + 85) % 256;
      raw[index + 2] = (value + 170) % 256;
    }
  }
  return sharp(raw, { raw: { width, height, channels } }).jpeg().toBuffer();
}

function toBodyInit(buffer: Buffer): Blob {
  return new Blob([Uint8Array.from(buffer)]);
}

function withTempDir<T>(run: (dir: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(path.join(tmpdir(), "restoria-ingest-images-"));
  return run(dir).finally(() => rmSync(dir, { recursive: true, force: true }));
}

test("averageHash is stable across a byte-identical re-download", async () => {
  const image = await makeTestImage(64, 64, { r: 200, g: 50, b: 50 });
  const hashA = await averageHash(image);
  const hashB = await averageHash(Buffer.from(image));
  assert.equal(hashA, hashB);
});

test("isDuplicateHash: a re-encoded (different JPEG quality) copy of the same image is a duplicate", async () => {
  const original = await makeTestImage(64, 64, { r: 10, g: 200, b: 10 });
  const reencoded = await sharp(original).jpeg({ quality: 60 }).toBuffer();
  const hashA = await averageHash(original);
  const hashB = await averageHash(reencoded);
  assert.ok(isDuplicateHash(hashA, hashB), `expected ${hashA} and ${hashB} to be near-duplicates`);
});

test("isDuplicateHash rejects two visually distinct images", async () => {
  const imageA = await makeGradientImage(64, 64, 1);
  const imageB = await makeGradientImage(64, 64, 11);
  const hashA = await averageHash(imageA);
  const hashB = await averageHash(imageB);
  assert.equal(isDuplicateHash(hashA, hashB), false);
});

test("isDuplicateHash: the same gradient re-encoded at a different quality is still a duplicate", async () => {
  const original = await makeGradientImage(64, 64, 3);
  const reencoded = await sharp(original).jpeg({ quality: 40 }).toBuffer();
  const hashA = await averageHash(original);
  const hashB = await averageHash(reencoded);
  assert.ok(isDuplicateHash(hashA, hashB), `expected ${hashA} and ${hashB} to be near-duplicates`);
});

test("hammingDistance throws on mismatched hash lengths", () => {
  assert.throws(() => hammingDistance("ab", "abc"));
});

test("normalizeAndStore resizes an oversized image down to TEMPLATE_MASTER_WIDTH", () =>
  withTempDir(async (dir) => {
    const big = await makeTestImage(TEMPLATE_MASTER_WIDTH + 400, 900, { r: 100, g: 100, b: 100 });
    const result = await normalizeAndStore(big, dir, "gyros");
    assert.equal(result.width, TEMPLATE_MASTER_WIDTH);
    assert.ok(existsSync(result.filePath));
    assert.match(result.filePath, /gyros\.jpg$/);
  }));

test("normalizeAndStore never upscales a smaller source", () =>
  withTempDir(async (dir) => {
    const small = await makeTestImage(200, 150, { r: 5, g: 5, b: 5 });
    const result = await normalizeAndStore(small, dir, "small-photo");
    assert.equal(result.width, 200);
  }));

test("normalizeAndStore keeps each business under its own path prefix", () =>
  withTempDir(async (dir) => {
    const businessA = path.join(dir, "business-a");
    const businessB = path.join(dir, "business-b");
    const image = await makeTestImage(64, 64, { r: 1, g: 2, b: 3 });
    const a = await normalizeAndStore(image, businessA, "gyros");
    const b = await normalizeAndStore(image, businessB, "gyros");
    assert.notEqual(a.filePath, b.filePath);
    assert.ok(existsSync(a.filePath));
    assert.ok(existsSync(b.filePath));
  }));

test("downloadAndDedupe skips a near-duplicate of an already-stored hash", () =>
  withTempDir(async (dir) => {
    const image = await makeTestImage(64, 64, { r: 50, g: 150, b: 250 });
    const existingHash = await averageHash(image);
    const fakeFetch = (async () => new Response(toBodyInit(image), { status: 200 })) as unknown as typeof fetch;
    const result = await downloadAndDedupe(
      "https://example.test/photo.jpg",
      dir,
      "photo",
      [existingHash],
      fakeFetch,
    );
    assert.equal(result, null);
  }));

test("downloadAndDedupe stores a genuinely new image", () =>
  withTempDir(async (dir) => {
    const image = await makeTestImage(64, 64, { r: 250, g: 10, b: 10 });
    const fakeFetch = (async () => new Response(toBodyInit(image), { status: 200 })) as unknown as typeof fetch;
    const result = await downloadAndDedupe("https://example.test/photo2.jpg", dir, "photo2", [], fakeFetch);
    assert.ok(result);
    assert.ok(existsSync(result!.filePath));
  }));

test("downloadAndDedupe throws when the fetch fails", () =>
  withTempDir(async (dir) => {
    const fakeFetch = (async () => new Response(null, { status: 404 })) as unknown as typeof fetch;
    await assert.rejects(downloadAndDedupe("https://example.test/missing.jpg", dir, "x", [], fakeFetch));
  }));

test("an EXIF-rotated re-download of a stored image is a duplicate", () =>
  withTempDir(async (dir) => {
    const photo = await makeGradientImage(64, 48, 7);
    // Orientation 6 = "rotate 90° clockwise to display": same photo, stored sideways.
    const rotated = await sharp(photo).withMetadata({ orientation: 6 }).toBuffer();
    // The stored master is upright (rotation applied); the re-download is the same sideways file.
    const stored = await normalizeAndStore(rotated, dir, "first-download");
    const fakeFetch = (async () => new Response(toBodyInit(rotated), { status: 200 })) as unknown as typeof fetch;

    const result = await downloadAndDedupe("https://example.test/r.jpg", dir, "r", [stored.phash], fakeFetch);

    assert.equal(result, null);
  }));

test("normalizeAndStore reports the encoded width and height", () =>
  withTempDir(async (dir) => {
    const big = await makeTestImage(2400, 1600, { r: 200, g: 130, b: 70 });
    const result = await normalizeAndStore(big, dir, "big");
    assert.equal(result.width, 1600);
    assert.equal(result.height, 1067);
  }));
