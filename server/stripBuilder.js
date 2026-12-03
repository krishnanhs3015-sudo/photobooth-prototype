// stripBuilder.js
// Backend area. Turns a set of participant photos into one combined image.
// This is the file to open when you want to change the STRIP LAYOUT
// (spacing, borders, sizes). Festive frame artwork comes from the theme
// (see themeStore.js and the /admin page), not from this file.

const sharp = require("sharp");
const themeStore = require("./themeStore");

// Photo shapes people can pick: width x height of each photo on the strip
const SHAPES = { square: [320, 320], landscape: [320, 240], portrait: [320, 427] };
const GAP = 12;
const PADDING = 24;
// Theme artwork is designed at these sizes (see README "Designing a theme")
const FOOTER_W = 1200, FOOTER_H = 240, CORNER = 160, SAFE_W = 600;
// The date is written in the bottom DATE_BAND px of the footer (design size), DATE_SIZE px tall
const DATE_BAND = 64, DATE_SIZE = 36;
const dateText = (d) => d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

const hexToRgb = (hex) => {
  const n = parseInt(String(hex || "#ffffff").slice(1), 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, alpha: 1 };
};

/**
 * rows: one row per shot, each row an array of photos (one per person), e.g.
 *   [[ana1, ben1, cy1],
 *    [ana2, ben2, cy2]]
 * Solo is just one person: [[me1], [me2], [me3], [me4]].
 * Each photo is a data URL ("data:image/jpeg;base64,....").
 * theme: a theme from themeStore (optional). Its frame colour, tiled pattern,
 * footer banner and corner pieces are drawn around the photos, and today's date on the footer.
 * Single-person strips use the theme's solo footer (600x240) if it has one.
 * shape: "square" | "landscape" | "portrait" (see SHAPES).
 * design: id of a strip design (from any theme); used when it has one window per shot.
 * Returns a Buffer (PNG) of the combined strip.
 */
async function buildStrip(rows, theme, { shape = "square", design: designId = null, date = new Date() } = {}) {
  const found = themeStore.findDesign(designId);
  if (found && found.design.windows.length === rows.length) return buildDesignStrip(rows, found.theme, found.design);
  const [CELL_WIDTH, CELL_HEIGHT] = Object.hasOwn(SHAPES, shape) ? SHAPES[shape] : SHAPES.square;
  const columns = Math.max(...rows.map((row) => row.length));
  const frame = theme?.frame || {};
  const file = (name) => themeStore.filePath(theme.id, name);

  const width = columns * CELL_WIDTH + (columns + 1) * GAP + PADDING * 2;
  const photosHeight = rows.length * CELL_HEIGHT + (rows.length + 1) * GAP + PADDING * 2;
  // Narrow strips shrink the artwork so the footer's middle 600px always fits
  const scale = Math.min(1, width / SAFE_W);

  const footerHeight = frame.footer || frame.soloFooter ? Math.round(FOOTER_H * scale) : 0;
  let footer = null;
  if (columns === 1 && frame.soloFooter) {
    footer = await sharp(file("soloFooter.png")).resize(width, footerHeight, { fit: "fill" }).toBuffer();
  } else if (frame.footer) {
    const fw = Math.round(FOOTER_W * scale);
    footer = await sharp(file("footer.png")).resize(fw, Math.round(FOOTER_H * scale), { fit: "fill" }).toBuffer();
    if (fw > width) {
      footer = await sharp(footer).extract({ left: Math.floor((fw - width) / 2), top: 0, width, height: Math.round(FOOTER_H * scale) }).toBuffer();
    }
  }
  // The footer replaces the bottom padding
  const height = footerHeight ? photosHeight - PADDING + footerHeight : photosHeight;

  const composites = [];
  if (frame.pattern) composites.push({ input: file("pattern.png"), tile: true, left: 0, top: 0 });

  for (let r = 0; r < rows.length; r++) {
    for (let c = 0; c < rows[r].length; c++) {
      const x = PADDING + GAP + c * (CELL_WIDTH + GAP);
      const y = PADDING + GAP + r * (CELL_HEIGHT + GAP);

      const base64Data = rows[r][c].replace(/^data:[^,]*,/, "");
      const resized = await sharp(Buffer.from(base64Data, "base64"))
        .resize(CELL_WIDTH, CELL_HEIGHT, { fit: "cover" })
        .toBuffer();

      composites.push({ input: resized, left: x, top: y });
    }
  }

  if (footer) {
    const fw = (await sharp(footer).metadata()).width;
    composites.push({ input: footer, left: Math.max(0, Math.round((width - fw) / 2)), top: height - footerHeight });
  }

  if (footerHeight && frame.showDate) {
    const size = Math.round(DATE_SIZE * scale);
    const fontfile = await themeStore.fontFile(theme);
    const text = await sharp({
      text: {
        text: `<span foreground="${frame.dateColor || "#ffffff"}">${dateText(date)}</span>`,
        font: `${fontfile ? theme.font : "sans bold"} ${size}`,
        ...(fontfile && { fontfile }),
        rgba: true,
        dpi: 72,
      },
    }).png().toBuffer();
    const m = await sharp(text).metadata();
    const band = Math.round(DATE_BAND * scale);
    composites.push({
      input: text,
      left: Math.max(0, Math.round((width - m.width) / 2)),
      top: Math.max(0, Math.round(height - band / 2 - m.height / 2)),
    });
  }

  if (frame.corner) {
    // One corner is designed (top-left); the other three are mirror images of it
    const size = Math.round(CORNER * scale);
    const tl = await sharp(file("corner.png")).resize(size, size, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
    const tr = await sharp(tl).flop().toBuffer();
    const bl = await sharp(tl).flip().toBuffer();
    const br = await sharp(tl).flip().flop().toBuffer();
    composites.push(
      { input: tl, left: 0, top: 0 },
      { input: tr, left: width - size, top: 0 },
      { input: bl, left: 0, top: height - size },
      { input: br, left: width - size, top: height - size }
    );
  }

  return sharp({
    create: { width, height, channels: 4, background: hexToRgb(frame.color) },
  })
    .composite(composites)
    .png()
    .toBuffer();
}

const decode = (photo) => Buffer.from(photo.replace(/^data:[^,]*,/, ""), "base64");
const CLEAR = { r: 0, g: 0, b: 0, alpha: 0 };
const BLEED = 3; // px each side, hidden under the design, so no gap shows at a window's edge

// A strip design is one PNG drawn by hand with see-through windows; each photo goes under one window
// (rotated to match a tilted window). One copy of the design per person, side by side. No date.
async function buildDesignStrip(rows, theme, design) {
  const { width, height, windows } = design;
  const columns = Math.max(...rows.map((row) => row.length));
  const photos = [];
  for (let c = 0; c < columns; c++) {
    for (let r = 0; r < rows.length; r++) {
      if (!rows[r][c]) continue;
      const win = windows[r];
      // Two steps: sharp always rotates before resizing within one pipeline
      const fitted = await sharp(decode(rows[r][c]))
        .resize(Math.round(win.w) + BLEED * 2, Math.round(win.h) + BLEED * 2, { fit: "cover" })
        .toBuffer();
      const turned = await sharp(fitted).rotate(win.angle, { background: CLEAR }).png().toBuffer();
      const m = await sharp(turned).metadata();
      photos.push({ input: turned, left: c * width + Math.round(win.cx - m.width / 2), top: Math.round(win.cy - m.height / 2) });
    }
  }
  const art = Array.from({ length: columns }, (_, c) => ({ input: themeStore.filePath(theme.id, design.file), left: c * width, top: 0 }));
  return sharp({ create: { width: columns * width, height, channels: 4, background: hexToRgb(theme.frame?.color) } })
    .composite([...photos, ...art])
    .png()
    .toBuffer();
}

// Makes green-screen (#00FF00-ish) pixels see-through, plus the greenish anti-aliased fringe
// touching them, so a design exported with green windows works like a transparent one.
async function keyOutGreen(png) {
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = info.width, N = W * info.height;
  const lead = (i) => data[i * 4 + 1] - Math.max(data[i * 4], data[i * 4 + 2]); // how much green beats red/blue
  const key = new Uint8Array(N);
  let any = false;
  for (let i = 0; i < N; i++) {
    if (data[i * 4 + 1] >= 180 && lead(i) >= 120) key[i] = any = 1;
  }
  if (!any) return png;
  for (let i = 0; i < N; i++) {
    const x = i % W;
    const touches = (x > 0 && key[i - 1] === 1) || (x < W - 1 && key[i + 1] === 1) || key[i - W] === 1 || key[i + W] === 1;
    if (!key[i] && touches && lead(i) >= 40) key[i] = 2;
  }
  for (let i = 0; i < N; i++) if (key[i]) data[i * 4 + 3] = 0;
  return sharp(data, { raw: info }).png().toBuffer();
}

// Finds a design's photo windows: see-through areas (alpha < 128) that don't touch the edge and
// aren't tiny. Each becomes its smallest enclosing rectangle { cx, cy, w, h, angle }, angle in
// degrees clockwise (0 unless the window is clearly tilted), ordered top to bottom.
async function findWindows(png) {
  const { data, info } = await sharp(png).ensureAlpha().extractChannel(3).raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height, N = W * H;
  const seen = new Uint8Array(N), stack = new Int32Array(N);
  const minArea = Math.max(400, N * 0.004);
  const windows = [];
  for (let s = 0; s < N; s++) {
    if (seen[s] || data[s] >= 128) continue;
    // Flood-fill one see-through area, keeping each row's leftmost and rightmost pixel
    const left = new Map(), right = new Map();
    let top = 0, area = 0, edge = false;
    stack[top++] = s;
    seen[s] = 1;
    while (top) {
      const i = stack[--top], x = i % W, y = (i - x) / W;
      area++;
      if (x === 0 || y === 0 || x === W - 1 || y === H - 1) edge = true;
      if (!(left.get(y) <= x)) left.set(y, x);
      if (!(right.get(y) >= x)) right.set(y, x);
      for (const j of [x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1, i - W, i + W]) {
        if (j >= 0 && j < N && !seen[j] && data[j] < 128) { seen[j] = 1; stack[top++] = j; }
      }
    }
    if (edge || area < minArea) continue;
    const pts = [];
    for (const [y, x] of left) pts.push([x, y], [x, y + 1], [right.get(y) + 1, y], [right.get(y) + 1, y + 1]);
    windows.push(smallestRect(hull(pts)));
  }
  return windows.sort((a, b) => a.cy - b.cy || a.cx - b.cx);
}

// Convex hull (monotone chain)
function hull(pts) {
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list) => {
    const out = [];
    for (const p of list) {
      while (out.length >= 2 && cross(out[out.length - 2], out[out.length - 1], p) <= 0) out.pop();
      out.push(p);
    }
    out.pop();
    return out;
  };
  return [...half(pts), ...half([...pts].reverse())];
}

// Smallest rectangle around a convex hull; its sides lie along one of the hull's edges
function smallestRect(h) {
  const fit = (a) => {
    const c = Math.cos(a), s = Math.sin(a);
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const [x, y] of h) {
      const u = x * c + y * s, v = y * c - x * s;
      u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v);
    }
    const uc = (u0 + u1) / 2, vc = (v0 + v1) / 2;
    return { area: (u1 - u0) * (v1 - v0), cx: uc * c - vc * s, cy: uc * s + vc * c, w: u1 - u0, h: v1 - v0, a };
  };
  const straight = fit(0);
  let best = straight;
  for (let k = 0; k < h.length; k++) {
    const [p, q] = [h[k], h[(k + 1) % h.length]];
    let a = Math.atan2(q[1] - p[1], q[0] - p[0]) % (Math.PI / 2); // any side works, so fold into (-45°, 45°]
    if (a > Math.PI / 4) a -= Math.PI / 2;
    if (a <= -Math.PI / 4) a += Math.PI / 2;
    const r = fit(a);
    if (r.area < best.area) best = r;
  }
  // Round shapes (circles, clouds) fit about equally well at any angle: keep those straight
  const r = best.area > straight.area * 0.97 || Math.abs(best.a) < Math.PI / 180 ? straight : best;
  const round1 = (n) => Math.round(n * 10) / 10;
  return { cx: round1(r.cx), cy: round1(r.cy), w: round1(r.w), h: round1(r.h), angle: round1((r.a * 180) / Math.PI) };
}

module.exports = { buildStrip, findWindows, keyOutGreen, SHAPES };
