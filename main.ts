// Draw the Cutest Puppy — a code-drawn 1024x1024 puppy portrait.
//
// Pure Node.js stdlib only (node:zlib for the PNG encoder). No network, no
// external assets, no copied artwork: every pixel is rasterized from shapes
// (ellipses, hearts, stars, bezier strokes) with a tiny supersampled
// software renderer. Fully deterministic: fixed constants only, no
// Date/Math.random, so two runs write byte-identical files.
//
// Run:  node main.ts          (Node >= 22.6; Node 22.18+ runs .ts as-is)
// Output: /output/entry.png   (or $OUTPUT_PATH when set)

import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

// ---------------------------------------------------------------- canvas
const W = 1024;
const H = 1024;
const SS = 2; // 2x supersampling for smooth anti-aliased edges
const SW = W * SS;
const SH = H * SS;
const buf = new Uint8ClampedArray(SW * SH * 4);

type RGBA = [number, number, number, number]; // r,g,b 0..255, a 0..1
type ColorFn = (x: number, y: number) => RGBA;

const clamp = (v: number, lo: number, hi: number) =>
  v < lo ? lo : v > hi ? hi : v;
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (t: number) => {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
};

// Paint one sub-pixel (sx, sy are supersampled coords) with src-over blend.
function paint(sx: number, sy: number, r: number, g: number, b: number, a: number): void {
  if (a <= 0) return;
  if (sx < 0 || sy < 0 || sx >= SW || sy >= SH) return;
  const i = (sy * SW + sx) * 4;
  const da = buf[i + 3] / 255;
  const na = a + da * (1 - a);
  if (na <= 0) return;
  buf[i] = Math.round((r * a + buf[i] * da * (1 - a)) / na);
  buf[i + 1] = Math.round((g * a + buf[i + 1] * da * (1 - a)) / na);
  buf[i + 2] = Math.round((b * a + buf[i + 2] * da * (1 - a)) / na);
  buf[i + 3] = Math.round(na * 255);
}

// Iterate sub-pixels inside a 1024-space bounding box, calling fn(cx, cy, sx, sy)
// with the pixel centre in 1024-space coordinates.
function eachPixel(
  x0: number, y0: number, x1: number, y1: number,
  fn: (cx: number, cy: number, sx: number, sy: number) => void,
): void {
  const sx0 = Math.max(0, Math.floor(x0 * SS));
  const sy0 = Math.max(0, Math.floor(y0 * SS));
  const sx1 = Math.min(SW - 1, Math.ceil(x1 * SS));
  const sy1 = Math.min(SH - 1, Math.ceil(y1 * SS));
  for (let sy = sy0; sy <= sy1; sy++) {
    const cy = (sy + 0.5) / SS;
    for (let sx = sx0; sx <= sx1; sx++) {
      fn((sx + 0.5) / SS, cy, sx, sy);
    }
  }
}

function asFn(c: RGBA | ColorFn): ColorFn {
  return typeof c === "function" ? c : () => c;
}

// Filled (possibly rotated) ellipse. `soft` (0..1) fades the alpha out over
// the outer `soft` fraction of the radius — used for blush and shadows.
function ellipse(
  cx: number, cy: number, rx: number, ry: number,
  color: RGBA | ColorFn, rot = 0, soft = 0,
): void {
  const cf = asFn(color);
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  const ex = Math.abs(rx * cos) + Math.abs(ry * sin);
  const ey = Math.abs(rx * sin) + Math.abs(ry * cos);
  eachPixel(cx - ex, cy - ey, cx + ex, cy + ey, (x, y, sx, sy) => {
    const dx = x - cx;
    const dy = y - cy;
    const lx = dx * cos + dy * sin;
    const ly = -dx * sin + dy * cos;
    const t = (lx * lx) / (rx * rx) + (ly * ly) / (ry * ry);
    if (t > 1) return;
    const [r, g, b, a] = cf(x, y);
    const fade = soft > 0 ? smooth((1 - Math.sqrt(t)) / soft) : 1;
    paint(sx, sy, r, g, b, a * fade);
  });
}

const circle = (cx: number, cy: number, r: number, color: RGBA | ColorFn, soft = 0) =>
  ellipse(cx, cy, r, r, color, 0, soft);

// Rounded rectangle (axis-aligned), for the scarf tails.
function roundRect(
  x0: number, y0: number, x1: number, y1: number, rad: number,
  color: RGBA | ColorFn, rot = 0, rcx = 0, rcy = 0,
): void {
  const cf = asFn(color);
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const hw = (x1 - x0) / 2;
  const hh = (y1 - y0) / 2;
  const ex = Math.abs(hw * cos) + Math.abs(hh * sin);
  const ey = Math.abs(hw * sin) + Math.abs(hh * cos);
  eachPixel(cx - ex, cy - ey, cx + ex, cy + ey, (x, y, sx, sy) => {
    const dx = x - rcx;
    const dy = y - rcy;
    const lx = dx * cos + dy * sin + rcx - cx;
    const ly = -dx * sin + dy * cos + rcy - cy;
    const qx = Math.abs(lx) - (hw - rad);
    const qy = Math.abs(ly) - (hh - rad);
    const d = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - rad;
    if (d > 0) return;
    const [r, g, b, a] = cf(x, y);
    paint(sx, sy, r, g, b, a);
  });
}

// Filled triangle via barycentric test.
function triangle(
  x0: number, y0: number, x1: number, y1: number, x2: number, y2: number,
  color: RGBA | ColorFn,
): void {
  const cf = asFn(color);
  const minX = Math.min(x0, x1, x2);
  const maxX = Math.max(x0, x1, x2);
  const minY = Math.min(y0, y1, y2);
  const maxY = Math.max(y0, y1, y2);
  const d = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2);
  eachPixel(minX, minY, maxX, maxY, (x, y, sx, sy) => {
    const a = ((y1 - y2) * (x - x2) + (x2 - x1) * (y - y2)) / d;
    const b = ((y2 - y0) * (x - x2) + (x0 - x2) * (y - y2)) / d;
    const c = 1 - a - b;
    if (a < 0 || b < 0 || c < 0) return;
    const [r, g, b2, al] = cf(x, y);
    paint(sx, sy, r, g, b2, al);
  });
}

// Filled heart, centred at (cx, cy), size s = half-width in px.
// Two round lobes on top plus a triangle point below: a classic heart.
function heart(cx: number, cy: number, s: number, color: RGBA | ColorFn): void {
  circle(cx - 0.34 * s, cy - 0.26 * s, 0.38 * s, color);
  circle(cx + 0.34 * s, cy - 0.26 * s, 0.38 * s, color);
  triangle(
    cx - 0.70 * s, cy - 0.18 * s,
    cx + 0.70 * s, cy - 0.18 * s,
    cx, cy + 0.78 * s,
    color,
  );
}

// Four-point sparkle star.
function star4(cx: number, cy: number, s: number, color: RGBA | ColorFn): void {
  const cf = asFn(color);
  eachPixel(cx - s, cy - s, cx + s, cy + s, (x, y, sx, sy) => {
    const u = Math.abs((x - cx) / s);
    const v = Math.abs((y - cy) / s);
    if (Math.pow(u, 0.55) + Math.pow(v, 0.55) > 1) return;
    const [r, g, b, a] = cf(x, y);
    paint(sx, sy, r, g, b, a);
  });
}

// Stroke a quadratic bezier with round caps: sample it as small discs.
function strokeQuad(
  x0: number, y0: number, cx: number, cy: number, x1: number, y1: number,
  width: number, color: RGBA,
): void {
  const steps = 64;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const mt = 1 - t;
    const x = mt * mt * x0 + 2 * mt * t * cx + t * t * x1;
    const y = mt * mt * y0 + 2 * mt * t * cy + t * t * y1;
    circle(x, y, width / 2, color);
  }
}

// Lower half of an ellipse only (for the open smiling mouth).
function lowerHalfEllipse(
  cx: number, cy: number, rx: number, ry: number, color: RGBA,
): void {
  eachPixel(cx - rx, cy, cx + rx, cy + ry, (x, y, sx, sy) => {
    const t = ((x - cx) * (x - cx)) / (rx * rx) + ((y - cy) * (y - cy)) / (ry * ry);
    if (t > 1 || y < cy) return;
    paint(sx, sy, color[0], color[1], color[2], color[3]);
  });
}

// ---------------------------------------------------------------- palette
const FUR: RGBA = [233, 176, 107, 1];       // warm golden tan
const FUR_DARK: RGBA = [198, 138, 69, 1];   // deeper tan shading
const FUR_LIGHT: RGBA = [246, 206, 150, 1]; // light fur highlight
const EAR: RGBA = [146, 96, 52, 1];         // floppy ear brown
const EAR_INNER: RGBA = [190, 138, 88, 1];  // ear inner
const CREAM: RGBA = [255, 243, 220, 1];     // muzzle / chest cream
const NOSE: RGBA = [217, 95, 115, 1];       // tiny pink nose
const MOUTH: RGBA = [107, 58, 46, 1];       // dark mouth
const TONGUE: RGBA = [242, 139, 160, 1];    // pink tongue
const EYE: RGBA = [43, 26, 18, 1];          // glossy dark eye
const SCARF: RGBA = [217, 79, 79, 1];       // little red scarf
const SCARF_DARK: RGBA = [183, 58, 58, 1];
const BALL: RGBA = [228, 87, 79, 1];        // red ball
const INK: RGBA = [96, 58, 38, 1];          // warm outline brown

// Gentle radial fur gradient: lighter toward the top-centre of the head.
const furGrad: ColorFn = (x, y) => {
  const t = clamp(((x - 512) * (x - 512)) / (300 * 300) + ((y - 380) * (y - 380)) / (300 * 300), 0, 1);
  return [Math.round(lerp(246, 214, t)), Math.round(lerp(206, 158, t)), Math.round(lerp(150, 94, t)), 1];
};

// Vertical background gradient: warm cream to soft peach.
const bgGrad: ColorFn = (_x, y) => {
  const t = clamp(y / H, 0, 1);
  return [255, Math.round(lerp(247, 223, t)), Math.round(lerp(232, 181, t)), 1];
};

// ---------------------------------------------------------------- scene
function draw(): void {
  // Background + soft peach glow behind the puppy.
  eachPixel(0, 0, W, H, (x, y, sx, sy) => {
    const [r, g, b] = bgGrad(x, y);
    paint(sx, sy, r, g, b, 1);
  });
  ellipse(512, 470, 430, 420, [255, 233, 201, 0.8], 0, 1); // glow

  // Floating hearts and sparkles (fixed positions — deterministic).
  heart(196, 218, 30, [245, 168, 181, 0.9]);
  heart(836, 196, 24, [245, 168, 181, 0.85]);
  heart(884, 392, 17, [245, 168, 181, 0.8]);
  heart(140, 420, 15, [245, 168, 181, 0.75]);
  star4(300, 132, 16, [255, 214, 130, 0.95]);
  star4(724, 128, 13, [255, 214, 130, 0.9]);
  star4(896, 560, 14, [255, 214, 130, 0.85]);
  star4(128, 620, 12, [255, 214, 130, 0.8]);
  star4(636, 84, 10, [255, 214, 130, 0.85]);

  // Soft ground shadow.
  ellipse(512, 918, 330, 52, [120, 70, 40, 0.20], 0, 0.9);

  // ---- body (sitting pup, mostly hidden behind the big head)
  ellipse(512, 838, 212, 148, FUR);
  ellipse(512, 846, 132, 108, CREAM); // chest patch

  // ---- floppy ears (behind the head so their tops tuck under it)
  ellipse(246, 500, 96, 196, EAR, 0.42);
  ellipse(778, 500, 96, 196, EAR, -0.42);
  ellipse(262, 520, 56, 138, EAR_INNER, 0.42);
  ellipse(762, 520, 56, 138, EAR_INNER, -0.42);

  // ---- big head
  ellipse(512, 470, 302, 272, furGrad);
  // forehead tuft: three little fur spikes on top
  ellipse(470, 214, 34, 46, FUR, -0.25);
  ellipse(512, 202, 36, 50, FUR_LIGHT, 0);
  ellipse(554, 214, 34, 46, FUR, 0.25);

  // ---- muzzle (two-lobe cream patch)
  ellipse(448, 596, 98, 76, CREAM);
  ellipse(576, 596, 98, 76, CREAM);
  ellipse(512, 622, 118, 62, CREAM);

  // ---- blush cheeks (a touch stronger so they read at a glance)
  ellipse(352, 542, 48, 32, [242, 160, 168, 0.65], 0, 0.9);
  ellipse(672, 542, 48, 32, [242, 160, 168, 0.65], 0, 0.9);

  // ---- huge glossy eyes
  for (const ex of [398, 626]) {
    circle(ex, 428, 66, [255, 255, 255, 1]); // white rim so eyes pop
    circle(ex, 428, 61, EYE);
    circle(ex - 20, 404, 21, [255, 255, 255, 1]); // big highlight
    circle(ex + 18, 448, 9, [255, 255, 255, 0.9]); // small highlight
    circle(ex - 2, 396, 5, [255, 255, 255, 0.9]); // sparkle dot
  }
  // happy raised eyebrow arcs
  strokeQuad(352, 348, 398, 330, 444, 350, 8, FUR_DARK);
  strokeQuad(580, 350, 626, 330, 672, 348, 8, FUR_DARK);

  // ---- tiny pink nose + philtrum
  ellipse(512, 552, 46, 32, NOSE);
  ellipse(512, 546, 30, 16, [232, 122, 140, 1]); // nose top sheen
  circle(496, 544, 7, [255, 255, 255, 0.95]); // nose highlight
  strokeQuad(512, 582, 512, 596, 512, 608, 7, MOUTH); // philtrum

  // ---- open smile with tongue
  lowerHalfEllipse(512, 604, 58, 34, MOUTH);
  ellipse(512, 636, 34, 26, TONGUE);
  strokeQuad(512, 612, 512, 636, 512, 652, 5, [214, 110, 128, 1]); // tongue line
  strokeQuad(456, 606, 478, 620, 512, 622, 7, MOUTH); // left smile corner
  strokeQuad(568, 606, 546, 620, 512, 622, 7, MOUTH); // right smile corner

  // ---- little red scarf around the neck: one soft band, a knot, and two
  // tails hanging at clearly different angles onto the chest.
  ellipse(512, 740, 216, 62, SCARF);
  ellipse(512, 772, 196, 30, SCARF_DARK, 0, 0.85); // soft drape shadow
  circle(570, 746, 34, SCARF_DARK); // knot
  circle(570, 746, 24, SCARF);
  roundRect(596, 766, 650, 860, 22, SCARF, 0.22, 623, 813); // tail 1 (right)
  roundRect(522, 766, 566, 848, 20, SCARF_DARK, -0.12, 544, 807); // tail 2 (left)

  // ---- little ball (drawn first so the paw rests ON TOP of it)
  circle(712, 906, 82, BALL);
  // white curved stripe clipped to the ball: paint stripe, then re-paint the
  // ball colour outside the circle by drawing the stripe as an ellipse band
  // whose points must also be inside the ball circle.
  eachPixel(630, 824, 794, 988, (x, y, sx, sy) => {
    const inBall = ((x - 712) * (x - 712) + (y - 906) * (y - 906)) / (82 * 82) <= 1;
    if (!inBall) return;
    // diagonal white band across the ball
    const d = (x - 712) * 0.7071 + (y - 906) * 0.7071;
    if (Math.abs(d) < 20) paint(sx, sy, 255, 250, 240, 1);
  });
  circle(682, 872, 16, [255, 255, 255, 0.9]); // ball highlight
  // ball outline
  for (let a = 0; a < Math.PI * 2; a += 0.01) {
    const x = 712 + Math.cos(a) * 80;
    const y = 906 + Math.sin(a) * 80;
    circle(x, y, 3, [178, 58, 52, 1]);
  }

  // ---- front paws (right paw rests on the ball)
  ellipse(392, 892, 72, 56, FUR);
  ellipse(392, 884, 58, 40, CREAM); // paw top cream
  ellipse(640, 868, 72, 56, FUR); // right paw, resting on the ball
  ellipse(640, 860, 58, 40, CREAM);
  // toe lines
  strokeQuad(372, 872, 372, 892, 372, 910, 5, INK);
  strokeQuad(412, 872, 412, 892, 412, 910, 5, INK);
  strokeQuad(620, 848, 620, 868, 620, 886, 5, INK);
  strokeQuad(660, 848, 660, 868, 660, 886, 5, INK);
}

// ---------------------------------------------------------------- PNG out
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c >>> 0;
}
function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

function encodePNG(): Uint8Array {
  // Box-downsample the 2x buffer to 1024x1024 RGBA.
  const raw = new Uint8Array(H * (1 + W * 4));
  for (let y = 0; y < H; y++) {
    raw[y * (1 + W * 4)] = 0; // filter: None
    for (let x = 0; x < W; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let dy = 0; dy < SS; dy++) {
        for (let dx = 0; dx < SS; dx++) {
          const i = ((y * SS + dy) * SW + (x * SS + dx)) * 4;
          r += buf[i]; g += buf[i + 1]; b += buf[i + 2]; a += buf[i + 3];
        }
      }
      const o = y * (1 + W * 4) + 1 + x * 4;
      raw[o] = Math.round(r / 4);
      raw[o + 1] = Math.round(g / 4);
      raw[o + 2] = Math.round(b / 4);
      raw[o + 3] = Math.round(a / 4);
    }
  }
  const idat = deflateSync(raw, { level: 9 });
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, W);
  dv.setUint32(4, H);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type RGBA
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const parts = [sig, chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", new Uint8Array(0))];
  const total = parts.reduce((s, p) => s + p.length, 0);
  const png = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { png.set(p, off); off += p.length; }
  return png;
}

// ---------------------------------------------------------------- main
draw();
const png = encodePNG();
const outPath = process.env.OUTPUT_PATH ?? "/output/entry.png";
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, png);
console.log(`wrote ${outPath} (${png.length} bytes, ${W}x${H})`);
