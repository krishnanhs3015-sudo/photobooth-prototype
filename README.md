# Group Photobooth Prototype

## Run it

```
npm install
npm start
```

Phones only allow the camera over HTTPS, so the server uses HTTPS when
`server/cert/key.pem` exists. Create it once (Git Bash), using your
computer's local IP (`ipconfig`, look for IPv4):

```
MSYS_NO_PATHCONV=1 openssl req -x509 -newkey rsa:2048 -nodes -days 365 -keyout server/cert/key.pem -out server/cert/cert.pem -subj "/CN=photobooth" -addext "subjectAltName=IP:192.168.88.17,DNS:localhost"
```

Then open `https://192.168.88.17:3000` on every phone on the same WiFi.
The browser will warn "not private" because the cert is self-signed:
tap Advanced -> Proceed. If your IP changes, re-run the command.

## Put it online (GitHub + Render)

The code lives on GitHub; Render runs it at a public https link, so phones
work anywhere with no certificate warning. One-time setup: on render.com
sign in with GitHub, New > Blueprint, pick this repo (it reads
`render.yaml`), and type an admin password when asked. Every push to
GitHub redeploys. Open `/admin` and log in with any user name and that
password. Locally, without `ADMIN_PASSWORD` set, /admin stays open.

Render's free tier sleeps when idle (first visit takes ~30-50 s) and its
disk is wiped on every redeploy or restart: themes and designs you upload
on the hosted /admin disappear then. Upload them on your PC instead, then
commit and push `server/themes/`.

## Where things live

```
server/
  index.js         backend area - HTTP + realtime wiring
  sessionStore.js  backend area - who's in a session, session state
  stripBuilder.js  backend area - turns photos into the final strip image
public/
  index.html       UI area - screen markup
  style.css        UI area - placeholder styling, replace this
  ui.js            UI area - screen switching, button wiring
  app.js           backend connection - talks to the server, do not need to touch
```

You design in `index.html`, `style.css`, and `ui.js`. `app.js` and
everything in `server/` can stay as-is unless you want to change how
sessions actually behave (timing, participant limits, sync logic).

If you want to change the strip layout itself (grid vs column, spacing,
adding a logo), that lives in `server/stripBuilder.js`, since the strip
is generated server-side, not drawn by the browser.

## Design sizing

Design for a mobile browser tab, portrait:
- Viewport: 390 x 844 (iPhone-standard; the layout is responsive up to
  430px wide, so anything in that range works)
- Treat it as one continuously-visible frame; there are 6 screens, each
  swapped in and out of that same frame, not scrolled between

Screens, in order:
1. Start: name field, create button, join code field, join button, solo button
2. Solo setup: theme, strip design thumbnails (if the theme has any), photo shape (square / landscape / portrait), "How many photos?" 2 / 4 / 6, back button
3. Waiting room: session code, QR code, list of joined names, shot picker,
   shape picker, theme and design thumbnails (host) or "4 square photos each" (guests), start button (host), leave button
4. Capture: live camera with the countdown on top, "Photo 2 of 4" label,
   thumbnail slots beside it, white flash + frozen photo after each shot
5. Combining: brief loading state
6. Done: final strip image, save button, new session button

Shots: 2, 4 or 6 per person (`SHOT_CHOICES` in `server/sessionStore.js`).
Group countdown is 5s before the first shot, 3s after; solo is 3s each.

Strip image: one row per shot, one column per person. Each photo is
320x320 (square), 320x240 (landscape 4:3) or 320x427 (portrait 3:4); the
live camera is cropped to the same shape. Solo is a single column, 392 px wide. Anyone missing a shot is left out of the group
strip. Sizes and spacing are the constants at the top of
`server/stripBuilder.js`.

## Festive themes

Open `/admin` (e.g. `https://192.168.88.17:3000/admin`) to create themes, upload
artwork, set the dates each one runs, preview a strip, and force one live.
The live theme is: the one forced live by hand, else a published theme whose
dates include today, else Classic. Solo users and the group host can still
pick any published theme. Themes are saved in `server/themes/`.

A theme sets the app's colours and title font, and the strip's frame. Design
the artwork at these sizes (transparent PNG):

| Part | Size | Notes |
|---|---|---|
| Border pattern | 256 x 256 | Tiles seamlessly behind the photos |
| Footer banner | 1200 x 240 | Group strips. Keep key art in the middle 600 px; narrow strips crop the sides |
| Solo footer | 600 x 240 | Solo strips, shown whole (as 392 x 157). Optional: without it solo uses the middle of the footer banner |
| Corner piece | 160 x 160 | Top-left corner; mirrored for the other three |
| Stickers | 512 x 512 each | ~24 px empty margin, up to 12 per theme |
| Camera intro image | up to 1600 px | For the camera intro screen |

**Strip designs** (optional, in /admin): a whole strip drawn by hand (any
size, e.g. 392 x 1521; every design is scaled to 392 px wide on upload), with windows where the photos go: either bright green
(#00FF00) or see-through. The windows can be any shape, anywhere, even tilted.
On upload the server turns the green see-through (`keyOutGreen`) and finds the
windows (`findWindows`, both in `server/stripBuilder.js`): each see-through
area that doesn't touch the edge gets one photo, top to bottom, up to 6. A
tilted window gets a photo rotated to match. In Canva, fill each window with a
#00FF00 shape (decorations can sit on top) and export a normal PNG. Keep the
outer background solid, because windows touching the edge are ignored. Don't
use #00FF00 anywhere else in the design. Add several PNGs at once, or the .zip Canva downloads for a multi-page
design. Designs from every published theme are offered whatever theme is
picked; users (or the group host) pick one by thumbnail, and the design sets
the number of photos. Groups get one copy of the design per person, side
by side. No date is written on designs.

Leave the bottom 64 px of both footers clear: the server writes today's
date there (e.g. "3 Dec 2026"), centred, in the theme font and the date
colour set in /admin. It can be switched off per theme. Themes without a
footer (Classic) get no date.

Solo strip sizes (392 px wide, with a theme footer / without):

| Photos | Square | Landscape | Portrait |
|---|---|---|---|
| 2 | 857 / 724 | 697 / 564 | 1071 / 938 |
| 4 | 1521 / 1388 | 1201 / 1068 | 1949 / 1816 |
| 6 | 2185 / 2052 | 1705 / 1572 | 2827 / 2694 |

Stickers and the camera image are stored and served by `/api/themes`, ready
for the sticker and intro screens (see `design/zoom-prototype.html`).

`npm test` checks the theme date logic.

## Known prototype limitations

- `/admin` only has a password when `ADMIN_PASSWORD` is set (the hosted copy);
  on your PC anyone on the same Wi-Fi can change themes

- Session state lives in memory, so it resets if the server restarts
- No reconnect handling if someone's phone drops mid-session
- No image compression before upload, so a very large group could be slow
  on weak connections
