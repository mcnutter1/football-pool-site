# Allentown Redbirds 8U Travel Baseball — Super Bowl Pool

## Build brief
Build a responsive, production-ready website with a server-side SQLite database. Use the existing project framework if available; otherwise use Node.js, Express, better-sqlite3 and a responsive HTML/CSS/JavaScript frontend. Do not substitute browser localStorage for the database. Use a persistent disk and a single application instance unless a suitable shared database architecture is implemented.

## Branding and layout
- Title: Allentown Redbirds 8U Travel Baseball Super Bowl Pool.
- Official display name: **Allentown Redbirds 8U**. Use “SUPER BOWL POOL” as the prominent event heading and “Travel Baseball Fundraiser” as supporting text.
- Use the supplied original cardinal-head logo, `redbirds-logo.png`, included alongside this specification. Copy it to the website’s public assets directory (for example, `/assets/redbirds-logo.png`). Do not redraw, recolor, stretch or replace it with a generic mascot. Preserve its aspect ratio and transparency. Use alt text “Allentown Redbirds 8U logo”. Keep the logo configurable in the administrator dashboard.
- Use a bold athletic visual identity: cardinal red (#FF001B), black (#111111), charcoal (#30363B), white (#FFFFFF), and restrained gray accents. The logo’s yellow beak is an accent only; keep yellow and green outlines reserved for payment status within the grid. Preserve the exact four-state grid colors defined below.
- Header: original logo beside the team name and event heading, with a black or charcoal background, white lettering and a red accent rule. On mobile, stack the logo and headings. Use bold condensed athletic-style headings and a readable sans-serif body font. Avoid decorative elements that compete with the grid.
- Use red primary action buttons, neutral page surfaces and clear black/white contrast. Keep the payment panel and four-state legend visually distinct.
- Display fundraiser description, price per square, payment instructions, payout information and availability counts. All amounts and rules are configurable; do not invent them.
- Display the Venmo QR code in a payment panel with a configurable Venmo handle. Until uploaded, show a clearly labeled placeholder, not a fabricated QR code.
- Provide mobile-friendly navigation and a horizontally scrollable grid where necessary.

## Grid
Render exactly 100 squares, 10 rows by 10 columns. NFC CHAMPIONS is centered horizontally above the column headers (X-axis). AFC CHAMPIONS runs vertically up the left side beside the row headers (Y-axis). Keep both titles outside the 100 selectable cells.

```text
                   NFC CHAMPIONS
                 ?  ?  ?  ?  ?  ?  ?  ?  ?  ?
              ?  01 02 03 04 05 06 07 08 09 10
              ?  11 12 13 14 15 16 17 18 19 20
              ?  21 22 23 24 25 26 27 28 29 30
 A            ?  31 32 33 34 35 36 37 38 39 40
 F CHAMPIONS  ?  41 42 43 44 45 46 47 48 49 50
 C            ?  51 52 53 54 55 56 57 58 59 60
              ?  61 62 63 64 65 66 67 68 69 70
              ?  71 72 73 74 75 76 77 78 79 80
              ?  81 82 83 84 85 86 87 88 89 90
              ?  91 92 93 94 95 96 97 98 99 100
```

The diagram is schematic; render the actual AFC title as one rotated label reading bottom-to-top (CSS writing-mode: vertical-rl; transform: rotate(180deg)). Use stable square IDs 1–100 in row-major order. Score digits are separate from square IDs. Hide score digits until an administrator publishes independently randomized permutations of 0–9 for each axis; by default publish only after reservations close. Do not allow published digits to be silently changed.

| State | Background | Outline | Text | Selectable |
|---|---|---|---|---|
| Available | Gray (#D1D5DB) | Gray (#9CA3AF) | Dark (#374151), square number | Yes, while pool is open |
| Selected locally | Red (#DC2626) | Red (#DC2626) | White, Selected | Only by current user; not yet reserved |
| Reserved, unpaid | Black (#111111) | Yellow (#FACC15) | White, Reserved / Unpaid | No |
| Reserved, paid | Black (#111111) | Green (#22C55E) | White, Paid | No |

Use a consistent 4px border for all cells to prevent layout shifts. Keep reserved backgrounds black regardless of payment status; only the outline changes. Show a four-state legend above the grid. Use accessible text labels as well as colors. Display only a privacy-safe participant label (e.g. first name and last initial, with notice before submission) or simply Reserved. Never expose phone numbers or player surnames on the public grid. Show live totals for available, reserved unpaid and paid squares. The red selection is local to the current browser and is not counted as a reservation; canceling returns it to gray unless another participant has reserved it in the meantime. If a live update indicates the selected square has been reserved by someone else, clear the local selection and show the authoritative black reserved state.

```css
.square { box-sizing: border-box; border: 4px solid; }
.square.available { background: #D1D5DB; border-color: #9CA3AF; color: #374151; }
.square.selected { background: #DC2626; border-color: #DC2626; color: #FFFFFF; }
.square.reserved-unpaid { background: #111111; border-color: #FACC15; color: #FFFFFF; }
.square.reserved-paid { background: #111111; border-color: #22C55E; color: #FFFFFF; }
```

## Reservation flow
1. User selects one available square. Change the square from gray to red locally; this is not yet a reservation.
2. Open a confirmation form showing square number and configured cost. Require full name, phone number, player's last name and payment method (Venmo or Cash). Provide a privacy notice explaining how contact information is used.
3. Validate fields on the server, including a plausible phone number; trim whitespace and limit lengths. Require explicit confirmation.
4. Submit the reservation to the server. The first successfully committed request wins. If someone else already reserved the square, return HTTP 409 and refresh the grid; ask the user to select another square. Do not overwrite existing reservations.
5. After success, immediately change the square to black with a yellow outline and mark it reserved/unpaid and show a receipt with a unique reference, square number, amount due and payment instructions. Do not claim payment has been received.
6. Venmo: display the configured QR code, handle and suggested payment memo containing the reservation reference. Cash: display configurable instructions for delivering cash to the organizer.
7. A reserved square stays locked until an authorized administrator releases it. Do not automatically expire reservations unless a future explicit policy is configured.
8. Allow repeat reservations of other available squares. Each square has its own reservation and payment status.

## SQLite schema
Enable foreign keys, WAL mode and a busy timeout on each applicable connection. Use parameterized SQL, migrations and transactions.

```sql
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS squares (
  id INTEGER PRIMARY KEY CHECK (id BETWEEN 1 AND 100),
  row_index INTEGER NOT NULL CHECK (row_index BETWEEN 0 AND 9),
  col_index INTEGER NOT NULL CHECK (col_index BETWEEN 0 AND 9),
  UNIQUE(row_index, col_index),
  CHECK (id = row_index * 10 + col_index + 1)
);

WITH RECURSIVE n(i) AS (
  SELECT 0 UNION ALL SELECT i+1 FROM n WHERE i<99
)
INSERT OR IGNORE INTO squares(id,row_index,col_index)
SELECT i+1, i/10, i%10 FROM n;

CREATE TABLE IF NOT EXISTS reservations (
  id INTEGER PRIMARY KEY,
  reference TEXT NOT NULL UNIQUE,
  square_id INTEGER NOT NULL REFERENCES squares(id),
  full_name TEXT NOT NULL,
  phone TEXT NOT NULL,
  player_last_name TEXT NOT NULL,
  payment_method TEXT NOT NULL CHECK(payment_method IN ('venmo','cash')),
  payment_status TEXT NOT NULL DEFAULT 'unpaid' CHECK(payment_status IN ('unpaid','paid')),
  amount_cents INTEGER NOT NULL CHECK(amount_cents >= 0),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  paid_at TEXT,
  released_at TEXT,
  CHECK ((payment_status='paid' AND paid_at IS NOT NULL) OR
         (payment_status='unpaid' AND paid_at IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS one_active_reservation_per_square
ON reservations(square_id) WHERE released_at IS NULL;

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  reservation_id INTEGER REFERENCES reservations(id),
  details TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS board_revision (
  id INTEGER PRIMARY KEY CHECK(id=1),
  revision INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO board_revision(id) VALUES(1);
```

Store price in integer cents, pool-open state, QR image path, Venmo handle, cash instructions, rules, logo and axis digits in validated settings. Default to closed until organizer completes configuration. Generate reservation references server-side with a cryptographically secure random generator. Store UTC timestamps.

## Atomic reservation and live synchronization
Use `BEGIN IMMEDIATE` for reservation creation. Inside the transaction verify the pool is open, read the configured price, insert the reservation, increment board_revision and commit. The partial unique index is the final authority against duplicate reservations. On a unique-square conflict roll back and return 409; handle database busy errors with bounded retries or a retryable 503. Never use a client-side availability check as the sole protection.

Use Server-Sent Events (SSE) or WebSockets to notify all connected browsers after committed reservations, payment changes, releases or settings updates. Send only a board revision or sanitized public data. On connection and reconnection, fetch a fresh board snapshot. Use revision numbers to discard stale responses. Provide polling every 3–5 seconds as a fallback. Disable confirmation while a submission is in flight; use the reservation reference or a unique idempotency token for safe retries. SQLite remains the authoritative source, not the event stream.

## API contract
| Method and path | Purpose |
|---|---|
| GET /api/board | Public sanitized grid, settings, revision and counts |
| GET /api/events | Public live board-change notifications |
| POST /api/reservations | Create reservation; return 201 or 409 if taken |
| POST /api/admin/login | Authenticate organizer |
| POST /api/admin/logout | End organizer session |
| GET /api/admin/reservations | Private reservation details and filters |
| PATCH /api/admin/reservations/:id/payment | Confirm or correct payment status |
| PATCH /api/admin/reservations/:id | Correct participant details or payment method |
| POST /api/admin/reservations/:id/release | Release square with explicit confirmation |
| PATCH /api/admin/settings | Update pool settings |
| POST /api/admin/qr | Upload or replace Venmo QR image |
| POST /api/admin/axis-digits | Generate/publish score digits |
| GET /api/admin/export.csv | Export private reservation records |

Every admin mutation must be authenticated, validated, audited and transactional. Payment and release operations must target active reservation IDs, not just square IDs. Increment the board revision in the same transaction as public-facing changes. Return 400 for invalid input, 401/403 for unauthorized access and 409 for conflicting state. Public endpoints must not return contact information or internal audit details.

## Administrator dashboard
- Password-protected organizer access, separate from public page.
- View square number, full name, phone, player's last name, payment method, amount, payment status, reservation date and paid date.
- Filter by player, participant, payment method and status; show totals by player and method, amounts collected and outstanding.
- Confirm Venmo payments after checking actual receipt; confirm cash after collection. Marking paid changes the outline to green immediately for all users. Correcting a payment to unpaid restores yellow.
- Edit participant details, release mistaken reservations and close/reopen the board. Require explicit confirmation for release, especially for paid reservations; preserve audit history and handle refunds separately.
- Upload/replace QR code and logo, configure price, payout rules, team names, payment instructions and fundraiser text.
- Export CSV with appropriate spreadsheet formula-injection protection. Exclude released reservations by default, with a separate historical export option.
- Randomize each axis independently using a secure Fisher–Yates shuffle; persist and audit the results. Require explicit publication confirmation.

## Security and deployment
Use HTTPS, secure HttpOnly SameSite session cookies, CSRF protection for authenticated mutations, password hashing (Argon2id or bcrypt), rate limiting, input validation and output escaping. Keep secrets in environment variables. Restrict QR uploads to validated raster image formats and reasonable sizes; store outside executable paths. Never expose the SQLite file, private exports, secrets or logs via public static hosting. Minimize collection of personal data, define a retention period and restrict access to authorized organizers. Back up SQLite using its backup API or a consistent snapshot, and test restoration. Do not use a static-only host or ephemeral filesystem for production.

## Acceptance tests
- Available squares are gray; local selections are red; canceling restores gray unless the square has been reserved by another user. Reserved squares remain black with yellow or green outlines and white text.
- Exactly 100 squares; correct AFC vertical and NFC horizontal labels on desktop and mobile.
- Two simultaneous requests for one square produce exactly one reservation and one conflict; no duplicates after refresh or restart.
- A successful reservation is black with a yellow outline and unselectable on other connected devices without manual refresh.
- Venmo and cash both start unpaid; only verified admin confirmation changes the black square outline to green.
- Releasing a reservation makes its square gray and available again, preserving history.
- Required fields cannot be bypassed through direct API calls.
- Public board and event responses never reveal phone numbers or player surnames.
- Unauthorized admin requests fail; paid/unpaid counts and totals remain accurate.
- Reconnection restores current board state; polling works if live connection fails.
- QR replacement works and missing QR shows a placeholder.
- Closed pool rejects new reservations even if a stale browser shows availability.
- Each published axis contains each digit 0–9 exactly once.

## Organizer configuration before launch
Confirm price per square, payout structure, game/year, team logo, Venmo account and QR code, cash collection instructions, reservation deadline, privacy/retention policy and administrator credentials. Verify applicable New Jersey fundraising/gaming requirements and payment-provider terms before accepting money; do not assume a youth-team fundraiser is automatically authorized. Keep the pool closed until these items are resolved.

## Deliverables expected from the website builder
Provide working frontend and backend source, database migrations and seed script, environment-variable example, setup and deployment README, and automated tests for concurrency, authorization and payment transitions. The Markdown specification itself is not a running website or payment processor.
