# LedgerOps Gmail Mailer — Apps Script Setup (v2.1, 60+ Accounts Ready)

Deploy once per Gmail account ($0 forever, sends even when your PC is off):

1. Open `https://script.google.com/home?authuser=0` (use `authuser=1..9` inside a Chrome profile).
   - **Scaling to 60+ accounts:** Google limits multi-login inside a single Chrome profile (~10 accounts per profile). Organize 60+ accounts across **multiple Chrome profiles** (e.g., 6 profiles × 10 accounts).
2. Click **New project**, paste `Code.gs`, and press **Ctrl + S**.
   - Optional (recommended): enable *Show "appsscript.json" manifest file in editor* in Project Settings and paste `appsscript.json` so the `gmail.readonly` scope is included for exact Sent-Mail verification of interrupted rows.
3. Click **Project Settings (gear icon)** → **Script Properties** → Add:
   - Property: `SECRET_TOKEN`
   - Value: a **unique random secret of at least 24 characters** per account (use the **Generate Strong Secret** button in the extension or LedgerOps modal).
   - *(Optional)* Add `READ_ONLY_TOKEN` (≥ 24 chars) for a view-only token that cannot schedule, send, or edit.
   - *(Optional)* Add `QUOTA_RETRY_MINUTES` (default `60`, range `15`–`1440`) to tune retry cadence after a daily quota pause.
4. Click **Deploy → New deployment → Web app**:
   - **Execute as:** `Me`
   - **Who has access:** `Anyone`
5. Click **Authorize access** → pick that Gmail account → **Advanced** → **Go to [Project] (unsafe)** → **Allow**.
6. Copy the `/exec` Web App URL (not the editor URL) and save each account in **LedgerOps → Pipeline → Gmail Sync** (encrypted server-side when `INTEGRATIONS_ENCRYPTION_KEY` is configured), then export a **Sync Bundle** to import into the Chrome Extension.

### Upgrading from v2.0 → v2.1
1. Open the existing Apps Script project, replace `Code.gs` with v2.1, and press **Ctrl + S**.
2. Click **Deploy → Manage deployments → Edit (pencil) → Version: New version → Deploy** (keeps your existing `/exec` URL intact).
3. Existing v1.x/v2.0 spreadsheets are upgraded automatically on first request (`Campaigns` expands to 24 columns, `SendQueue` expands to 17 columns, and a new `Requests` tab is created for idempotent scheduling).

### Reliability & Security Guarantees (and Honest Limits)
- **Signed POST Only + Atomic Replay Guard:** Requests require HMAC-SHA256 signatures, a 5-minute timestamp window, and `ScriptLock`-guarded one-time nonce claims (`doGet` is disabled).
- **Durable Pause/Cancel:** If the queue lock is busy during a send, v2.1 returns `ok: false` (`LOCK_TIMEOUT_QUEUED_INTENT`) and stores a durable intent that is applied before the next send — it never reports false success. Emails already submitted to Gmail cannot be retracted.
- **Duplicate-Send & Idempotency Protection:** `clientRequestId` prevents duplicate campaigns on retry after timeout. Overlapping campaigns block `PENDING`, `SENDING`, `SENT`, and `UNKNOWN_VERIFY` recipients for the same pipeline unless you explicitly opt in to duplicates. Interrupted sends become `UNKNOWN_VERIFY` (never auto-retried); `reconcileUnknown` checks Sent Mail with exact address & subject matching (`CONFIRMED_SENT`, `AMBIGUOUS`, or `NOT_FOUND`).
- **Quota Recovery:** Both `0 remaining` checks and runtime Gmail quota exceptions pause active campaigns cleanly without failing queued items and retry on a rolling window (`QUOTA_RETRY_MINUTES`, default 60 min).
- **Trigger Timing:** Google Apps Script time triggers are best-effort (**±1–5 minute drift typical**); exact-second delivery is not guaranteed.
- **Template, HTML & Formula Safety:** Variable tokens match case/space/underscore-insensitively (`{{first_name}}` ↔ `{{First Name}}`), HTML emails escape interpolated values, unresolved variables are reported back, and spreadsheet cells starting with `=`, `+`, `-`, `@`, tab, or CR are neutralized and written as plain text (`@`).
