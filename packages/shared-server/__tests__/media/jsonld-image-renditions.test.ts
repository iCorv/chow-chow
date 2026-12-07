// @vitest-environment node
/**
 * A JSON-LD image list can hold several crops of one photo, told apart only by the fragment of
 * their `@id` (NYT Cooking: `nyt://image/<id>#superJumbo`, `#videoSixteenByNineJumbo1600`, ...).
 * A recipe keeps the largest crop of each photo, not every crop.
 */
import { mkdtempSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const uploadsDir = mkdtempSync(path.join(os.tmpdir(), "jsonld-renditions-test-"));

vi.mock("@norish/config/env-config-server", () => ({
  SERVER_CONFIG: { UPLOADS_DIR: uploadsDir, MAX_IMAGE_FILE_SIZE: 5 * 1024 * 1024 },
}));
vi.mock("@norish/shared-server/config/server-config-loader", () => ({
  getMaxVideoFileSize: vi.fn(),
  getPageRenderersConfig: async () => ({ allowPrivateAddresses: true }),
}));
vi.mock("@norish/shared-server/logger", () => {
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };

  return { serverLogger: logger, createLogger: () => logger };
});

const { downloadAllImagesFromJsonLd, normalizeJsonLdImages } =
  await import("@norish/shared-server/media/storage");

const RECIPE_ID = "5b0c1f53-2f7a-4a43-8b0e-8f1d2b7c9a10";
const requested: string[] = [];
let server: http.Server;
let base: string;

beforeAll(async () => {
  server = http.createServer(async (request, response) => {
    requested.push(request.url ?? "");
    // A different colour per path, so no two downloads share a content hash.
    const shade = [...(request.url ?? "")].reduce((sum, ch) => (sum + ch.charCodeAt(0)) % 256, 0);
    const jpeg = await sharp({
      create: { width: 16, height: 16, channels: 3, background: { r: shade, g: 80, b: 40 } },
    })
      .jpeg()
      .toBuffer();

    response.setHeader("content-type", "image/jpeg");
    response.end(jpeg);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => server.close());

const crop = (photo: string, name: string, width: number, height: number) => ({
  "@id": `nyt://image/${photo}#${name}`,
  "@type": "ImageObject",
  url: `${base}/${photo}-${name}.jpg`,
  width: String(width),
  height: String(height),
});

describe("JSON-LD image renditions", () => {
  it("names the photo a crop belongs to, and nothing for a plain URL or a bare @id", () => {
    const candidates = normalizeJsonLdImages([
      crop("dish", "superJumbo", 2048, 1638),
      `${base}/plain.jpg`,
      { "@id": `${base}/bare.jpg` },
    ]);

    expect(candidates.map((c) => c.photo)).toEqual(["nyt://image/dish", undefined, undefined]);
  });

  it("downloads the largest crop of each photo once, and every other picture", async () => {
    requested.length = 0;

    const saved = await downloadAllImagesFromJsonLd(
      [
        crop("dish", "videoSixteenByNineJumbo1600", 1600, 900),
        crop("dish", "superJumbo", 2048, 1638),
        crop("dish", "mediumSquareAt3X", 1800, 1800),
        crop("step", "superJumbo", 1200, 800),
        crop("step", "thumbLarge", 150, 150),
        `${base}/plain.jpg`,
      ],
      RECIPE_ID,
      5
    );

    expect(saved).toHaveLength(3);
    expect(requested.sort()).toEqual(
      ["/dish-superJumbo.jpg", "/plain.jpg", "/step-superJumbo.jpg"].sort()
    );
  });
});
