/**
 * Site art that recipe pages put where the dish photo belongs when they have none. An import
 * keeps none of it, so a recipe without a photo of its own gets a generated one instead.
 */

/** Addresses that only ever serve site art, never a dish. */
const PLACEHOLDER_URLS: readonly RegExp[] = [
  // NYT Cooking: dish photos come from static01.nyt.com/images; /assets/ is the site's own art
  // (the "recipe-wallpaper" pattern in the JSON-LD of recipes without a photo, defaultOg.png).
  /^https?:\/\/cooking\.nytimes\.com\/assets\//i,
];

/**
 * Stored names of placeholders that reached recipes before the address check existed. A stored
 * name is a hash of the file's bytes, so the same placeholder always gets the same name.
 */
export const PLACEHOLDER_IMAGE_FILES: ReadonlySet<string> = new Set([
  // NYT Cooking recipe-wallpaper, its three crops (1200×675, 1200×900, 1200×1200).
  "4e3966f9-280d-5487-90bd-b8c35dc69535",
  "db3dcbed-bf19-51cf-b5fa-c3c1264f9a87",
  "b41a69e9-4639-5f4d-a601-f54a6d998298",
]);

export function isPlaceholderImageUrl(url: string): boolean {
  return PLACEHOLDER_URLS.some((pattern) => pattern.test(url));
}

/** Whether a stored image path (`/recipes/<id>/<name>.jpg`) is a known placeholder. */
export function isPlaceholderImageFile(imagePath: string): boolean {
  const name = imagePath
    .split("/")
    .pop()
    ?.replace(/\.[a-z]+$/i, "");

  return name !== undefined && PLACEHOLDER_IMAGE_FILES.has(name);
}
