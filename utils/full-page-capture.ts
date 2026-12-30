export type CaptureTile = {
  x: number;
  y: number;
};

export type FullPageCaptureLimits = {
  maxCanvasDimension?: number;
  maxPixels?: number;
  maxTiles?: number;
};

export type FullPageCapturePlan = {
  documentWidth: number;
  documentHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  scale: number;
  scaleY: number;
  outputWidth: number;
  outputHeight: number;
  tiles: CaptureTile[];
};

/**
 * Plan a bounded, overlap-free viewport-tile capture in CSS pixels.
 * The browser's actual scroll position is checked again before each tile.
 */
export function createFullPageCapturePlan(
  dimensions: {
    documentWidth: number;
    documentHeight: number;
    viewportWidth: number;
    viewportHeight: number;
    scale: number;
    scaleY?: number;
  },
  limits: FullPageCaptureLimits = {},
): FullPageCapturePlan {
  const { documentWidth, documentHeight, viewportWidth, viewportHeight, scale } = dimensions;
  const scaleY = dimensions.scaleY ?? scale;
  const maxCanvasDimension = limits.maxCanvasDimension ?? 8192;
  const maxPixels = limits.maxPixels ?? 24_000_000;
  const maxTiles = limits.maxTiles ?? 100;

  for (const [name, value] of Object.entries({
    documentWidth, documentHeight, viewportWidth, viewportHeight, scale, scaleY,
    maxCanvasDimension, maxPixels, maxTiles,
  })) {
    if (!Number.isFinite(value) || value <= 0) {
      throw new Error(`Full-page capture ${name} must be a positive finite number.`);
    }
  }

  const outputWidth = Math.ceil(documentWidth * scale);
  const outputHeight = Math.ceil(documentHeight * scaleY);
  if (outputWidth > maxCanvasDimension || outputHeight > maxCanvasDimension) {
    throw new Error(`This page is too large to capture safely (maximum dimension ${maxCanvasDimension}px).`);
  }
  if (outputWidth * outputHeight > maxPixels) {
    throw new Error(`This page is too large to capture safely (maximum ${maxPixels.toLocaleString()} pixels).`);
  }

  const positions = (total: number, viewport: number): number[] => {
    const last = Math.max(0, total - viewport);
    const values: number[] = [];
    for (let position = 0; position < last; position += viewport) values.push(position);
    if (values.at(-1) !== last) values.push(last);
    return values;
  };

  const xs = positions(documentWidth, viewportWidth);
  const ys = positions(documentHeight, viewportHeight);
  if (xs.length * ys.length > maxTiles) {
    throw new Error(`This page needs too many screenshot tiles (maximum ${maxTiles}).`);
  }

  const tiles = ys.flatMap((y) => xs.map((x) => ({ x, y })));
  return {
    documentWidth, documentHeight, viewportWidth, viewportHeight, scale, scaleY,
    outputWidth, outputHeight, tiles,
  };
}
