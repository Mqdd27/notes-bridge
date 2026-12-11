# Web app

A PWA for browsing your notes, jotting down new ones and deleting old ones, styled after Apple Notes, in light and dark mode. Plain HTML, CSS and ES modules, with no build step, no framework and no npm.

| File | Purpose |
| --- | --- |
| `index.html` | App shell, inline SVG icons, theme applied before first paint. |
| `app.js` | IndexedDB store, `_changes` sync, routing, rendering. |
| `app.css` | Layout and the light and dark themes (CSS variables). |
| `sw.js` | Service worker: caches the app shell, never `/db/*`. |
| `manifest.webmanifest`, `icons/` | Install metadata and icons. |
| `vendor/purify.min.js` | [DOMPurify](https://github.com/cure53/DOMPurify) **3.5.1**, MPL-2.0 or Apache-2.0. The only dependency. |

**Size:** `app.js` + `app.css` are about **8.5 KB gzipped**. DOMPurify adds about 12 KB.

## How it works

- **Login:** the app logs in with `POST /db/_session` and keeps a CouchDB cookie session. It never stores the password. Any 401 brings back the login form.
- **Sync:** the app long-polls `GET /db/notes/_changes?feed=longpoll&include_docs=true`. Changes are applied to IndexedDB together with `last_seq` in a single transaction.
- **Background:** polling stops while the tab is hidden, so a backgrounded app makes no requests. After an error or going offline, it retries with exponential backoff.
- **Offline:** everything renders from memory, so reading and searching work without a connection.
- **Rendering:** the list is rendered 100 rows at a time.
- **Note bodies:** the note HTML is sanitized with DOMPurify before it is rendered. Links open in a new tab with `rel="noopener noreferrer"`.
- **New notes:** the compose button (top right of the list) saves the note to an IndexedDB outbox first, so it works offline. The outbox is sent as `PUT /db/notes/inbox:<uuid>` whenever the app is open and online. See [New notes](#new-notes).
- **Cloudflare Access:** if the Access session expires, the app shows "Session expired. Reload". Reloading the page goes through the Access login again.

## New notes

1. **Write:** the compose button opens a plain-text form (title + text, no formatting). **Done** stores the note in the outbox. It shows in the **Queue** folder, labelled *Not sent yet* until the server has it, then *Waiting for Mac*.
2. **Send:** the outbox is sent as soon as the app is open and online, even if the note was written offline. A lost response is harmless: the server answers 409 for a document it already has.
3. **On the Mac:** at the start of its next run (at most 5 minutes) the exporter creates one note per `inbox:*` document in the folder **From Notes Bridge**. The body is the title as the first line, then each line of text as a `<div>`. The exporter records the document id in `~/Library/Application Support/notes-bridge/inbox-done.json` *before* deleting anything. A crash in between, or a re-sent document, never creates a second note.
4. **Done:** the new note is exported in the same run, then the `inbox:*` document is deleted. In the web app the entry leaves the Queue and the real note appears in **From Notes Bridge**.

**Limitations:**
- New notes only. Existing notes stay read-only, and a sent note cannot be edited or withdrawn from the app.
- Plain text, at most 20,000 characters (title at most 1,000).
- Nothing happens while the Mac is off or asleep. Notes wait on the server until it is back.

**Cancel a note that is still "Waiting for Mac".** On the server, delete its `inbox:*` document as the admin before the Mac picks it up:

```bash
cd /opt/notes-bridge/server && set -a && . ./.env && set +a
curl -s -u "$COUCHDB_USER:$COUCHDB_PASSWORD" \
  'http://127.0.0.1:8085/db/notes/_all_docs?startkey="inbox:"&endkey="inbox:\ufff0"&include_docs=true'
curl -s -u "$COUCHDB_USER:$COUCHDB_PASSWORD" -X DELETE \
  'http://127.0.0.1:8085/db/notes/inbox:<uuid>?rev=<rev>'
```

The entry disappears from the web app on its next sync. A note still marked *Not sent yet* exists only on that phone: **Sign Out and Delete Local Data** drops it.

## Deleting notes

The trash button (top right of a note) asks for confirmation, then saves a `delete:note:<id>` request to the outbox. The request is sent like a new note and shows in the **Queue** folder. Until the Mac has deleted the note, it stays in its folder, labelled *Deleting…*.

On its next run the exporter moves the note to **Recently Deleted** in Apple Notes, so it can be restored there for 30 days. The note disappears from CouchDB and from every device. The exporter only acts on notes that are live and already exported. A note that is already in Recently Deleted is never touched, so a repeated request can never delete anything for good. Editing a note's text from the app is still not possible.

## Deploy

The server serves `web/` directly, so deploying is just:

```bash
cd /opt/notes-bridge && git pull
```

When you change `app.js` or `app.css`:

1. Bump its `?v=` in `index.html` and in `SHELL` in `sw.js`.
2. Bump `CACHE` in `sw.js`.

Versioned files are cached for a year. `index.html` and `sw.js` are always revalidated, so phones pick up the new version on their next visit.

## Install on Android

1. Open `https://notes.example.com` in Chrome and sign in to Cloudflare Access, then to the app.
2. Open the menu (⋮) and choose **Add to Home screen** (or **Install app**).

## Reset local data

In the app, open the **⋯** menu and choose **Sign Out and Delete Local Data**. This logs out and clears IndexedDB. The next login downloads everything again.

To also drop the cached app shell, clear the site data in Chrome: **Settings → Site settings → All sites → your domain → Delete data**.

## Test data

On the server, add six sample notes (with a checklist, a table, nested folders and a `<script>` that must not run), and remove them again:

```bash
server/seed-test.sh
server/seed-test.sh --delete
```

## Known limitations

- Apple Notes does not export checklist state, so real checklists show as plain lists. `ul.checklist` / `li.checked` styles exist for data that does include it.
- Images show once loaded online, then come from the `notes-img` cache (cleared on sign-out). Other attachments are not exported.
