export type SelectionRect = {
  left: number;
  top: number;
  width: number;
  height: number;
  viewportWidth: number;
  viewportHeight: number;
};

/** Crop a locally captured viewport screenshot to a CSS-pixel selection. */
export async function cropScreenshotToSelection(dataUrl: string, selection: SelectionRect): Promise<string> {
  if (!selection || selection.width < 1 || selection.height < 1 || selection.viewportWidth < 1 || selection.viewportHeight < 1) {
    throw new Error("The selected region is too small to capture.");
  }
  const image = new Image();
  image.src = dataUrl;
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error("Could not decode the captured screenshot."));
  });

  const scaleX = image.naturalWidth / selection.viewportWidth;
  const scaleY = image.naturalHeight / selection.viewportHeight;
  const sx = Math.max(0, Math.round(selection.left * scaleX));
  const sy = Math.max(0, Math.round(selection.top * scaleY));
  const sw = Math.min(image.naturalWidth - sx, Math.round(selection.width * scaleX));
  const sh = Math.min(image.naturalHeight - sy, Math.round(selection.height * scaleY));
  if (sw < 1 || sh < 1) throw new Error("The selected region is outside the captured viewport.");

  const canvas = document.createElement("canvas");
  canvas.width = sw;
  canvas.height = sh;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Screenshot cropping is unavailable in this browser.");
  context.drawImage(image, sx, sy, sw, sh, 0, 0, sw, sh);
  return canvas.toDataURL("image/png");
}
