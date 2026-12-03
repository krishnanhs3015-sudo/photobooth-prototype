// ui.js
// UI LOGIC AREA. This decides which screen shows and wires up buttons.
// Rewrite this freely alongside your redesigned HTML/CSS. As long as
// you call the same functions from app.js (createSession, joinSession,
// setShots, startCountdown, startCamera, capturePhoto, sendPhoto,
// submitSoloPhotos), the backend connection keeps working.

function showScreen(id) {
  document.querySelectorAll(".screen").forEach((el) => el.classList.remove("active"));
  document.getElementById(id).classList.add("active");
}

function showError(msg) {
  const el = document.getElementById("errorMessage");
  el.textContent = msg;
  setTimeout(() => (el.textContent = ""), 4000);
}
window.onError = showError;

// ---- Start screen ----
document.getElementById("createBtn").addEventListener("click", () => {
  const name = document.getElementById("nameInput").value.trim() || "Host";
  createSession(name);
});

document.getElementById("joinBtn").addEventListener("click", () => {
  const name = document.getElementById("nameInput").value.trim() || "Guest";
  const code = document.getElementById("joinCodeInput").value.trim();
  if (!code) return showError("Enter a session code");
  joinSession(code, name);
});

// ---- Waiting screen ----
let isHost = false;

window.onSessionCreated = (code) => {
  isHost = true;
  document.getElementById("sessionCode").textContent = code;
  document.getElementById("qrCode").innerHTML = "";
  new QRCode(document.getElementById("qrCode"), {
    text: `${window.location.origin}?join=${code}`,
    width: 160,
    height: 160,
  });
  document.getElementById("startCountdownBtn").style.display = "inline-block";
  document.getElementById("shotsPicker").style.display = "flex";
  document.getElementById("themePicker").style.display = "block";
  document.getElementById("shapeHost").style.display = "block";
  warmUpCamera();
  showScreen("screen-waiting");
};

window.onSessionJoined = (code) => {
  isHost = false;
  document.getElementById("sessionCode").textContent = code;
  document.getElementById("startCountdownBtn").style.display = "none";
  document.getElementById("shotsPicker").style.display = "none"; // guests just see the host's choice in #shotsInfo
  document.getElementById("themePicker").style.display = "none";
  document.getElementById("shapeHost").style.display = "none";
  warmUpCamera();
  showScreen("screen-waiting");
};

document.querySelectorAll(".shotsOption").forEach((btn) => {
  btn.addEventListener("click", () => setShots(Number(btn.dataset.shots)));
});

// Photo shape: square, landscape (4:3) or portrait (3:4). The live camera is cropped to match.
const SHAPE_RATIOS = { square: 1, landscape: 4 / 3, portrait: 3 / 4 };
let shape = "square";
const setRatio = (ratio) => document.documentElement.style.setProperty("--shot-ratio", ratio);
function pickShape(picked, container) {
  shape = picked;
  setRatio(SHAPE_RATIOS[shape]);
  container.querySelectorAll(".shapeOption").forEach((b) => b.classList.toggle("selected", b.dataset.shape === shape));
}
document.querySelectorAll(".shapePicker").forEach((picker) => {
  picker.querySelectorAll(".shapeOption").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (picker.id === "shapeHost") setShape(btn.dataset.shape); // group: the server tells everyone
      else pickShape(btn.dataset.shape, picker);
    });
  });
});

window.onSessionUpdate = ({ participants, shots, shape: groupShape, design: designId, themeId }) => {
  if (groupShape) pickShape(groupShape, document.getElementById("shapeHost"));
  const theme = themes.find((t) => t.id === themeId);
  if (theme) {
    applyTheme(theme);
    document.getElementById("themeSelect").value = themeId;
  }
  const design = designs.find((d) => d.id === designId);
  if (design) setRatio(design.ratio); // the camera matches the design's windows
  if (isHost) renderDesigns(document.getElementById("designHost"), design?.id, setDesign);
  document.querySelectorAll(".shotsOption").forEach((btn) => {
    btn.classList.toggle("selected", !design && Number(btn.dataset.shots) === shots);
  });
  document.getElementById("shotsInfo").textContent = design
    ? `${shots} photos each, strip design ${designs.indexOf(design) + 1}`
    : `${shots} ${shape} photos each${theme ? `, ${theme.name} theme` : ""}`;

  const list = document.getElementById("participantList");
  list.innerHTML = "";
  participants.forEach((p) => {
    const li = document.createElement("li");
    li.textContent = p.name + (p.hasPhoto ? " \u2713" : "");
    list.appendChild(li);
  });
};

// Reloading the page drops the connection; the server removes you from the
// session (or ends it for everyone, if you're the host).
document.getElementById("leaveBtn").addEventListener("click", () => {
  if (isHost && !confirm("You're the host. Leaving ends the session for everyone. Leave?")) return;
  window.location.href = window.location.pathname; // also clears ?join=CODE
});

document.getElementById("startCountdownBtn").addEventListener("click", () => {
  startCountdown();
});

// ---- Countdown + capture (shared by group and solo) ----
const video = document.getElementById("cameraFeed");
const canvas = document.getElementById("captureCanvas");

// Ask for the camera as soon as you're in, so the permission popup
// doesn't cover the countdown later.
function warmUpCamera() {
  startCamera(video).catch((err) => showError(err.message || "Camera access is needed to play"));
}

// Shows a big number over the live camera. Resolves when it hits zero.
function runCountdown(ms) {
  const numberEl = document.getElementById("countdownNumber");
  numberEl.classList.remove("message");
  const endAt = Date.now() + ms; // measured on this phone's own clock
  return new Promise((resolve) => {
    const tick = () => {
      const msLeft = endAt - Date.now();
      numberEl.textContent = msLeft > 0 ? Math.ceil(msLeft / 1000) : "";
      if (msLeft > 0) setTimeout(tick, 100); // not requestAnimationFrame: that pauses when the page isn't painting
      else resolve();
    };
    tick();
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Camera shutter sound, generated in code (no sound file needed).
// Browsers only allow audio after a tap, so the first tap on the page unlocks it.
let audioCtx = null;
document.addEventListener("click", () => (audioCtx ??= new AudioContext()), { once: true });

// One mechanical click: a sharp metallic tick plus a low "body" thump
function shutterClick(when, volume) {
  const len = Math.floor(audioCtx.sampleRate * 0.04);
  const buf = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len) ** 4;
  const noise = audioCtx.createBufferSource();
  noise.buffer = buf;
  const tone = audioCtx.createBiquadFilter();
  tone.type = "bandpass";
  tone.frequency.value = 3500;
  tone.Q.value = 0.8;
  const noiseGain = audioCtx.createGain();
  noiseGain.gain.value = volume;
  noise.connect(tone).connect(noiseGain).connect(audioCtx.destination);
  noise.start(when);

  const thump = audioCtx.createOscillator();
  thump.frequency.setValueAtTime(180, when);
  thump.frequency.exponentialRampToValueAtTime(60, when + 0.03);
  const thumpGain = audioCtx.createGain();
  thumpGain.gain.setValueAtTime(volume * 0.6, when);
  thumpGain.gain.exponentialRampToValueAtTime(0.001, when + 0.05);
  thump.connect(thumpGain).connect(audioCtx.destination);
  thump.start(when);
  thump.stop(when + 0.06);
}

// A real camera goes "ka-chk": the shutter opening, then closing ~70ms later
function playShutter() {
  if (!audioCtx) return;
  audioCtx.resume(); // iPhone suspends audio when the page is idle
  const now = audioCtx.currentTime;
  shutterClick(now, 1);
  shutterClick(now + 0.07, 0.7);
}

// Flash + click + buzz, then hold the photo on screen for a second
async function photoTaken(photo) {
  const flash = document.getElementById("flash");
  flash.classList.remove("on");
  void flash.offsetWidth; // restart the animation
  flash.classList.add("on");
  playShutter();
  navigator.vibrate?.(80); // Android only, iPhone ignores it

  const freeze = document.getElementById("freezeFrame");
  freeze.src = photo;
  freeze.hidden = false;
  await sleep(1000);
  freeze.hidden = true;
}

// Empty thumbnail slots, one per shot
function setUpShots(total) {
  document.getElementById("thumbs").innerHTML = '<div class="thumb"></div>'.repeat(total);
}

// After a photo: thumbnail + flash/click/freeze, then "Next pose!" unless it was the last
async function showTaken(photo, shot, total) {
  const img = new Image();
  img.src = photo;
  document.getElementById("thumbs").children[shot - 1]?.append(img);
  await photoTaken(photo);
  if (shot < total) {
    const numberEl = document.getElementById("countdownNumber");
    numberEl.classList.add("message");
    numberEl.textContent = "Next pose!";
  }
}

const onCaptureScreen = () => document.getElementById("screen-capture").classList.contains("active");

// Group: the server runs each shot's countdown, so every phone stays in sync
window.onCountdown = ({ msUntilCapture, shot, of }) => {
  if (shot === 1) setUpShots(of);
  document.getElementById("shotLabel").textContent = `Photo ${shot} of ${of}`;
  showScreen("screen-capture");
  runCountdown(msUntilCapture);
};

window.onCaptureNow = async ({ shot, of }) => {
  const photo = await capturePhoto(video, canvas);
  if (photo) sendPhoto(photo, shot);
  if (shot === of) stopCamera();
  if (photo) await showTaken(photo, shot, of);
  // The strip can arrive during the 1s freeze; don't cover it with the loading screen
  if (shot === of && onCaptureScreen()) showScreen("screen-combining");
};

// Solo: all on this phone, no session
const SOLO_SECONDS = 3;

document.getElementById("soloBtn").addEventListener("click", () => showScreen("screen-solo-setup"));
document.getElementById("soloBackBtn").addEventListener("click", () => showScreen("screen-start"));

document.querySelectorAll(".soloShotsOption").forEach((btn) => {
  btn.addEventListener("click", () => runSolo(Number(btn.dataset.shots)));
});

async function runSolo(total) {
  setUpShots(total);
  showScreen("screen-capture");
  warmUpCamera();
  const photos = [];
  for (let shot = 1; shot <= total; shot++) {
    document.getElementById("shotLabel").textContent = `Photo ${shot} of ${total}`;
    await runCountdown(SOLO_SECONDS * 1000);
    const photo = await capturePhoto(video, canvas);
    if (!photo) break; // no camera, capturePhoto already showed why
    photos.push(photo);
    await showTaken(photo, shot, total);
    if (shot < total) await sleep(1000); // "Next pose!" stays up for a second
  }
  stopCamera();
  if (photos.length === 0) return showScreen("screen-start");
  showScreen("screen-combining");
  submitSoloPhotos(photos, document.getElementById("soloTheme").value, shape, soloDesign?.id);
}

// ---- Strip designs: hand-drawn strips from every theme, picked by thumbnail ----
// Thumbnails plus a "Normal layout" choice; hidden when there are no designs
function renderDesigns(container, selectedId, onPick) {
  container.innerHTML = "";
  container.hidden = !designs.length;
  if (container.hidden) return;
  for (const d of [null, ...designs]) {
    const b = document.createElement("button");
    b.className = "designOption" + ((d?.id ?? null) === (selectedId ?? null) ? " selected" : "");
    if (d) {
      const img = new Image();
      img.src = d.url;
      img.alt = "";
      b.append(img);
    }
    b.append(d ? `${d.photos} photos` : "Normal layout");
    b.addEventListener("click", () => onPick(d?.id ?? null));
    container.append(b);
  }
}

let soloDesign = null;
function showSoloDesigns() {
  soloDesign = designs.find((d) => d.id === soloDesign?.id) || null;
  renderDesigns(document.getElementById("soloDesigns"), soloDesign?.id, (id) => {
    soloDesign = designs.find((d) => d.id === id) || null;
    showSoloDesigns();
  });
  document.getElementById("soloNormal").hidden = !!soloDesign;
  const start = document.getElementById("soloDesignStart");
  start.hidden = !soloDesign;
  if (soloDesign) start.textContent = `Take ${soloDesign.photos} photos`;
  setRatio(soloDesign ? soloDesign.ratio : SHAPE_RATIOS[shape]);
}
document.getElementById("soloDesignStart").addEventListener("click", () => runSolo(soloDesign.photos));

// ---- Combining screen ----
window.onCombining = () => {
  showScreen("screen-combining");
};

// ---- Done screen ----
let currentStripUrl = null;

window.onStripDone = ({ stripUrl }) => {
  showScreen("screen-done");
  currentStripUrl = window.location.origin + stripUrl;
  const img = document.getElementById("finalStrip");
  img.src = stripUrl;
  document.getElementById("downloadLink").href = stripUrl;
};

document.getElementById("shareLinkBtn").addEventListener("click", async () => {
  if (!currentStripUrl) return;
  try {
    await navigator.clipboard.writeText(currentStripUrl);
    const btn = document.getElementById("shareLinkBtn");
    const original = btn.textContent;
    btn.textContent = "Link copied!";
    setTimeout(() => (btn.textContent = original), 2000);
  } catch {
    showError("Could not copy link, long-press to copy manually: " + currentStripUrl);
  }
});

document.getElementById("restartBtn").addEventListener("click", () => {
  window.location.reload();
});

// ---- Festive themes (managed at /admin) ----
let themes = [];
let designs = []; // strip designs from all published themes

// Recolours the app and swaps the title font to match a theme
function applyTheme(theme) {
  const root = document.documentElement.style;
  for (const [k, v] of Object.entries(theme.colors)) root.setProperty(`--${k}`, v);
  root.setProperty("--title-font", theme.font ? `"${theme.font}", sans-serif` : "inherit");
  if (theme.font && !document.querySelector(`link[data-font="${theme.font}"]`)) {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.dataset.font = theme.font;
    link.href = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(theme.font)}&display=swap`;
    document.head.append(link);
  }
}

loadThemes()
  .then(({ live, themes: list, designs: all = [] }) => {
    themes = list;
    designs = all;
    for (const id of ["soloTheme", "themeSelect"]) {
      const select = document.getElementById(id);
      list.forEach((t) => select.append(new Option(t.id === live ? `${t.name} (live)` : t.name, t.id)));
      select.value = live;
    }
    applyTheme(list.find((t) => t.id === live));
    showSoloDesigns();
  })
  .catch(() => {}); // no themes: the app keeps its built-in colours

document.getElementById("soloTheme").addEventListener("change", (e) => {
  applyTheme(themes.find((t) => t.id === e.target.value));
  showSoloDesigns();
});
document.getElementById("themeSelect").addEventListener("change", (e) => setTheme(e.target.value));

// ---- Auto-fill join code from a QR link like ?join=ABCDE ----
const params = new URLSearchParams(window.location.search);
if (params.get("join")) {
  document.getElementById("joinCodeInput").value = params.get("join");
}
