// index.js
// Backend area. Wires HTTP + realtime sync + session state + strip building
// together. You will not usually need to edit this file either, unless you
// are changing HOW sessions behave (timing, participant limits, etc).

const fs = require("fs");
const path = require("path");
const express = require("express");
const http = require("http");
const https = require("https");
const net = require("net");
const { Server } = require("socket.io");

const store = require("./sessionStore");
const { buildStrip, SHAPES } = require("./stripBuilder");
const themeStore = require("./themeStore");
const themeRoutes = require("./themeRoutes");

const app = express();

// When ADMIN_PASSWORD is set (the hosted copy), /admin asks for it (browser login box, any
// user name). Without it, as on your own PC, /admin stays open.
const crypto = require("crypto");
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
const sha = (s) => crypto.createHash("sha256").update(s).digest();
app.use(["/admin", "/admin.html", "/api/admin"], (req, res, next) => {
  if (!ADMIN_PASSWORD) return next();
  const [, b64 = ""] = (req.headers.authorization || "").split(" ");
  const given = Buffer.from(b64, "base64").toString().split(":").slice(1).join(":");
  if (crypto.timingSafeEqual(sha(given), sha(ADMIN_PASSWORD))) return next();
  res.set("WWW-Authenticate", 'Basic realm="Photobooth admin"').status(401).send("Password needed.");
});

themeRoutes(app);
app.get("/admin", (req, res) => res.sendFile(path.join(__dirname, "..", "public", "admin.html")));

// Phones only allow camera access over HTTPS (or on localhost). If a cert
// exists in server/cert/ (see README), serve HTTPS so other devices work.
const certDir = path.join(__dirname, "cert");
const hasCert = fs.existsSync(path.join(certDir, "key.pem"));
const server = hasCert
  ? https.createServer(
      {
        key: fs.readFileSync(path.join(certDir, "key.pem")),
        cert: fs.readFileSync(path.join(certDir, "cert.pem")),
      },
      app
    )
  : http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 5e7 }); // allow photo uploads through the socket

app.use(express.static(path.join(__dirname, "..", "public")));

const finishedStrips = new Map(); // code -> PNG buffer, served at /strip/:code
const CAPTURE_TIMEOUT_MS = 8000; // max wait for everyone's photo each shot, then move on without the missing ones
const BETWEEN_SHOTS_MS = 2000; // phones show the photo + "Next pose!" in this gap
const FIRST_COUNTDOWN_S = 5; // time to get ready before the first shot
const NEXT_COUNTDOWN_S = 3; // shorter countdown for the shots after that
const STRIP_TTL_MS = 60 * 60 * 1000; // ponytail: strips kept in memory for 1h, save to disk if that's too short

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function saveStrip(id, buffer) {
  finishedStrips.set(id, buffer);
  setTimeout(() => finishedStrips.delete(id), STRIP_TTL_MS);
  return `/strip/${id}`;
}

const isPhoto = (p) => typeof p === "string" && p.startsWith("data:image/");

const cleanName = (name, fallback) =>
  (typeof name === "string" && name.trim().slice(0, 30)) || fallback;

app.get("/strip/:code", (req, res) => {
  const buf = finishedStrips.get(req.params.code);
  if (!buf) return res.status(404).send("Not found");
  res.set("Content-Type", "image/png");
  res.send(buf);
});

function broadcastUpdate(session) {
  io.to(session.code).emit("session:update", {
    status: session.status,
    shots: session.shots,
    shape: session.shape,
    design: session.design,
    themeId: session.themeId,
    participants: store.participantSummary(session),
  });
}

// Resolves when everyone has sent the current shot, or after the timeout
function waitForPhotos(session) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, CAPTURE_TIMEOUT_MS);
    session.onAllPhotos = () => {
      clearTimeout(timer);
      resolve();
    };
  });
}

// Called after a photo arrives or someone leaves mid-capture
function checkAllPhotos(session) {
  if (session.status === "capturing" && store.allPhotosIn(session)) session.onAllPhotos?.();
}

// Runs every shot in order. The server is the clock, so all phones stay in sync.
async function runShoot(code) {
  const session = store.getSession(code);
  const stillAlive = () => store.getSession(code) === session; // false once the host leaves

  for (let shot = 0; shot < session.shots; shot++) {
    const seconds = shot === 0 ? FIRST_COUNTDOWN_S : NEXT_COUNTDOWN_S;
    session.status = "counting";
    session.currentShot = shot;
    // Send time remaining, not a timestamp: phone clocks don't match the server's.
    io.to(code).emit("session:countdown", { msUntilCapture: seconds * 1000, shot: shot + 1, of: session.shots });
    await sleep(seconds * 1000);
    if (!stillAlive()) return;

    session.status = "capturing";
    io.to(code).emit("session:capture", { shot: shot + 1, of: session.shots }); // take the photo NOW
    await waitForPhotos(session);
    if (!stillAlive()) return;

    if (shot < session.shots - 1) {
      session.status = "counting"; // stop accepting late photos for this shot
      await sleep(BETWEEN_SHOTS_MS);
      if (!stillAlive()) return;
    }
  }
  await finishSession(session);
}

async function finishSession(session) {
  const code = session.code;
  // Only people with every shot go in, so the rows (shots) line up with the columns (people)
  const people = Array.from(session.participants.values()).filter(
    (p) => p.photos.filter(Boolean).length === session.shots
  );
  if (people.length === 0) {
    session.status = "waiting";
    io.to(code).emit("session:error", { message: "No photos came through. Try again." });
    return;
  }

  session.status = "combining";
  io.to(code).emit("session:combining");
  try {
    const rows = Array.from({ length: session.shots }, (_, shot) => people.map((p) => p.photos[shot]));
    const stripUrl = saveStrip(code, await buildStrip(rows, themeRoutes.themeFor(session.themeId), { shape: session.shape, design: session.design }));
    session.status = "done";
    io.to(code).emit("session:done", { stripUrl });
  } catch (err) {
    console.error("Strip build failed:", err);
    io.to(code).emit("session:error", { message: "Could not build the strip." });
  }
}

io.on("connection", (socket) => {
  // Solo mode: no session, the phone sends all its shots at once
  socket.on("solo:submit", async ({ photos, themeId, shape, design } = {}, ack) => {
    if (typeof ack !== "function") return;
    const maxShots = Math.max(...store.SHOT_CHOICES);
    if (!Array.isArray(photos) || photos.length < 1 || photos.length > maxShots || !photos.every(isPhoto)) {
      return ack({ error: "Those photos didn't upload properly." });
    }
    try {
      const strip = await buildStrip(photos.map((p) => [p]), themeRoutes.themeFor(themeId), { shape, design }); // one person = one column
      ack({ stripUrl: saveStrip(crypto.randomUUID(), strip) });
    } catch (err) {
      console.error("Solo strip build failed:", err);
      ack({ error: "Could not build the strip." });
    }
  });

  // Host creates a session
  socket.on("session:create", ({ name } = {}, ack) => {
    if (typeof ack !== "function") return;
    const session = store.createSession(socket.id);
    session.themeId = themeStore.active().theme.id; // the live theme, until the host picks another
    session.shape = "square";
    session.design = null; // a strip design from the theme, or null for the normal layout
    store.joinSession(session.code, socket.id, cleanName(name, "Host"));
    socket.join(session.code);
    socket.data.sessionCode = session.code;
    ack({ code: session.code });
    broadcastUpdate(session);
  });

  // Guest joins with a code
  socket.on("session:join", ({ code, name } = {}, ack) => {
    if (typeof ack !== "function") return;
    if (typeof code !== "string") return ack({ error: "Session not found" });
    code = code.trim().toUpperCase();
    const result = store.joinSession(code, socket.id, cleanName(name, "Guest"));
    if (!result) return ack({ error: "Session not found" });
    if (result === "full") return ack({ error: "Session is full (10 max)" });
    if (result === "started") return ack({ error: "This session already started" });

    socket.join(code);
    socket.data.sessionCode = code;
    ack({ ok: true, code });
    broadcastUpdate(result);
  });

  // Host picks the photo shape (square, landscape, portrait) in the waiting room
  socket.on("session:setShape", ({ code, shape } = {}) => {
    const session = store.getSession(code);
    if (!session || session.hostSocketId !== socket.id || session.status !== "waiting") return;
    if (!Object.hasOwn(SHAPES, shape)) return;
    session.shape = shape;
    broadcastUpdate(session);
  });

  // Host picks a strip theme in the waiting room (published themes only)
  socket.on("session:setTheme", ({ code, themeId } = {}) => {
    const session = store.getSession(code);
    if (!session || session.hostSocketId !== socket.id || session.status !== "waiting") return;
    if (!themeStore.get(themeId)?.published) return;
    session.themeId = themeStore.cleanId(themeId);
    broadcastUpdate(session);
  });

  // Host picks a strip design (from any theme) (or null for the normal layout).
  // A design has a fixed number of photo windows, so it sets the number of shots.
  socket.on("session:setDesign", ({ code, design } = {}) => {
    const session = store.getSession(code);
    if (!session || session.hostSocketId !== socket.id || session.status !== "waiting") return;
    const found = themeStore.findDesign(design)?.design;
    if (design && !found) return;
    session.design = found ? found.id : null;
    if (found) session.shots = found.windows.length;
    else if (!store.SHOT_CHOICES.includes(session.shots)) session.shots = 4;
    broadcastUpdate(session);
  });

  // Host picks how many shots while everyone is still in the waiting room
  socket.on("session:setShots", ({ code, shots } = {}) => {
    const session = store.setShots(code, socket.id, shots);
    if (!session) return;
    session.design = null; // picking a count means the normal layout
    broadcastUpdate(session);
  });

  // Host starts the shoot
  socket.on("session:startCountdown", ({ code } = {}) => {
    const session = store.getSession(code);
    if (!session || session.hostSocketId !== socket.id) return;
    if (session.status !== "waiting") return; // ignore double taps
    runShoot(code);
  });

  // Each client sends its photo for the current shot
  socket.on("photo:submit", ({ code, base64Photo, shot } = {}) => {
    const session = store.getSession(code);
    if (!session || session.status !== "capturing") return;
    if (shot !== session.currentShot + 1) return; // a late photo from an earlier shot
    if (!isPhoto(base64Photo)) return;
    if (!store.setPhoto(code, socket.id, base64Photo)) return;
    broadcastUpdate(session);
    checkAllPhotos(session);
  });

  socket.on("disconnect", () => {
    const code = socket.data.sessionCode;
    if (!code) return;
    const before = store.getSession(code);
    store.removeParticipant(code, socket.id);
    const session = store.getSession(code);
    if (!session) {
      // Host left: tell everyone, unless the strip is already done
      if (before && before.status !== "done") {
        io.to(code).emit("session:error", { message: "The host left, so the session ended." });
      }
      return;
    }
    broadcastUpdate(session);
    // The person who left might have been the last photo we were waiting on
    checkAllPhotos(session);
  });
});

// With HTTPS on, someone typing http:// (or just the IP) would get "didn't
// send any data". Peek at the first byte of each connection on the same
// port: TLS handshakes start with 0x16, anything else gets redirected.
const redirectToHttps = http.createServer((req, res) => {
  res.writeHead(301, { Location: `https://${req.headers.host}${req.url}` });
  res.end();
});
const front = hasCert
  ? net.createServer((socket) => {
      socket.once("data", (buf) => {
        socket.pause();
        socket.unshift(buf);
        (buf[0] === 0x16 ? server : redirectToHttps).emit("connection", socket);
        process.nextTick(() => socket.resume());
      });
      socket.on("error", () => {}); // phones dropping connections shouldn't crash the server
    })
  : server;

const PORT = process.env.PORT || 3000;
themeStore.seed().then(() => front.listen(PORT, () => {
  console.log(`Photobooth prototype running on ${hasCert ? "https" : "http"}://localhost:${PORT}`);
}));
