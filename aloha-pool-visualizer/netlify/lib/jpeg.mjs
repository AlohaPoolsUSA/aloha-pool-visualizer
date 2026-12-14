import sharp from "sharp";

// Web JPEG for the link sales will open. Target about 200 to 400 KB.
// A very simple picture may land under 200 KB. That is still a normal JPEG.

const MIN_BYTES = 200 * 1024;
const MAX_BYTES = 400 * 1024;
const MAX_EDGE = 1600;

function pipeline(input, width, height, quality, mozjpeg) {
  return sharp(input, { failOn: "error", limitInputPixels: 20000000, animated: false })
    .rotate()
    .resize({ width, height, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality, mozjpeg, chromaSubsampling: "4:2:0" })
    .toBuffer();
}

async function encode(input, width, height, quality) {
  try {
    return await pipeline(input, width, height, quality, true);
  } catch (e) {
    return pipeline(input, width, height, quality, false);
  }
}

export async function toWebJpeg(input) {
  const meta = await sharp(input, { failOn: "error", limitInputPixels: 20000000, animated: false }).metadata();
  let width = meta.width || MAX_EDGE;
  let height = meta.height || MAX_EDGE;
  const edge = Math.max(width, height);
  if (edge > MAX_EDGE) {
    const scale = MAX_EDGE / edge;
    width = Math.max(1, Math.round(width * scale));
    height = Math.max(1, Math.round(height * scale));
  }

  let best = await encode(input, width, height, 82);
  if (best.length > MAX_BYTES) {
    const qualities = [74, 66, 58, 50, 42, 35];
    for (const quality of qualities) {
      if (best.length <= MAX_BYTES) break;
      best = await encode(input, width, height, quality);
    }
  }
  let currentEdge = Math.max(width, height);
  while (best.length > MAX_BYTES && currentEdge > 720) {
    currentEdge = Math.round(currentEdge * 0.85);
    const scale = currentEdge / Math.max(width, height);
    best = await encode(
      input,
      Math.max(1, Math.round(width * scale)),
      Math.max(1, Math.round(height * scale)),
      64
    );
  }
  if (best.length < MIN_BYTES) {
    const richer = await encode(input, width, height, 90);
    if (richer.length <= MAX_BYTES && richer.length > best.length) best = richer;
  }
  if (best.length < 100 || best[0] !== 0xff || best[1] !== 0xd8) {
    throw new Error("jpeg-encode");
  }
  return best;
}
