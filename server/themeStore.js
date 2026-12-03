// themeStore.js
// Backend area. Festive themes, saved on disk so they survive restarts:
//   server/themes/<id>/theme.json   colours, font, frame colour, schedule
//   server/themes/<id>/*.png        frame parts, camera image, stickers
//   server/themes/settings.json     which theme is forced live (if any)
// Every uploaded image is re-encoded as PNG by sharp, so only real images get stored.

const fs = require("fs");
const path = require("path");
const sharp = require("sharp");

const DIR = path.join(__dirname, "themes");
const SETTINGS = path.join(DIR, "settings.json");
const DEFAULT_ID = "classic";
const MAX_STICKERS = 12;
const MAX_DESIGNS = 20;
const MAX_WINDOWS = 6; // photos per strip design, same as the most shots you can pick
const DESIGN_WIDTH = 392; // every strip design is scaled to this width (the solo strip width)
// Largest size kept for each uploaded part (bigger uploads are shrunk to fit)
const SLOTS = { pattern: 512, footer: 2400, soloFooter: 1200, corner: 320, design: 4000, camera: 1600, sticker: 512 };

const HEX = /^#[0-9a-f]{6}$/i;
const MONTH_DAY = /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

const BASE = {
  name: "",
  published: false,
  colors: { bg: "#111111", ink: "#ffffff", accent: "#ffd84d", card: "#222222" },
  font: "",
  frame: { color: "#ffffff", pattern: false, footer: false, soloFooter: false, corner: false, showDate: true, dateColor: "#ffffff" },
  stickers: [],
  designs: [], // [{ id, file, width, height, windows: [{ cx, cy, w, h, angle }] }]: hand-drawn strips with see-through photo windows
  camera: false,
  schedule: null, // { start: "12-01", end: "12-31" }, year ignored, may wrap past New Year
  updated: 0,
};

const cleanId = (s) =>
  String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

const themeDir = (id) => path.join(DIR, cleanId(id));
const filePath = (id, name) => path.join(themeDir(id), path.basename(name));

function get(id) {
  id = cleanId(id);
  if (!id) return null;
  const t = readJson(path.join(themeDir(id), "theme.json"), null);
  if (!t) return null;
  return { ...BASE, ...t, colors: { ...BASE.colors, ...t.colors }, frame: { ...BASE.frame, ...t.frame }, id };
}

// A strip design from any theme (designs are offered whatever theme is picked)
function findDesign(id) {
  if (!id) return null;
  for (const theme of list()) {
    const design = theme.designs.find((d) => d.id === id);
    if (design) return { theme, design };
  }
  return null;
}

function list() {
  if (!fs.existsSync(DIR)) return [];
  return fs.readdirSync(DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => get(d.name))
    .filter(Boolean)
    .sort((a, b) => (a.id === DEFAULT_ID ? -1 : b.id === DEFAULT_ID ? 1 : a.name.localeCompare(b.name)));
}

function write(theme) {
  const { id, ...rest } = theme;
  fs.mkdirSync(themeDir(id), { recursive: true });
  fs.writeFileSync(path.join(themeDir(id), "theme.json"), JSON.stringify({ ...rest, updated: Date.now() }, null, 2));
  return get(id);
}

function create(name) {
  name = String(name || "").trim().slice(0, 40);
  if (!name) return { error: "Give the theme a name." };
  let id = cleanId(name) || "theme";
  for (let n = 2; fs.existsSync(themeDir(id)); n++) id = `${cleanId(name)}-${n}`;
  return write({ ...BASE, id, name });
}

// Only known fields with valid values are taken from what the admin page sends
function update(id, input = {}) {
  const t = get(id);
  if (!t) return { error: "Theme not found." };
  if (typeof input.name === "string" && input.name.trim()) t.name = input.name.trim().slice(0, 40);
  if (typeof input.published === "boolean") t.published = id === DEFAULT_ID ? true : input.published;
  for (const k of Object.keys(BASE.colors)) {
    if (HEX.test(input.colors?.[k] || "")) t.colors[k] = input.colors[k];
  }
  if (typeof input.font === "string") t.font = input.font.replace(/[^A-Za-z0-9 ]/g, "").trim().slice(0, 40);
  if (HEX.test(input.frame?.color || "")) t.frame.color = input.frame.color;
  if (HEX.test(input.frame?.dateColor || "")) t.frame.dateColor = input.frame.dateColor;
  if (typeof input.frame?.showDate === "boolean") t.frame.showDate = input.frame.showDate;
  if (input.schedule === null) t.schedule = null;
  else if (MONTH_DAY.test(input.schedule?.start || "") && MONTH_DAY.test(input.schedule?.end || "")) {
    t.schedule = { start: input.schedule.start, end: input.schedule.end };
  }
  return write(t);
}

function remove(id) {
  if (cleanId(id) === DEFAULT_ID) return { error: "Classic is the fallback theme and can't be deleted." };
  if (!get(id)) return { error: "Theme not found." };
  fs.rmSync(themeDir(id), { recursive: true, force: true });
  if (getSettings().manual === cleanId(id)) setManual(null);
  return { ok: true };
}

// Saves an uploaded image (a data URL or base64 string) into one of the slots
async function saveFile(id, slot, data) {
  const t = get(id);
  if (!t) return { error: "Theme not found." };
  if (!SLOTS[slot]) return { error: "Unknown upload." };
  if (slot === "design" && t.designs.length >= MAX_DESIGNS) return { error: `A theme can have up to ${MAX_DESIGNS} strip designs.` };
  if (slot === "sticker" && t.stickers.length >= MAX_STICKERS) return { error: `A theme can have up to ${MAX_STICKERS} stickers.` };
  let png;
  try {
    const buf = Buffer.from(String(data || "").replace(/^data:[^,]*,/, ""), "base64");
    png = await sharp(buf, { limitInputPixels: 50e6 })
      .resize({ width: SLOTS[slot], height: SLOTS[slot], fit: "inside", withoutEnlargement: true })
      .png()
      .toBuffer();
  } catch {
    return { error: "That file isn't an image we can read. Use PNG, JPEG or WebP." };
  }
  let name = slot === "sticker" ? `sticker-${Date.now()}.png` : `${slot}.png`;
  if (slot === "design") {
    const { keyOutGreen, findWindows } = require("./stripBuilder"); // required here: stripBuilder requires this file
    png = await keyOutGreen(png); // key out at full size, then scale, so window edges stay smooth
    png = await sharp(png).resize({ width: DESIGN_WIDTH }).png().toBuffer();
    const windows = await findWindows(png);
    if (!windows.length) {
      return { error: "No photo windows found. Fill each window with bright green (#00FF00), or delete the placeholders and export with \"Transparent background\" ticked." };
    }
    if (windows.length > MAX_WINDOWS) return { error: `Found ${windows.length} see-through areas; a design can have up to ${MAX_WINDOWS} photo windows.` };
    const { width, height } = await sharp(png).metadata();
    const designId = `design-${Date.now()}`;
    name = `${designId}.png`;
    t.designs.push({ id: designId, file: name, width, height, windows });
  }
  fs.writeFileSync(filePath(id, name), png);
  if (slot === "sticker") t.stickers.push(name);
  else if (slot === "design") {}
  else if (slot === "camera") t.camera = true;
  else t.frame[slot] = true;
  return write(t);
}

function removeFile(id, slot, name) {
  const t = get(id);
  if (!t) return { error: "Theme not found." };
  if (slot === "sticker") {
    if (!t.stickers.includes(name)) return { error: "Sticker not found." };
    t.stickers = t.stickers.filter((s) => s !== name);
    fs.rmSync(filePath(id, name), { force: true });
  } else if (slot === "design") {
    const design = t.designs.find((d) => d.id === name);
    if (!design) return { error: "Strip design not found." };
    t.designs = t.designs.filter((d) => d !== design);
    fs.rmSync(filePath(id, design.file), { force: true });
  } else if (SLOTS[slot]) {
    fs.rmSync(filePath(id, `${slot}.png`), { force: true });
    if (slot === "camera") t.camera = false;
    else t.frame[slot] = false;
  } else return { error: "Unknown upload." };
  return write(t);
}

// The theme's Google Font as a .ttf, so the server can write the date on strips in it.
// Downloaded once per font and kept next to the theme; null if it can't be fetched.
const fontFailed = new Set(); // ponytail: don't retry a failed font until restart
async function fontFile(t) {
  if (!t?.font) return null;
  const file = filePath(t.id, `font-${cleanId(t.font)}.ttf`);
  if (fs.existsSync(file)) return file;
  if (fontFailed.has(t.font)) return null;
  try {
    const css = await (await fetch(`https://fonts.googleapis.com/css2?family=${encodeURIComponent(t.font)}`)).text();
    const url = css.match(/url\((https:\/\/fonts\.gstatic\.com\/[^)]+\.ttf)\)/)?.[1];
    if (!url) throw new Error("no ttf");
    fs.writeFileSync(file, Buffer.from(await (await fetch(url)).arrayBuffer()));
    return file;
  } catch {
    fontFailed.add(t.font);
    return null;
  }
}

const getSettings = () => readJson(SETTINGS, { manual: null });

function setManual(id) {
  const manual = id ? cleanId(id) : null;
  if (manual && !get(manual)?.published) return { error: "Only published themes can go live." };
  fs.writeFileSync(SETTINGS, JSON.stringify({ manual }, null, 2));
  return { manual };
}

// "MM-DD" falls inside a start..end range; ranges like 12-20..01-05 wrap past New Year
function inRange(md, { start, end }) {
  return start <= end ? md >= start && md <= end : md >= start || md <= end;
}

// Which theme everyone gets right now, and why
function active(now = new Date()) {
  const manual = get(getSettings().manual);
  if (manual?.published) return { theme: manual, reason: "manual" };
  const md = `${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const scheduled = list().find((t) => t.published && t.schedule && inRange(md, t.schedule));
  if (scheduled) return { theme: scheduled, reason: "schedule" };
  return { theme: get(DEFAULT_ID), reason: "default" };
}

// What the app (not the admin page) is allowed to see about a theme
function publicTheme(t) {
  const v = t.updated;
  const url = (name) => `/themes/${t.id}/${name}?v=${v}`;
  return {
    id: t.id,
    name: t.name,
    colors: t.colors,
    font: t.font,
    frame: {
      color: t.frame.color,
      pattern: t.frame.pattern ? url("pattern.png") : null,
      footer: t.frame.footer ? url("footer.png") : null,
      soloFooter: t.frame.soloFooter ? url("soloFooter.png") : null,
      corner: t.frame.corner ? url("corner.png") : null,
    },
    stickers: t.stickers.map(url),
    // ratio: width / height of the first window, so the camera can be cropped to match
    designs: t.designs.map((d) => ({ id: d.id, url: url(d.file), photos: d.windows.length, ratio: d.windows[0].w / d.windows[0].h })),
    camera: t.camera ? url("camera.png") : null,
  };
}

// First run: a Classic fallback plus a Winter sample with drawn artwork, so there's something to see
async function seed() {
  fs.mkdirSync(DIR, { recursive: true });
  if (!get(DEFAULT_ID)) {
    write({ ...BASE, id: DEFAULT_ID, name: "Classic", published: true });
  }
  if (fs.existsSync(SETTINGS)) return; // only ever seed the sample once
  fs.writeFileSync(SETTINGS, JSON.stringify({ manual: null }, null, 2));

  const w = create("Winter sample");
  update(w.id, {
    published: true,
    colors: { bg: "#0f2a1e", ink: "#fff8ee", accent: "#ff4d4d", card: "#1c3d2d" },
    font: "Mountains of Christmas",
    frame: { color: "#c8102e" },
    schedule: { start: "12-01", end: "12-31" },
  });
  const svg = (w, h, body) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${body}</svg>`).toString("base64");
  const flake = (x, y, r) =>
    `<g transform="translate(${x} ${y})" stroke="#fff" stroke-width="3" stroke-linecap="round" opacity=".85">${[0, 60, 120]
      .map((a) => `<line x1="${-r}" y1="0" x2="${r}" y2="0" transform="rotate(${a})"/>`).join("")}</g>`;
  const star = (cx, cy, r, fill) => {
    const pts = Array.from({ length: 10 }, (_, i) => {
      const a = (Math.PI / 5) * i - Math.PI / 2, rr = i % 2 ? r * 0.45 : r;
      return `${(cx + rr * Math.cos(a)).toFixed(1)},${(cy + rr * Math.sin(a)).toFixed(1)}`;
    }).join(" ");
    return `<polygon points="${pts}" fill="${fill}"/>`;
  };
  await saveFile(w.id, "pattern", svg(256, 256, `<rect width="256" height="256" fill="#c8102e"/>${flake(64, 64, 18)}${flake(192, 192, 18)}<circle cx="192" cy="64" r="4" fill="#fff"/><circle cx="64" cy="192" r="4" fill="#fff"/>`));
  await saveFile(w.id, "corner", svg(160, 160, `<ellipse cx="62" cy="40" rx="44" ry="20" fill="#0b6e4f" transform="rotate(-25 62 40)"/><ellipse cx="40" cy="70" rx="44" ry="20" fill="#138a63" transform="rotate(-65 40 70)"/><circle cx="44" cy="44" r="12" fill="#e01e37"/><circle cx="64" cy="58" r="10" fill="#e01e37"/><circle cx="56" cy="30" r="9" fill="#e01e37"/>`));
  await saveFile(w.id, "footer", svg(1200, 240, `<rect x="0" y="40" width="1200" height="160" fill="#0b6e4f"/>${[360, 480, 600, 720, 840].map((x, i) => star(x, 120, i === 2 ? 52 : 34, "#ffd84d")).join("")}`));
  for (const s of [
    star(256, 256, 220, "#ffd84d"),
    `<polygon points="256,40 440,400 72,400" fill="#138a63"/><rect x="226" y="400" width="60" height="70" fill="#7a4a1d"/>${star(256, 52, 40, "#ffd84d")}`,
    `<circle cx="256" cy="350" r="130" fill="#fff"/><circle cx="256" cy="170" r="90" fill="#fff"/><circle cx="224" cy="155" r="10" fill="#111"/><circle cx="288" cy="155" r="10" fill="#111"/><polygon points="256,175 330,190 256,200" fill="#ff8c1a"/>`,
  ]) await saveFile(w.id, "sticker", svg(512, 512, s));
}

module.exports = {
  DIR, DEFAULT_ID, MAX_WINDOWS, cleanId, get, list, findDesign, create, update, remove, saveFile, removeFile,
  getSettings, setManual, active, inRange, publicTheme, filePath, fontFile, seed,
};
