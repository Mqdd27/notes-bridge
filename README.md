# notes-bridge

Read your Apple Notes on any device with a browser, Android included, without third-party note apps.

notes-bridge exports Apple Notes from a Mac to a self-hosted CouchDB, and a lightweight PWA reads them from there. The sync is one-way and the web app is read-only, so nothing can ever corrupt your notes.

```
Apple Notes (Mac) ──► exporter (JXA, launchd) ──► reverse proxy /db ──► CouchDB ──► PWA (offline, IndexedDB)
```

> **Status:** early. Exporter, server and web app work; scheduled sync is next.

## Features

- **Zero dependencies on the Mac.** The exporter only uses what ships with macOS: `osascript` (JavaScript for Automation), `curl` and `security`. No Python, Node, Homebrew or Xcode.
- **Incremental.** Only new or modified notes are sent. Notes deleted in Apple Notes are deleted in CouchDB.
- **Fast.** Metadata is read in bulk, so a run with no changes takes about a second.
- **Secrets stay in the Keychain.** Credentials are passed to `curl` over stdin, so they never appear in the process list or in logs.
- **Behind Cloudflare Access (optional).** Requests can carry a Cloudflare Access service token.

### Limitations

- Text only for now: attachments and inline images are not exported.
- Password-protected notes are skipped.
- macOS only (Apple Notes has no API elsewhere).

## Exporter

| File | Purpose |
| --- | --- |
| `exporter/notes-export.js` | The exporter (JXA). |
| `exporter/run.sh` | Wrapper: loads `exporter/.env`, runs the exporter, appends to the log. |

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

### Configuration

| Variable | Default | Description |
| --- | --- | --- |
| `NOTES_BRIDGE_URL` | (required) | CouchDB database URL, e.g. `https://notes.example.com/db/notes`. |
| `NOTES_BRIDGE_KEYCHAIN_SERVICE` | `notes-bridge` | Keychain service holding the credentials. |
| `NOTES_BRIDGE_SKIP_FOLDERS` | `Recently Deleted,Baru Dihapus` | Comma-separated folder names to skip. Add the name your macOS language uses for "Recently Deleted". |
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
- [x] Read-only PWA in the style of Apple Notes ([web/README.md](web/README.md))
- [ ] Scheduled sync with launchd
- [ ] Create new notes from the web app
