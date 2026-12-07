// Reads a map picture into the grayscale form the grid detection works on.
import type { GrayImage } from "./gridDetect";

/** Loads a picture from a same-origin URL and converts it to grayscale (Rec. 601 luma weights, the
 * standard conversion for 8-bit video and images).
 * @param url The picture's serve URL.
 * @returns The grayscale picture, or `null` when it cannot be loaded or read.
 * @example
 * ```
 * const gray = await loadGrayscale("/api/assets/00000000-0000-0000-0000-000000000001");
 * ```
 */
export async function loadGrayscale(url: string): Promise<GrayImage | null> {
  const img = new Image();
  img.src = url;
  try {
    await img.decode();
  } catch {
    return null;
  }
  const canvas = document.createElement("canvas");
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const g = canvas.getContext("2d", { willReadFrequently: true });
  if (!g || canvas.width === 0 || canvas.height === 0) return null;
  g.drawImage(img, 0, 0);
  const rgba = g.getImageData(0, 0, canvas.width, canvas.height).data;
  const data = new Uint8Array(canvas.width * canvas.height);
  for (let i = 0; i < data.length; i++) data[i] = 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2];
  return { width: canvas.width, height: canvas.height, data };
}
