# RunPass

Registration + QR-code check-in for a 5 km run. Runs locally on your Mac with **seeded data**
(Express + JSON file). Firebase is **not connected yet** – see the last section.

## One command: `runpass`

From **any** terminal folder:

```bash
runpass
```

It installs anything missing (first run), builds the app, starts the app, the print agent
and the Wi-Fi phone link, opens Admin, and prints every link. **Ctrl+C** stops everything (and
ends a live Share link). `runpass --no-open` skips opening the browser; `runpass --help` shows
the options. Inside the `runpass` folder, `npm start` does the same.

`runpass` is a link in `~/.local/bin` to `runpass/runpass`. To set it up on another Mac:
`ln -sf "$PWD/runpass" ~/.local/bin/runpass` (from the runpass folder).

## Setup from zero (Apple Silicon Mac)

```bash
# 1. Homebrew (skip if `brew -v` works)
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
# 2. Node LTS
brew install node@24 && brew link --overwrite node@24
node -v   # v24.x
# 3. RunPass
cd runpass
cp .env.example .env          # then edit JWT_SECRET
npm install && npm run seed && npm run dev
```

Open http://localhost:5173 – the API runs on :4000 and Vite proxies `/api` to it.

| Page | URL |
|---|---|
| Registration (public) | http://localhost:5173/register |
| Runner login / forgot password | http://localhost:5173/login · /forgot |
| Runner's personal page | http://localhost:5173/me |
| Participant pass | http://localhost:5173/pass/RUN-XXXXXXXX |
| Admin | http://localhost:5173/admin |
| Volunteer | http://localhost:5173/volunteer/login |

## Logins (seeded)

> ⚠️ **Change these before real use.** Create new volunteers in Admin → Volunteers and disable `volunteer1`/`volunteer2`;
> set a strong `JWT_SECRET` in `.env`.

| Username | Password | Role |
|---|---|---|
| `admin` | `admin123` | admin |
| `volunteer1` | `volunteer123` | volunteer |
| `volunteer2` | `volunteer123` | volunteer |

`npm run seed` **wipes** `data/db.json` and creates the 3 users, 25 participants
(10 with nothing issued, 8 with T-shirt only, 7 with both) and 2 duplicate attempts.

## Phone link (same Wi-Fi)

`npm run dev` also serves the app over HTTPS on the Mac's Wi-Fi address (port **5443**) and
prints the links, e.g.:

```
📱 Phone link (same Wi-Fi as this Mac)
   Volunteers: https://192.168.x.x:5443/volunteer/login
   Admin:      https://192.168.x.x:5443/admin
```

- The phone must be on the **same Wi-Fi** as the Mac. HTTPS is needed so the camera works.
- First visit on each phone: accept the certificate warning once (Safari: "Show Details → visit
  this website"; Chrome: "Advanced → Proceed"). The certificate is made on this Mac, which is why
  the phone doesn't recognise it.
- If macOS asks whether "node" may accept incoming connections, click **Allow**.
- The Mac's address can change when it rejoins Wi-Fi. The current links are always printed when
  `npm run dev` starts (look for 📱). On iPhone, `https://<mac-name>.local:5443` also works and
  doesn't change.
- Only the phone link, without restarting everything: `npm run phone`.

## Test the full flow by hand

1. `/register` → fill the form → copy the username and password → **Log in** → the QR code shows on `/me`.
2. Second device/window: `/admin` (admin/admin123) → the new row shows **Name | Ph. Number | QR code**.
3. Phone: `/volunteer/login` (volunteer1) → **Issue T-Shirt** → scan the pass (or type the code) →
   GREEN *Entry Made | time | name | T-Shirt: size*. Scan again → AMBER.
4. **Issue Certificate** → scan a pass with no T-shirt → RED *Entry Not Made*; scan the one from
   step 3 → GREEN *Finished 5 Kms*.
5. Admin updates within 3 s. Re-submit with the same phone → *Already registered* and a row in
   the **Duplicates** tab. The runner's `/me` page shows the bib number after step 3 and the
   certificate after step 4, without reloading.

## Registration form, runner logins and the personal page

**The form** – `/register` (Admin → **Reg form** has the link, a QR code, Copy and a printable
**QR poster**). Fields: name, 10-digit Indian mobile (unique), date of birth (calendar; age fills
itself and can't be typed), T-shirt size S–XXL, running experience (< 1 year / 1-3 years / More than
3 years), and an emergency contact name + phone (must differ from the runner's phone). Every entry
goes into the same Registrations list with the same QR code as before, and the CSV / Excel export
has all the new columns.

**Logins** – right after Submit the runner sees their **username** and **password**, each with
Copy, plus **Copy both** and a "Save these in your notes" reminder.
- Username: first 3 letters of the name + `swadeshi` (`nirswadeshi`); `nirswadeshi2`, `3`, … when taken.
- Password: last 3 digits of their phone + last 3 of the emergency phone + 3 random digits. Only a
  bcrypt hash is stored – nobody, admins included, can read it back.
- `/login`: 5 wrong tries lock that login for 15 minutes.
- `/forgot`: phone + date of birth → the username and a **new** password (the old one stops
  working, and other signed-in phones are signed out). Same lock. It never says whether a phone is
  registered.
- Help desk: Admin → Registrations → **Runner login** column → **New login** shows a fresh
  password for that runner (e.g. people registered before this form, who have no date of birth).

**Personal page** (`/me`) – updates live (no reload):
- before check-in: the QR code (name above, code below);
- after check-in (Issue T-Shirt): the **bib number** picture. Bib numbers go in check-in order,
  starting from the number set in Admin → Reg form → *Runner page* (default 1001);
- after check-out (Issue Certificate): their **certificate** (4K, longest side 3840 px) to download as
  PNG or PDF. It is the certificate designed in Admin → Printer → Bib & certificate (Check-out ·
  Certificate): the uploaded picture with the runner's name where the name field is placed. Admin →
  Reg form shows a preview of it.

**Notifications** – a bell with the list on `/me`, and phone notifications (web push) once the
runner taps **Turn on notifications**. On iPhone this needs iOS 16.4 or later and the page added to the
Home Screen (Share → Add to Home Screen); the page explains this. Push needs HTTPS (the Share link
or a proper domain). Messages:
- Registration: "Your registration is confirmed. A unique QR code has been created for you – please log in to view it."
- Check-in: "You have been checked in. Your BIB NUMBER is ready – kindly collect it at the bib counter."
- Check-out: "Congratulations on completing the run! Your CERTIFICATE is ready – please download and keep it as a memento of your achievement."

**Google Sheet backup (off until you set it up)** – Admin → Reg form → *Google Sheet backup*.
Each registration is copied to a Sheet through a small Apps Script web app that you deploy in
your own Google account (RunPass never signs in to Google):
1. Create a Google Sheet → Extensions → **Apps Script** → paste the script shown on the card → Save.
2. **Deploy → New deployment → Web app**, *Execute as: Me*, *Who has access: Anyone* → Deploy →
   allow access → copy the `https://script.google.com/macros/s/…/exec` URL.
3. Paste it on the card, switch **Backup on**, Save. **Back up now** sends everything not yet copied.
If Google can't be reached, entries wait and are retried every minute; the card shows the last
error and how many are waiting. Registration never waits for the Sheet.

## Printing – automatic entry / exit labels

Admin → **Printer**. After every **successful (green)** scan RunPass prints a label by itself:

| Scan | Label |
|---|---|
| Issue T-Shirt (entry) | participant name + QR code (+ “Reg ID” if switched on) |
| Issue Certificate (exit) | participant name **only** |

Amber (already done) and red (invalid / entry not made) scans never print.

- **Switches**: master *Automatic printing*, *Entry label*, *Exit label*, *Registration ID on entry label*.
- **Printer**: ESC/POS thermal printers (58 / 80 mm).
  - **Wi-Fi / network**: type its IP (port 9100).
  - **Bluetooth**: pair it in System Settings → Bluetooth, then pick it from the list.
  - **USB**: pick the macOS printer, or the USB serial port.
  - Status shows Online / Offline / Error (e.g. *Out of paper*) / Disconnected. **Test print**, **Disconnect**, **Reconnect**.
- **Paper & alignment** (millimetres, saved in the database):
  - paper size and print-head width
  - the four margins and horizontal / vertical alignment
  - QR width, height and position
  - name font size, font and bold
  - print density and paper feed after printing; cut (printers with a cutter)
  - calibration X / Y offset for your printer
- **Preview**: the exact image the printer gets (Entry / Exit / Calibration).
- **Calibration print**: prints a page with a mm ruler, the margin box and a 10 mm square. Measure it, adjust Calibration X / Y, and print again.
- **Print queue**: every job has an ID, participant, registration ID, ENTRY/EXIT, template, created time, printer and status PENDING → PRINTING → PRINTED / FAILED.
  - One job per scan, so a scan never prints twice, even from several desks at once.
  - A job is **Printed** only when the print agent confirms the printer took it.
  - Printer off or out of range: jobs wait and print once it is back.
  - If the agent goes silent mid-print, the job becomes FAILED “not confirmed”. Check the paper, then **Retry** only if nothing came out. **Reprint** makes a deliberate extra copy; the original record is kept.
- **Activity**: every job, printer change and settings change is logged (Printer → Printing activity).

**Print agent**: `runpass` starts it on this Mac (`print-agent/agent.mjs`, no extra installs). It connects to RunPass with the agent key from `data/agent.key` and prints one job at a time. It reconnects by itself and survives restarts without losing confirmations. For a printer on another computer:

```bash
RUNPASS_URL=<RunPass link> RUNPASS_AGENT_KEY=<key from Admin → Printer> node print-agent/agent.mjs
```

## Kannula Kadhal Camera Mac app

**Applications → Kannula Kadhal Camera** (double-click). It builds the app, starts everything (app, print
agent, Wi-Fi phone link) and opens Admin at http://localhost:4000/admin. Click the Dock icon
again to reopen Admin. **Quit Kannula Kadhal Camera** (Dock → Quit, or ⌘Q) stops everything it started and
ends any live Share link. If `npm run dev` is already running, the app reuses it.

- The first launch asks "Kannula Kadhal Camera would like to access files in your Desktop folder". Click
  **Allow**, because the app's files live in `Desktop/QR/runpass`.
- Log: `runpass/data/app.log`. Rebuild the app after moving the folder:
  `osacompile -s -o "mac/Kannula Kadhal Camera.app" "mac/Kannula Kadhal Camera.applescript"`
  (then set its name/bundle id and icon — see `mac/make-icon.mjs` — and copy to /Applications).

## Share link – use RunPass from any device, any network

**Admin → Share link → Create link** gives a public `https://….trycloudflare.com` address
(Cloudflare quick tunnel, `runpass/bin/cloudflared`, no account). The page shows the Volunteers,
Admin and Registration links, each with Copy, a QR code and Share on WhatsApp. It works on Wi-Fi
or mobile data, with no security warning, and the camera works.

- It only switches on once the admin password is no longer `admin123`. Change it on the same page.
- The link works while this Mac is on and online. RunPass keeps the Mac awake while it's live.
- The address changes on **New link**, after a restart or a long internet drop. Share the new one.
- **Stop link** takes RunPass off the internet immediately.

## Automated tests

```bash
npx playwright install chromium   # first time only
npm test
```

Tests use their own data file (`data/e2e.json`), ports (4100/5180), a fake Google Sheet web app and a fake push service on localhost, so your dev data is untouched and nothing leaves this Mac.

## How it is built

- `src/data/DataService.ts` – the single data interface. `VITE_BACKEND=mock` → `MockDataService`
  (local API); `firebase` → `FirebaseDataService` (stub, not connected).
- `server/` – Express API, JSON data file + fast journal (`server/db.ts`), bcrypt passwords for staff, JWT in an httpOnly cookie, a role
  check on every protected route, rate limits on registration, runner login and scans.
- Every rule (dedupe, T-shirt before certificate, no double issue) is enforced in `server/logic.ts`.
  The check and the update run in one synchronous step, so two volunteers scanning at once can't both issue.
- QR codes encode a random code (`RUN-` + 8 characters).
- Volunteer scan responses only contain what the flash message needs; volunteers get 403 on all `/api/admin/*`.

## Big crowds – event day with 100 000 runners at once

Simulated on this Mac (8 cores, 8 GB), test copy only: 100 000 runners register with 2 000 phones sending at the same
moment, then everyone is checked in, then checked out (40 volunteers; every 4th scan a runner also opens their page),
two admin dashboards open, then 5 000 runners open their certificate. No tunnel.

| Phase | Before | Now |
|---|---|---|
| 100 000 registrations | 6.5 min (258 / s) | **2.1 min (791 / s)** |
| 20 000 runner logins | 248 / s | **849 / s**, no errors |
| 100 000 check-ins | 335 / s, 34 700 failed, volunteer screen frozen up to 31 s | **925 / s, none failed**, worst wait 4.2 s |
| 100 000 check-outs | 264 / s, 53 200 failed, frozen up to 47 s | **942 / s, none failed**, worst wait 3.9 s |
| Certificates on runners' pages | 3 / s | **50 / s**, the rest of the app stays instant |

What made the difference:
- **Check-ins:** "is this runner's bib already queued for printing?" searched the whole print queue on every scan – each
  scan slower than the last. Now one look-up.
- **Certificates and bibs** are drawn on their own threads (`server/renderPool.ts`), never on the thread that answers scans.
  The page shows the certificate as two stacked pictures: the design (drawn once, the same for everyone, kept by the phone)
  and the runner's own strip (name), ≈ 9 KB. Identical to the printed certificate (checked pixel by pixel).
- **Name widths** are measured with HarfBuzz (font loaded once) instead of loading the font files for every new name (19 ms → 0.3 ms).
- **Admin dashboard:** the runner list (≈ 40 MB at 100 000) is built in small pieces, compressed, kept, and rebuilt at most
  every few seconds while scans pour in; volunteer counts likewise.
- **Saving:** a registration or check-in appends one short line to `data/db.json.journal.N`; the full file is saved in the
  background in small pieces, and the journal is replayed after a crash.
- **Look-ups** by id, bib, phone, QR code and username are instant (in-memory indexes) – also the public ticket page.
- **Passwords:** runner passwords use Node's native scrypt (light setting, `RUNNER_HASH_N`); staff bcrypt runs on worker threads.
- Phones keep their connection open between requests; live updates are capped (`RUNNER_STREAM_MAX`).

Limits outside the app:
- macOS lets only 128 new connections wait at once; with 2 000 phones connecting in the same second about 2 % of first
  attempts timed out (phones retry). To raise it (until the next restart of the Mac):
  `sudo sysctl -w kern.ipc.somaxconn=4096` – RunPass already asks for 4096.
- The free share link (Cloudflare quick tunnel) handles roughly 200 requests in flight, and the venue's internet upload
  speed caps how fast certificates leave the Mac. For 100 000 phones over the internet at the same moment, use a
  permanent tunnel / domain, or cloud hosting.
- Certificates: 50 / s means 100 000 in ≈ 33 minutes if everyone asks at the same second; in practice finishers arrive
  over that time. More CPU cores = proportionally faster.

Tuning settings are in `.env.example` (`RENDER_WORKERS`, `RENDER_MAX`, `HASH_WORKERS`, `RUNNER_HASH_N`, `UV_THREADPOOL_SIZE`,
`PICTURE_CACHE_MB`, `RUNNER_STREAM_MAX`, `RATE_LIMIT_*`).

## Switch to Firebase

**Not done yet – on hold until you ask for it.** Nothing Firebase-related is installed or configured.
`src/data/FirebaseDataService.ts` has the same method signatures with TODO notes on what each one
will do. Setting `VITE_BACKEND=firebase` now just shows a "Firebase is not connected yet" error.
The project setup, Auth + Firestore, `.env` config and security rules will be
added and documented here when we connect.
