# notes-bridge

Read your Apple Notes on any device with a browser, Android included, without third-party note apps.

notes-bridge exports Apple Notes from a Mac to a self-hosted CouchDB, and a lightweight PWA reads them from there. Note contents only ever flow one way, from the Mac to the browser, so nothing can corrupt them. The web app can only ask for two things, a *new* note or a note *deleted*, and the Mac carries them out in Apple Notes.

```
Mac                                  Home server (Docker)                      Any browser
┌──────────────────────┐   HTTPS    ┌───────────────────────────────┐        ┌─────────────────┐
│ Apple Notes          │  (tunnel,  │ Caddy :8085                   │  HTTPS │ PWA             │
│   ▲ JXA, every 5 min │   access)  │  ├─ /      static web app     │ ◄────► │  IndexedDB      │
│ exporter (launchd) ──┼──────────► │  └─ /db/*  CouchDB  (notes)   │        │  _changes sync  │
└──────────────────────┘ _bulk_docs └───────────────────────────────┘        └─────────────────┘
```

- **Mac:** a LaunchAgent runs the exporter every 5 minutes. It reads Apple Notes over Apple Events and pushes only what changed, as user `notes_writer`.
- **Server:** CouchDB holds one document per note. Caddy serves the web app and proxies `/db`. Cloudflare Tunnel and Access in front are optional.
- **Browser:** the PWA logs in as `notes_web`, keeps a copy in IndexedDB and follows `_changes` while it is open. New notes written there become `inbox:*` documents, and deleting a note creates a `delete:note:*` document. On its next run the exporter carries them out in Apple Notes (new notes go to the folder **From Notes Bridge**, deleted ones to Recently Deleted) and removes the requests.

> **Status:** exporter, server, web app and scheduled sync work. Creating notes from the web app is next.

## Features

- **Zero dependencies on the Mac.** The exporter only uses what ships with macOS: `osascript` (JavaScript for Automation), `curl` and `security`. No Python, Node, Homebrew or Xcode.
- **Incremental.** Only new or modified notes are sent. Notes deleted in Apple Notes are deleted in CouchDB.
- **Fast.** Metadata is read in bulk, so a run with no changes takes about a second.
- **Secrets stay in the Keychain.** Credentials are passed to `curl` over stdin, so they never appear in the process list or in logs.
- **Behind Cloudflare Access (optional).** Requests can carry a Cloudflare Access service token.

### Limitations

- Inline images (drawings, photos) are stored as CouchDB attachments. Other attachments (PDFs, audio, files) are not exported.
- Password-protected notes are skipped.
- macOS only (Apple Notes has no API elsewhere).

## Exporter

| File | Purpose |
| --- | --- |
| `exporter/notes-export.js` | The exporter (JXA). |
| `exporter/run.sh` | Wrapper: loads `exporter/.env`, runs the exporter, appends to the log. |
| `exporter/install.sh`, `exporter/uninstall.sh` | Add or remove the LaunchAgent that runs the exporter every 5 minutes. |

### 1. Try it without a server

```bash
git clone https://github.com/<you>/notes-bridge.git
cd notes-bridge
exporter/run.sh --dry-run
```

macOS asks whether your terminal may control **Notes**: choose **OK**. (Changed your mind later? System Settings → Privacy & Security → Automation.)

A dry run sends nothing. It writes one JSON document per note to `exporter/out/` and prints a summary:

```
read=156 sent=154 deleted=0 skipped_locked=2 errors=0 duration=12.8s (dry-run)
```

A dry run keeps its own state, so running it twice only rewrites notes that changed in between.

### 2. Configure

Create `exporter/.env` (git-ignored):

```bash
NOTES_BRIDGE_URL=https://notes.example.com/db/notes
```

Store the credentials in the Keychain under the service `notes-bridge`. `-w` with no value makes `security` prompt for it, so the secret stays out of your shell history:

```bash
security add-generic-password -U -s notes-bridge -a couch-user       -w
security add-generic-password -U -s notes-bridge -a couch-password   -w
security add-generic-password -U -s notes-bridge -a cf-client-id     -w   # Cloudflare Access service token
security add-generic-password -U -s notes-bridge -a cf-client-secret -w
```

On the first real run macOS asks whether `security` may read these items: choose **Always Allow**.

### 3. Run

```bash
exporter/run.sh          # sync changes
exporter/run.sh --full   # ignore saved state and resend every note
```

Logs go to `~/Library/Logs/notes-bridge.log`.

### 4. Run every 5 minutes

```bash
exporter/install.sh     # install and run once now
exporter/uninstall.sh   # remove (keeps log and sync state)
```

`install.sh` copies `run.sh`, `notes-export.js` and `.env` to `~/Library/Application Support/notes-bridge/bin/` and points a LaunchAgent (`~/Library/LaunchAgents/local.notes-bridge.plist`) at that copy. LaunchAgents may not read `~/Documents`, `~/Desktop` or iCloud Drive, so running from a clone there would fail with exit code 126. **Re-run `install.sh` after pulling changes or editing `.env`.**

- **Schedule:** every 300 s and at login. launchd never starts a second run while one is still going. Runs missed while the Mac sleeps are coalesced into one run after it wakes.
- **Permissions:** the scheduled runs use `osascript` directly, so macOS may ask once more whether it may control **Notes**, or whether `security` may read the Keychain items. Answer **OK** / **Always Allow**. If you miss the dialog, the log shows `Not authorized to send Apple events to Notes` (error -1743). Enable `osascript` under System Settings → Privacy & Security → Automation → Notes, then wait for the next run or start one with `launchctl kickstart gui/$(id -u)/local.notes-bridge`.
- **Failures:** after 3 failed runs in a row you get one macOS notification. The counter resets on the next successful run.

### Logs

```bash
tail -f ~/Library/Logs/notes-bridge.log
launchctl print gui/$(id -u)/local.notes-bridge | grep -E 'runs|last exit'
```

Each run logs one line: `read=… sent=… deleted=… skipped_locked=… errors=… duration=…`. When the log grows past 1 MB, `run.sh` keeps only its newest half.

### Full resync

```bash
exporter/run.sh --full
```

This resends every note, ignoring saved state. Use it after restoring or recreating the CouchDB database. It is safe while the LaunchAgent is installed.

### Configuration

| Variable | Default | Description |
| --- | --- | --- |
| `NOTES_BRIDGE_URL` | (required) | CouchDB database URL, e.g. `https://notes.example.com/db/notes`. |
| `NOTES_BRIDGE_KEYCHAIN_SERVICE` | `notes-bridge` | Keychain service holding the credentials. |
| `NOTES_BRIDGE_SKIP_FOLDERS` | `Recently Deleted,Baru Dihapus` | Comma-separated folder names to skip. Add the name your macOS language uses for "Recently Deleted". |
| `NOTES_BRIDGE_INBOX_FOLDER` | `From Notes Bridge` | Folder that receives notes created in the web app. Created if missing. |
| `NOTES_BRIDGE_INBOX_ACCOUNT` | `iCloud` | Account that holds that folder (falls back to the default account). |
| `NOTES_BRIDGE_LOG` | `~/Library/Logs/notes-bridge.log` | Log file. |

State is kept in `~/Library/Application Support/notes-bridge/`.

## Data model

Database `notes`, one document per note:

```json
{
  "_id": "note:<URL-encoded Apple Notes id>",
  "type": "note",
  "title": "Groceries",
  "folder": "Personal/Home",
  "account": "iCloud",
  "html": "<div>…</div>",
  "text": "plain text, for search",
  "created": "2026-01-31T09:00:00.000Z",
  "modified": "2026-02-01T10:30:00.000Z"
}
```

Nested folders are stored as a path (`Parent/Child`). Notes removed from Apple Notes become `_deleted` documents.

## Roadmap

- [x] Exporter
- [x] Server: CouchDB + Caddy behind Cloudflare Tunnel ([server/README.md](server/README.md))
- [x] PWA in the style of Apple Notes ([web/README.md](web/README.md))
- [x] Scheduled sync with launchd
- [x] Create and delete notes from the web app
