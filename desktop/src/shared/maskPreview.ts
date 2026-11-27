import { clamp } from './math';
import { maskCoverage, type LocalMask, type MaskPoint } from './localMasks';

/** A bounded source-space display mask. Both overlay tools sample the same feathered coverage. */
export function maskPreview(mask: LocalMask, aspect: number, edge = 320) {
  const width = Math.max(1, Math.round(edge * Math.min(1, aspect)));
  const height = Math.max(1, Math.round(edge * Math.min(1, 1 / aspect)));
  let plane = new Float32Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    plane[y * width + x] = maskCoverage(mask, {x:(x+.5)/width, y:(y+.5)/height}, aspect);
  }
  const sigma = edge * mask.feather;
  if (sigma > .2) {
    const radius = Math.ceil(3 * sigma);
    const weights = Array.from({length:2*radius+1}, (_, i) => Math.exp(-((i-radius)**2) / (2*sigma*sigma)));
    const sum = weights.reduce((a,b) => a+b, 0);
    for (const horizontal of [true, false]) {
      const blurred = new Float32Array(plane.length);
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        let value = 0;
        for (let d = -radius; d <= radius; d++) {
          const xx = horizontal ? clamp(x+d, 0, width-1) : x;
          const yy = horizontal ? y : clamp(y+d, 0, height-1);
          value += plane[yy*width+xx]! * weights[d+radius]!;
        }
        blurred[y*width+x] = value / sum;
      }
      plane = blurred;
    }
  }
  return (p: MaskPoint) => {
    if (!(p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1)) return 0;
    return plane[Math.min(height-1, Math.floor(p.y*height))*width + Math.min(width-1, Math.floor(p.x*width))]!;
  };
}
