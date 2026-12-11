# Web app

A read-only PWA for browsing your notes, styled after Apple Notes, in light and dark mode. Plain HTML, CSS and ES modules, with no build step, no framework and no npm.

| File | Purpose |
| --- | --- |
| `index.html` | App shell, inline SVG icons, theme applied before first paint. |
| `app.js` | IndexedDB store, `_changes` sync, routing, rendering. |
| `app.css` | Layout and the light and dark themes (CSS variables). |
| `sw.js` | Service worker: caches the app shell, never `/db/*`. |
| `manifest.webmanifest`, `icons/` | Install metadata and icons. |
| `vendor/purify.min.js` | [DOMPurify](https://github.com/cure53/DOMPurify) **3.5.1**, MPL-2.0 or Apache-2.0. The only dependency. |

**Size:** `app.js` + `app.css` are about **7.4 KB gzipped**. DOMPurify adds about 12 KB.

## How it works

- **Login:** the app logs in with `POST /db/_session` and keeps a CouchDB cookie session. It never stores the password. Any 401 brings back the login form.
- **Sync:** the app long-polls `GET /db/notes/_changes?feed=longpoll&include_docs=true`. Changes are applied to IndexedDB together with `last_seq` in a single transaction.
- **Background:** polling stops while the tab is hidden, so a backgrounded app makes no requests. After an error or going offline, it retries with exponential backoff.
- **Offline:** everything renders from memory, so reading and searching work without a connection.
- **Rendering:** the list is rendered 100 rows at a time.
- **Note bodies:** the note HTML is sanitized with DOMPurify before it is rendered. Links open in a new tab with `rel="noopener noreferrer"`.
- **Cloudflare Access:** if the Access session expires, the app shows "Sesi habis. Muat ulang". Reloading the page goes through the Access login again.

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

In the app, open the **⋯** menu and choose **Keluar dan hapus data lokal**. This logs out and clears IndexedDB. The next login downloads everything again.

To also drop the cached app shell, clear the site data in Chrome: **Settings → Site settings → All sites → your domain → Delete data**.

## Test data

On the server, add six sample notes (with a checklist, a table, nested folders and a `<script>` that must not run), and remove them again:

```bash
server/seed-test.sh
server/seed-test.sh --delete
```

## Known limitations

- Apple Notes does not export checklist state, so real checklists show as plain lists. `ul.checklist` / `li.checked` styles exist for data that does include it.
- Attachments and images are not exported (v1 is text only).
