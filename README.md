# TeamPoolHub

Multi-tenant football pool platform for teams and fundraisers — branded subsites (`<team>.teampoolhub.com`), multiple pools per team (`/thanksgiving2026`, `/superbowl`, …), live scoring from the free ESPN scoreboard feed, automatic winners, demo/simulation mode, and a parent-friendly admin.

First tenant: **Allentown Redbirds 8U** (`redbirds`) built from `Redbirds_Super_Bowl_Pool_Branded.md`.

## Features
- **Game types:** Squares 10×10, Quick Squares 5×5 (two digits per cell), Pick'em, Confidence Pick'em (tiebreakers, tie splits).
- **Squares:** spec-exact four-state colors (gray / red / black+yellow / black+green, 4px borders), NFC/AFC style axis titles, tap-to-select multiple squares with sticky checkout, atomic reservations (`BEGIN IMMEDIATE` + partial unique index → HTTP 409), idempotent retries, secure Fisher–Yates digits published once, quarter/half/final payouts (percent or fixed), unsold roll-over, live "leading square" ring and winner badges.
- **"My squares":** an anonymous HttpOnly device cookie marks your squares with ★; claim from another phone with reference + last 4 of phone.
- **Live updates:** Server-Sent Events with automatic 4s polling fallback; revision numbers discard stale data.
- **Scores:** ESPN public scoreboard (no key), polled only when needed (≈20s while live, cached). Custom/TBD games (e.g. Super Bowl before teams are known) can be scored manually or linked to the live game later.
- **Admin:** signup creates a team site; wizard with NFL/college schedule browser (season weeks, Thanksgiving, Christmas, playoffs, Super Bowl, bowls); board management (tap to mark paid / release / add cash entries); entries table with filters, per-player and per-method totals, CSV export (formula-injection safe, optional history); branding (logo, 8 presets, colors, Google fonts, header style, live preview); team invites; audit log.
- **Demo mode:** demo copy of any pool with a simulated game — fill with fake fans, draw numbers, run a whole game in ~1 minute, score buttons, reset. The public demo (`demo` tenant) loops automatically.
- **Print:** `/<pool>/print` gives a clean landscape board.
- **Security:** Argon2id passwords, HttpOnly SameSite sessions, CSRF tokens on admin mutations, Origin checks, rate limits, CSP via Helmet, magic-byte image validation (no SVG), uploads/DB outside web root, account lockout.

## Stack
Node.js ≥ 22.16 (built-in `node:sqlite`, no native DB build), Express 5, vanilla ES-module frontend (no build step), SQLite (WAL) on persistent disk, Apache reverse proxy + Let's Encrypt, systemd.

## Local development
```bash
npm install
cp .env.example .env
npm run seed                                   # redbirds + demo tenants
npm run admin -- create-user --email you@example.com --password devpass123 --tenant redbirds --platform
npm run dev                                    # http://localhost:3710
```
Open `http://redbirds.localhost:3710/` (Chrome/Firefox resolve `*.localhost`). Admin: `http://redbirds.localhost:3710/admin`.

`npm test` runs API/concurrency/authorization/payment/scoring tests.

## Deploy
```bash
scripts/deploy.sh --setup        # first time: Node 24, system user, Apache vhost, Let's Encrypt, systemd, backups
SEED=1 scripts/deploy.sh         # seed Redbirds + demo (idempotent)
scripts/deploy.sh                # every update: tests → rsync → npm ci (if lockfile changed) → migrate → restart → health check
```
Server layout: code `/opt/teampoolhub/app`, data `/var/lib/teampoolhub` (DB, uploads, backups), secrets `/etc/teampoolhub/teampoolhub.env`, service `teampoolhub`, daily backup timer `teampoolhub-backup.timer` (`VACUUM INTO` + integrity check, keeps 14).

Admin CLI on the server:
```bash
sudo -u teampoolhub bash -c 'set -a; . /etc/teampoolhub/teampoolhub.env; cd /opt/teampoolhub/app && node scripts/admin.js create-user --email you@x.com --tenant redbirds --platform'
```
(`reset-password`, `list-tenants`, `outbox` are also available.)

### Subdomains & TLS
Every team lives at `https://<team>.teampoolhub.com/<pool>` (path URLs like `teampoolhub.com/<team>/…` redirect there). Wildcard DNS (`*.teampoolhub.com`) points at the server, and each team subdomain gets its own Let's Encrypt certificate automatically:
- The app queues a request in `/var/lib/teampoolhub/cert-requests/` when a team is created (and for all teams on startup).
- `teampoolhub-certs.path` triggers `/usr/local/sbin/teampoolhub-cert-sync` (root), which issues the cert via HTTP-01, writes an Apache vhost (`tph-<team>.conf`) and marks the site ready (~10 s). Sign-up waits for this before redirecting.
- Failures are retried every 30 min (`teampoolhub-certs-retry.timer`); issuance is capped at 25/day to stay under Let's Encrypt limits. Certbot renews everything automatically.

Optional upgrade to a single wildcard cert (no per-team issuance): give the server Route53 access and run
`sudo AWS_ACCESS_KEY_ID=… AWS_SECRET_ACCESS_KEY=… bash /opt/teampoolhub/app/deploy/enable-wildcard.sh` (IAM: `route53:ListHostedZones`, `route53:GetChange`, `route53:ChangeResourceRecordSets`). The cert job then skips per-team issuance automatically.

### Email (AWS SES)
Set `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `SES_FROM_EMAIL` in `/etc/teampoolhub/teampoolhub.env` and `sudo systemctl restart teampoolhub`. Until then emails are logged to the `email_outbox` table and invite links are shown in the admin for manual sharing.

## Sandbox (isolated demo / live-test instance)
A second process of the same code with **its own database, data folder, cookies and systemd unit** — nothing it does can reach production data:
- Every DB is stamped `core` or `sandbox` on first open; each process refuses to open the other kind (and a sandbox refuses any unstamped DB that already has data).
- On the server the sandbox unit (`teampoolhub-sandbox`) cannot even see `/var/lib/teampoolhub` (`InaccessiblePaths`), runs on port 3711 with `/var/lib/teampoolhub-sandbox`, and is capped at 512 MB / 50% CPU.
- Email is captured (viewable in the console), never sent. No S3 backups, AWS settings, inbound mail or cert automation. Pages are `noindex`.

Use it at `https://sandbox.teampoolhub.com/sandbox` (console). Like prod, teams live at `https://<team>.sandbox.teampoolhub.com/<pool>` and get Let's Encrypt certs automatically (separate queue/vhosts, max 5 new certs/day; `SANDBOX_WILDCARD=1` + Route53 credentials switches to one `*.sandbox` wildcard cert). A fresh sandbox auto-creates the sample team **Sandbox Sharks** (`sharks`).
- **Sign in:** Platform console → **🧪 Open sandbox** (one-click, signed single-use hand-off for platform admins). Testers can sign up on the sandbox directly.
- **Console:** sample world, reset, new pools (squares 10×10/5×5, pick'em, confidence; 1–16 games; fill/paid %), **💰 Sell out**, mark all paid, draw numbers, lock/open, convert real games to simulated, and run games with a chosen length (30 s → 3 h real time), change speed mid-game, next quarter, finish, add scores.
- **Feedback:** the 💬 button on every sandbox page captures the screen, any open dialog, an element you point at, recent API calls and JS errors. Pull it for review: `npm run feedback -- pull` → `feedback/FEEDBACK.md`; resolve with `npm run feedback -- resolve 12 --note "fixed in …"`. For the deployed sandbox put `SANDBOX_URL=https://sandbox.teampoolhub.com` and `SANDBOX_FEEDBACK_TOKEN=…` (from `/etc/teampoolhub/sandbox.env`) in `.env.feedback`.

```bash
SANDBOX=1 scripts/deploy.sh      # first time: needs a DNS record for sandbox.teampoolhub.com (or a wildcard cert); updated on every deploy after
scripts/deploy.sh --sandbox-only # try changes on the sandbox first; prod keeps its current release until the next normal deploy
npm run sandbox                  # local: http://localhost:3711/sandbox, data in data-sandbox/
npm run sandbox:admin -- create-user --email you@x.com --platform   # local sandbox admin
```

## Before accepting money
Per the spec: confirm price, payouts, Venmo account/QR, cash instructions, deadline, privacy/retention policy and admin credentials, and verify applicable New Jersey/Pennsylvania fundraising & gaming rules and payment-provider terms. Pools start as **drafts** and won't open without a price, payment details and a game.
