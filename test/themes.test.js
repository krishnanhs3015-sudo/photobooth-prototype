// Run with: npm test
// Checks the theme date logic, the part most likely to go quietly wrong.
const assert = require("assert");
const { inRange } = require("../server/themeStore");

const xmas = { start: "12-01", end: "12-31" };
assert(inRange("12-01", xmas) && inRange("12-25", xmas) && inRange("12-31", xmas), "inside December");
assert(!inRange("11-30", xmas) && !inRange("01-01", xmas), "outside December");

const newYear = { start: "12-20", end: "01-05" }; // wraps past New Year
assert(inRange("12-24", newYear) && inRange("01-01", newYear) && inRange("01-05", newYear), "inside a wrapping range");
assert(!inRange("01-06", newYear) && !inRange("12-19", newYear) && !inRange("06-15", newYear), "outside a wrapping range");

assert(inRange("02-10", { start: "02-10", end: "02-10" }), "single day");

console.log("theme date checks passed");

// Strip sizes for each photo shape (solo, 4 photos, no theme)
const sharp = require("sharp");
const { buildStrip, findWindows, keyOutGreen } = require("../server/stripBuilder");
(async () => {
  const photo = "data:image/png;base64," + (await sharp({ create: { width: 8, height: 8, channels: 3, background: "#888" } }).png().toBuffer()).toString("base64");
  const four = [[photo], [photo], [photo], [photo]];
  for (const [shape, size] of [["square", "392x1388"], ["landscape", "392x1068"], ["portrait", "392x1816"]]) {
    const m = await sharp(await buildStrip(four, null, { shape })).metadata();
    assert.strictEqual(`${m.width}x${m.height}`, size, `${shape} solo strip size`);
  }
  console.log("strip size checks passed");

  // A design's see-through windows: a straight rectangle, a circle, and a rectangle tilted 12° clockwise
  const masked = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="900"><defs><mask id="m"><rect width="300" height="900" fill="#fff"/>
    <rect x="50" y="40" width="200" height="160"/><circle cx="150" cy="360" r="100"/>
    <rect x="-80" y="-60" width="160" height="120" transform="translate(150 700) rotate(12)"/></mask></defs>
    <rect width="300" height="900" fill="#c00" mask="url(#m)"/></svg>`;
  const wins = await findWindows(await sharp(Buffer.from(masked)).png().toBuffer());
  assert.strictEqual(wins.length, 3, "three windows found");
  const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} vs ${b}`);
  near(wins[0].w, 200, 2, "rect width"); near(wins[0].h, 160, 2, "rect height"); assert.strictEqual(wins[0].angle, 0);
  near(wins[1].w, 200, 3, "circle width"); assert.strictEqual(wins[1].angle, 0, "circle stays straight");
  near(wins[2].angle, 12, 1, "tilt"); near(wins[2].w, 160, 3, "tilted width"); near(wins[2].h, 120, 3, "tilted height");
  near(wins[2].cx, 150, 2, "tilted centre x"); near(wins[2].cy, 700, 2, "tilted centre y");
  console.log("design window checks passed");

  // Green-screen windows: an opaque red strip with two #00FF00 rectangles and a dark-green decoration
  const greenSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="700"><rect width="300" height="700" fill="#b3122b"/>
    <rect x="40" y="40" width="220" height="200" fill="#00ff00"/><rect x="40" y="300" width="220" height="200" fill="#00ff00"/>
    <rect x="20" y="600" width="60" height="40" fill="#1f6b3a"/></svg>`;
  const keyed = await keyOutGreen(await sharp(Buffer.from(greenSvg)).png().toBuffer());
  const gw = await findWindows(keyed);
  assert.strictEqual(gw.length, 2, "two green windows found");
  near(gw[0].w, 220, 2, "green window width"); near(gw[1].cy, 400, 2, "green window centre");
  console.log("green-screen checks passed");
})().catch((e) => { console.error(e); process.exit(1); });
