// sessionStore.js
// Backend area. Holds session state in memory (fine for a prototype;
// swap for Redis or a database later if you deploy this for real).
// You should not need to edit this file to change how anything looks.

const { customAlphabet } = require("nanoid");
const makeCode = customAlphabet("ABCDEFGHJKLMNPQRSTUVWXYZ23456789", 5); // no confusing chars

const SHOT_CHOICES = [2, 4, 6]; // how many photos per person, host picks one
const DEFAULT_SHOTS = 4;

const sessions = new Map(); // code -> session object

function createSession(hostSocketId) {
  const code = makeCode();
  const session = {
    code,
    hostSocketId,
    status: "waiting", // waiting -> counting <-> capturing (once per shot) -> combining -> done
    participants: new Map(), // socketId -> { name, photos: [base64 per shot] }
    shots: DEFAULT_SHOTS,
    currentShot: 0, // 0-based index of the shot being taken right now
    createdAt: Date.now(),
  };
  sessions.set(code, session);
  return session;
}

function getSession(code) {
  return sessions.get(code);
}

function joinSession(code, socketId, name) {
  const session = sessions.get(code);
  if (!session) return null;
  if (session.status !== "waiting") return "started";
  if (session.participants.size >= 10) return "full";
  session.participants.set(socketId, { name, photos: [] });
  return session;
}

function setShots(code, socketId, shots) {
  const session = sessions.get(code);
  if (!session) return null;
  if (session.hostSocketId !== socketId) return null; // host only
  if (session.status !== "waiting") return null;
  if (!SHOT_CHOICES.includes(shots)) return null;
  session.shots = shots;
  return session;
}

function removeParticipant(code, socketId) {
  const session = sessions.get(code);
  if (!session) return;
  session.participants.delete(socketId);
  if (session.hostSocketId === socketId) {
    // Host left. Prototype behavior: kill the session.
    sessions.delete(code);
  }
}

// Stores a photo for the shot currently being taken
function setPhoto(code, socketId, base64Photo) {
  const session = sessions.get(code);
  if (!session) return null;
  const participant = session.participants.get(socketId);
  if (!participant) return null;
  participant.photos[session.currentShot] = base64Photo;
  return session;
}

// Has everyone sent their photo for the current shot?
function allPhotosIn(session) {
  if (session.participants.size === 0) return false;
  for (const p of session.participants.values()) {
    if (!p.photos[session.currentShot]) return false;
  }
  return true;
}

function participantSummary(session) {
  return Array.from(session.participants.entries()).map(([id, p]) => ({
    id,
    name: p.name,
    hasPhoto: !!p.photos[session.currentShot],
  }));
}

module.exports = {
  SHOT_CHOICES,
  createSession,
  getSession,
  joinSession,
  setShots,
  removeParticipant,
  setPhoto,
  allPhotosIn,
  participantSummary,
};
