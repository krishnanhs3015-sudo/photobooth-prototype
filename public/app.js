// app.js
// BACKEND CONNECTION AREA. This talks to the server over socket.io and
// handles the camera. It does not decide what anything looks like.
// It exposes small functions and events that ui.js uses to update the screen.
// You should not need to edit this file when you redesign the UI, only ui.js.

const socket = io();

let mySessionCode = null;
let localStream = null;

// ---- Outgoing actions (call these from ui.js) ----

function createSession(name) {
  socket.emit("session:create", { name }, (res) => {
    mySessionCode = res.code;
    window.onSessionCreated?.(res.code);
  });
}

function joinSession(code, name) {
  socket.emit("session:join", { code, name }, (res) => {
    if (res.error) {
      window.onError?.(res.error);
      return;
    }
    mySessionCode = res.code;
    window.onSessionJoined?.(res.code);
  });
}

// Host only: starts the shoot (the server runs every countdown and shot)
function startCountdown() {
  socket.emit("session:startCountdown", { code: mySessionCode });
}

// Host only: 2, 4 or 6 photos per person
function setShots(shots) {
  socket.emit("session:setShots", { code: mySessionCode, shots });
}

let cameraReady = null; // promise, so capture can wait for a slow camera

function startCamera(videoElement) {
  if (!navigator.mediaDevices) {
    // happens on plain http:// from another device
    return Promise.reject(new Error("Camera needs HTTPS. Open the https:// address."));
  }
  cameraReady = navigator.mediaDevices
    .getUserMedia({ video: { facingMode: "user" }, audio: false })
    .then((stream) => {
      localStream = stream;
      videoElement.srcObject = stream;
    });
  return cameraReady;
}

function stopCamera() {
  localStream?.getTracks().forEach((t) => t.stop());
}

// Grabs one frame from the camera. Returns a data URL, or null if there's no camera.
async function capturePhoto(videoElement, canvasElement) {
  try {
    await cameraReady;
  } catch {
    window.onError?.("No camera, so your photo was skipped.");
    return null;
  }
  // Wait until the camera is actually producing frames, or we'd send a blank image
  for (let i = 0; i < 50 && !videoElement.videoWidth; i++) {
    await new Promise((r) => setTimeout(r, 100));
  }
  if (!videoElement.videoWidth) {
    window.onError?.("Camera didn't start in time.");
    return null;
  }

  const ctx = canvasElement.getContext("2d");
  canvasElement.width = videoElement.videoWidth;
  canvasElement.height = videoElement.videoHeight;
  ctx.drawImage(videoElement, 0, 0);
  return canvasElement.toDataURL("image/jpeg", 0.85);
}

// Group mode: send this shot to the shared session (shot is 1-based)
function sendPhoto(base64Photo, shot) {
  socket.emit("photo:submit", { code: mySessionCode, base64Photo, shot });
}

// Host only: "square", "landscape" or "portrait" photos for everyone
function setShape(shape) {
  socket.emit("session:setShape", { code: mySessionCode, shape });
}

// Host only: pick the strip theme for everyone
function setTheme(themeId) {
  socket.emit("session:setTheme", { code: mySessionCode, themeId });
}

// Host only: one of the theme's strip designs for everyone, or null for the normal layout
function setDesign(design) {
  socket.emit("session:setDesign", { code: mySessionCode, design });
}

// Published festive themes and which one is live: { live, reason, themes: [...] }
async function loadThemes() {
  const res = await fetch("/api/themes");
  return res.json();
}

// Solo mode: all shots sent at once, server replies with the strip
function submitSoloPhotos(photos, themeId, shape, design) {
  socket.emit("solo:submit", { photos, themeId, shape, design }, (res) => {
    if (res.error) return window.onError?.(res.error);
    window.onStripDone?.(res);
  });
}

// ---- Incoming events (ui.js listens by defining these window.on... handlers) ----

socket.on("session:update", (data) => window.onSessionUpdate?.(data));
socket.on("session:countdown", (data) => window.onCountdown?.(data));
socket.on("session:capture", (data) => window.onCaptureNow?.(data));
socket.on("session:combining", () => window.onCombining?.());
socket.on("session:done", (data) => window.onStripDone?.(data));
socket.on("session:error", (data) => window.onError?.(data.message));
