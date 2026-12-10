// @vitest-environment node
/**
 * NYT Cooking puts a patterned wallpaper in the JSON-LD `image` of recipes it has no photo for.
 * An import keeps none of it, so the recipe gets a generated picture instead.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@norish/config/env-config-server", () => ({
  SERVER_CONFIG: { UPLOADS_DIR: "/tmp/placeholder-images-test", MAX_IMAGE_FILE_SIZE: 1024 },
}));
vi.mock("@norish/shared-server/config/server-config-loader", () => ({
  getMaxVideoFileSize: vi.fn(),
  getPageRenderersConfig: async () => ({ allowPrivateAddresses: true }),
}));
vi.mock("@norish/shared-server/logger", () => {
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };

  return { serverLogger: logger, createLogger: () => logger };
});

const { hasOnlyPlaceholderImages, isPlaceholderImageFile, isPlaceholderImageUrl } =
  await import("@norish/shared-server/media/placeholder-images");
const { normalizeJsonLdImages } = await import("@norish/shared-server/media/storage");

const wallpaper = (size: string) => ({
  "@type": "ImageObject",
  contentUrl: `https://cooking.nytimes.com/assets/recipe-wallpaper/wallpaper-${size}.png`,
  url: `https://cooking.nytimes.com/assets/recipe-wallpaper/wallpaper-${size}.png`,
  width: size.split("x")[0],
  height: size.split("x")[1],
});

describe("placeholder images", () => {
  it("knows NYT Cooking's site art and not its dish photos", () => {
    expect(
      isPlaceholderImageUrl(
        "https://cooking.nytimes.com/assets/recipe-wallpaper/wallpaper-1200x675.png"
      )
    ).toBe(true);
    expect(isPlaceholderImageUrl("https://cooking.nytimes.com/assets/defaultOg.png")).toBe(true);
    expect(
      isPlaceholderImageUrl(
        "https://static01.nyt.com/images/2015/07/07/dining/tomato-jam/tomato-jam-superJumbo.jpg"
      )
    ).toBe(false);
  });

  it("leaves no candidate from a JSON-LD image list of wallpapers only", () => {
    expect(
      normalizeJsonLdImages([wallpaper("1200x675"), wallpaper("1200x900"), wallpaper("1200x1200")])
    ).toEqual([]);
  });

  it("keeps the dish photo next to a wallpaper", () => {
    const photo = "https://static01.nyt.com/images/2015/07/07/dining/jam/jam-superJumbo.jpg";

    expect(normalizeJsonLdImages([wallpaper("1200x675"), photo]).map((c) => c.url)).toEqual([
      photo,
    ]);
  });

  it("tells a JSON-LD image of placeholders only from one with a photo", () => {
    const photo = "https://static01.nyt.com/images/2015/07/07/dining/jam/jam-superJumbo.jpg";

    expect(hasOnlyPlaceholderImages([wallpaper("1200x675"), wallpaper("1200x900")])).toBe(true);
    expect(hasOnlyPlaceholderImages([wallpaper("1200x675"), photo])).toBe(false);
    expect(hasOnlyPlaceholderImages(photo)).toBe(false);
    expect(hasOnlyPlaceholderImages(undefined)).toBe(false);
    expect(hasOnlyPlaceholderImages([])).toBe(false);
  });

  it("recognises a stored placeholder by its file name", () => {
    expect(
      isPlaceholderImageFile("/recipes/95b31c3f/4e3966f9-280d-5487-90bd-b8c35dc69535.jpg")
    ).toBe(true);
    expect(
      isPlaceholderImageFile("/recipes/95b31c3f/0a1b2c3d-0000-5000-8000-000000000000.jpg")
    ).toBe(false);
  });
});
