// themeRoutes.js
// Backend area. HTTP routes for festive themes:
//   /api/themes            what the app reads: published themes + which one is live
//   /api/admin/...         what the /admin page uses to create and edit themes
//   /themes/<id>/<file>    the uploaded artwork itself
// ponytail: the admin API has NO password (prototype on local Wi-Fi only).
// Add a login before this is ever reachable from the internet.

const express = require("express");
const themeStore = require("./themeStore");
const { buildStrip, SHAPES } = require("./stripBuilder");

// A published theme by id, or the live one if that id isn't usable
function themeFor(id) {
  const t = themeStore.get(id);
  return t?.published ? t : themeStore.active().theme;
}

// Drawn stand-in photos for the admin preview
function samplePhoto(i) {
  const bg = ["#7fc8f8", "#ffb3c1", "#b8e986", "#c3a6ff", "#ffd27f", "#9fe3d6"][i % 6];
  const skin = ["#c68a5e", "#f1c6a2", "#8a5a3b"][i % 3];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="320"><rect width="320" height="320" fill="${bg}"/>
    <path d="M50 330 Q55 230 160 225 Q265 230 270 330Z" fill="#2f5bd3"/><circle cx="160" cy="150" r="60" fill="${skin}"/>
    <circle cx="138" cy="145" r="7" fill="#1b1a1f"/><circle cx="182" cy="145" r="7" fill="#1b1a1f"/>
    <path d="M135 175 q25 22 50 0" stroke="#3a1a12" stroke-width="7" fill="none" stroke-linecap="round"/></svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
}

module.exports = function themeRoutes(app) {
  app.use("/themes", express.static(themeStore.DIR, { index: false, dotfiles: "deny" }));

  app.get("/api/themes", (req, res) => {
    const { theme, reason } = themeStore.active();
    const published = themeStore.list().filter((t) => t.published);
    res.json({
      live: theme.id,
      reason,
      themes: published.map(themeStore.publicTheme),
      designs: published.flatMap((t) => themeStore.publicTheme(t).designs), // offered whatever theme is picked
    });
  });

  const admin = express.Router();
  admin.use(express.json({ limit: "20mb" })); // uploads arrive as base64 inside JSON

  const reply = (res, result) => (result?.error ? res.status(400).json(result) : res.json(result));

  admin.get("/themes", (req, res) => {
    const { theme, reason } = themeStore.active();
    res.json({ live: theme.id, reason, settings: themeStore.getSettings(), themes: themeStore.list() });
  });
  admin.post("/themes", (req, res) => reply(res, themeStore.create(req.body?.name)));
  admin.put("/themes/:id", (req, res) => reply(res, themeStore.update(req.params.id, req.body)));
  admin.delete("/themes/:id", (req, res) => reply(res, themeStore.remove(req.params.id)));
  admin.post("/themes/:id/files/:slot", async (req, res) =>
    reply(res, await themeStore.saveFile(req.params.id, req.params.slot, req.body?.data))
  );
  admin.delete("/themes/:id/files/:slot", (req, res) =>
    reply(res, themeStore.removeFile(req.params.id, req.params.slot, req.query.name))
  );
  admin.put("/settings", (req, res) => reply(res, themeStore.setManual(req.body?.manual || null)));

  // A sample strip in this theme, with drawn stand-in photos
  admin.post("/themes/:id/preview", async (req, res) => {
    const theme = themeStore.get(req.params.id);
    if (!theme) return res.status(404).json({ error: "Theme not found." });
    const design = themeStore.findDesign(req.body?.design)?.design;
    const shots = design ? design.windows.length : [2, 4, 6].includes(req.body?.shots) ? req.body.shots : 4;
    const people = Math.min(10, Math.max(1, Number(req.body?.people) || 1));
    const shape = Object.hasOwn(SHAPES, req.body?.shape) ? req.body.shape : "square";
    const rows = Array.from({ length: shots }, (_, r) => Array.from({ length: people }, (_, c) => samplePhoto(r + c)));
    try {
      res.type("png").send(await buildStrip(rows, theme, { shape, design: design?.id }));
    } catch (err) {
      console.error("Preview failed:", err);
      res.status(500).json({ error: "Could not draw the preview." });
    }
  });

  app.use("/api/admin", admin);
};

module.exports.themeFor = themeFor;
