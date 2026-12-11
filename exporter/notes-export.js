// notes-bridge exporter: Apple Notes -> CouchDB (one-way).
// Run: osascript -l JavaScript notes-export.js [--dry-run] [--full]
// Only uses what ships with macOS: JXA, curl, security.

ObjC.import('Foundation');
ObjC.import('stdlib');

const ENV = ObjC.unwrap($.NSProcessInfo.processInfo.environment);
const env = (k, d) => (ENV[k] ? ObjC.unwrap(ENV[k]) : d);

const DB_URL = env('NOTES_BRIDGE_URL', '').replace(/\/+$/, ''); // e.g. https://notes.example.com/db/notes
const KEYCHAIN_SERVICE = env('NOTES_BRIDGE_KEYCHAIN_SERVICE', 'notes-bridge');
// "Recently Deleted" has no flag in the scripting API, so it is skipped by name (English + Indonesian UI).
const SKIP_FOLDERS = env('NOTES_BRIDGE_SKIP_FOLDERS', 'Recently Deleted,Baru Dihapus').split(',').map(s => s.trim());
const STATE_DIR = env('HOME', '') + '/Library/Application Support/notes-bridge';
// New notes from the web app (inbox:* documents) land here.
const INBOX_ACCOUNT = env('NOTES_BRIDGE_INBOX_ACCOUNT', 'iCloud');
const INBOX_FOLDER = env('NOTES_BRIDGE_INBOX_FOLDER', 'From Notes Bridge');
const BATCH = 100;

const app = Application.currentApplication();
app.includeStandardAdditions = true;
const fm = $.NSFileManager.defaultManager;

const log = (...a) => console.log(...a); // JXA console.log -> stderr

// ---------- files ----------
function readFile(path) {
  const s = $.NSString.stringWithContentsOfFileEncodingError(path, $.NSUTF8StringEncoding, null);
  return s.isNil() ? null : ObjC.unwrap(s);
}
function writeFile(path, text) {
  $(text).writeToFileAtomicallyEncodingError(path, true, $.NSUTF8StringEncoding, null);
}
function mkdirp(path) {
  fm.createDirectoryAtPathWithIntermediateDirectoriesAttributesError(path, true, $(), null);
}
function cwd() { return ObjC.unwrap(fm.currentDirectoryPath); }

// ---------- secrets + http ----------
function secret(account) {
  return app.doShellScript(`/usr/bin/security find-generic-password -s '${KEYCHAIN_SERVICE}' -a '${account}' -w`);
}

let CREDS = null;
function creds() {
  if (!CREDS) CREDS = {
    cfId: secret('cf-client-id'),
    cfSecret: secret('cf-client-secret'),
    user: secret('couch-user'),
    pass: secret('couch-password'),
  };
  return CREDS;
}

// curl config-file quoting: wrap in "", escape \ and "
const q = s => '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';

// Secrets go to curl via stdin (--config -), never argv or log.
function http(method, url, body) {
  const c = creds();
  const cfg = [
    `url = ${q(url)}`,
    `request = ${q(method)}`,
    `header = ${q('CF-Access-Client-Id: ' + c.cfId)}`,
    `header = ${q('CF-Access-Client-Secret: ' + c.cfSecret)}`,
    `header = ${q('Content-Type: application/json')}`,
    `user = ${q(c.user + ':' + c.pass)}`,
    'silent', 'show-error', 'max-time = 120',
    `write-out = ${q('\\n%{http_code}')}`,
  ];
  let bodyPath = null;
  if (body !== undefined) {
    bodyPath = STATE_DIR + '/request-body.json';
    writeFile(bodyPath, JSON.stringify(body));
    cfg.push(`data-binary = ${q('@' + bodyPath)}`);
  }

  const task = $.NSTask.alloc.init;
  task.launchPath = '/usr/bin/curl';
  task.arguments = ['--config', '-'];
  const inP = $.NSPipe.pipe, outP = $.NSPipe.pipe;
  task.standardInput = inP;
  task.standardOutput = outP;
  task.launch;
  inP.fileHandleForWriting.writeData($(cfg.join('\n') + '\n').dataUsingEncoding($.NSUTF8StringEncoding));
  inP.fileHandleForWriting.closeFile;
  const data = outP.fileHandleForReading.readDataToEndOfFile;
  task.waitUntilExit;
  if (bodyPath) fm.removeItemAtPathError(bodyPath, null);

  const out = ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding)) || '';
  const nl = out.lastIndexOf('\n');
  const status = parseInt(out.slice(nl + 1), 10) || 0;
  const text = out.slice(0, nl);
  if (status < 200 || status >= 300) throw new Error(`${method} ${url} -> HTTP ${status}`);
  return JSON.parse(text);
}

// ---------- Apple Notes ----------
const Notes = Application('Notes');

// Bulk-read id / modificationDate / passwordProtected per folder (3 Apple Events per folder, not per note).
function listNotes() {
  const notes = [];
  const seenFolders = new Set();
  function walk(folder, account, path) {
    const fid = folder.id();
    if (seenFolders.has(fid)) return;
    seenFolders.add(fid);
    const name = folder.name();
    if (SKIP_FOLDERS.includes(name)) return;
    const full = path ? path + '/' + name : name;
    const ids = folder.notes.id();
    const mods = folder.notes.modificationDate();
    const locked = folder.notes.passwordProtected();
    for (let i = 0; i < ids.length; i++) {
      notes.push({ id: ids[i], modified: mods[i].toISOString(), locked: locked[i], folderRef: folder, index: i, folder: full, account });
    }
    for (const sub of folder.folders()) walk(sub, account, full);
  }
  for (const acc of Notes.accounts()) {
    const accName = acc.name(), accId = acc.id();
    // acc.folders() may include nested folders; start only from top-level ones so paths come out right.
    // (container().class() throws "Can't convert types" in Notes, so compare ids.)
    for (const f of acc.folders()) {
      if (f.container().id() === accId) walk(f, accName, '');
    }
  }
  return notes;
}

// Inline images (drawings, photos) become CouchDB attachments: the html keeps
// <img data-att="img0.png"> and the web app points it at the attachment URL.
// Anything else (<img> without a data: URI, PDFs and other files) is dropped.
const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/heic': 'heic', 'image/webp': 'webp' };
function splitImages(body) {
  const att = {};
  let k = 0;
  const html = body.replace(/<img\b[^>]*>/gi, tag => {
    const m = tag.match(/src="data:(image\/[\w.+-]+);base64,([^"]+)"/i);
    if (!m) return '';
    const name = `img${k++}.${EXT[m[1].toLowerCase()] || 'bin'}`;
    att[name] = { content_type: m[1], data: m[2].replace(/\s+/g, '') };
    return `<img data-att="${name}">`;
  });
  return { html, att };
}

function toDoc(n) {
  const note = n.folderRef.notes[n.index];
  const { html, att } = splitImages(note.body());
  return {
    _id: 'note:' + encodeURIComponent(n.id),
    type: 'note',
    title: note.name(),
    folder: n.folder,
    account: n.account,
    html,
    _attachments: att,
    text: note.plaintext(),
    created: note.creationDate().toISOString(),
    modified: n.modified,
  };
}

// ---------- inbox: notes created in the web app ----------
const escHtml = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function inboxFolder() {
  const acc = Notes.accounts.whose({ name: INBOX_ACCOUNT })()[0] || Notes.defaultAccount();
  const find = () => acc.folders.whose({ name: INBOX_FOLDER })()[0];
  if (!find()) acc.folders.push(Notes.Folder({ name: INBOX_FOLDER }));
  return find();
}

// Creates one Apple Note per inbox:* document and returns the documents, to be deleted
// once the run has exported the new notes. Created ids are recorded in their own file
// (so --full cannot forget them) before anything is deleted: a crash in between, or a
// web app that re-sends a document, never makes a second note.
// ponytail: the done-list only grows (~50 bytes per note); prune it if that ever matters.
function createFromInbox(c) {
  const path = STATE_DIR + '/inbox-done.json';
  const done = new Set(JSON.parse(readFile(path) || '[]'));
  const u = encodeURIComponent;
  const rows = http('GET', `${DB_URL}/_all_docs?include_docs=true&startkey=${u('"inbox:"')}&endkey=${u('"inbox:\ufff0"')}`).rows;
  const docs = [];
  let folder = null;
  for (const { doc } of rows) {
    try {
      if (!done.has(doc._id)) {
        folder = folder || inboxFolder();
        const lines = [String(doc.title || ''), ...String(doc.text || '').split('\n')];
        folder.notes.push(Notes.Note({ body: lines.map(l => `<div>${l ? escHtml(l) : '<br>'}</div>`).join('') }));
        done.add(doc._id);
        writeFile(path, JSON.stringify([...done]));
      }
      docs.push(doc);
    } catch (e) {
      c.inboxFailed++;
      log(`error creating note from ${doc._id}: ${e.message}`);
    }
  }
  return docs;
}

// ---------- delete requests from the web app ----------
// delete:note:<id> documents. Returns them, to be removed once the run is done.
function deleteRequests() {
  const u = encodeURIComponent;
  return http('GET', `${DB_URL}/_all_docs?include_docs=true&startkey=${u('"delete:note:"')}&endkey=${u('"delete:note:\ufff0"')}`)
    .rows.map(r => r.doc);
}

// ---------- CouchDB send ----------
// Returns { ok: Map(_id -> rev), failed: [_id] }. Retries conflicts once with the latest _rev.
function bulkSend(docs) {
  const ok = new Map(), failed = [];
  for (let i = 0; i < docs.length; i += BATCH) {
    let batch = docs.slice(i, i + BATCH);
    for (let attempt = 0; attempt < 2 && batch.length; attempt++) {
      const res = http('POST', DB_URL + '/_bulk_docs', { docs: batch });
      const conflicts = [];
      res.forEach((r, k) => {
        if (r.ok) ok.set(r.id, r.rev);
        else if (r.error === 'conflict' && attempt === 0) conflicts.push(batch[k]);
        else failed.push(r.id);
      });
      if (!conflicts.length) break;
      const revs = http('POST', DB_URL + '/_all_docs', { keys: conflicts.map(d => d._id) }).rows;
      batch = [];
      conflicts.forEach((d, k) => {
        const row = revs[k];
        const exists = row && row.value && !row.value.deleted;
        if (d._deleted && !exists) { ok.set(d._id, null); return; } // already gone
        batch.push(Object.assign({}, d, { _rev: exists ? row.value.rev : undefined }));
      });
    }
  }
  return { ok, failed };
}

// ---------- main ----------
function run(argv) {
  const t0 = Date.now();
  const dry = argv.includes('--dry-run');
  const full = argv.includes('--full');
  if (!dry && !DB_URL) { log('fatal: NOTES_BRIDGE_URL is not set (see README)'); $.exit(1); }
  mkdirp(STATE_DIR);
  // Dry runs keep their own state so they never poison the real one.
  const statePath = STATE_DIR + (dry ? '/state.dry-run.json' : '/state.json');
  const state = full ? {} : JSON.parse(readFile(statePath) || '{}');
  const prevState = JSON.parse(readFile(statePath) || '{}'); // for revs even on --full
  const saveState = () => writeFile(statePath, JSON.stringify(state));

  const c = { read: 0, sent: 0, deleted: 0, skipped: 0, errors: 0, inbox: 0, inboxFailed: 0, removed: 0, removeFailed: 0 };
  let fatal = false;

  try {
    // First turn web app inbox documents into notes, so this run exports them.
    let inbox = [];
    if (!dry) {
      try { inbox = createFromInbox(c); } catch (e) { c.inboxFailed++; log(`error reading inbox: ${e.message}`); }
    }

    let all = listNotes();
    c.read = all.length;

    // Delete notes the web app asked to delete. Only notes that are live (not in Recently
    // Deleted, which listNotes skips) and already exported qualify, so a repeated request
    // can never delete a note for good. Notes.delete moves it to Recently Deleted.
    let delReqs = [];
    const keep = new Set(); // failed deletions: keep the request for the next run
    if (!dry) {
      try {
        delReqs = deleteRequests();
        const want = new Set(delReqs.map(d => decodeURIComponent(d._id.slice('delete:note:'.length))));
        all = all.filter(n => {
          if (!want.has(n.id) || n.locked || !state[n.id]) return true;
          try { Notes.delete(n.folderRef.notes.byId(n.id)); c.removed++; return false; } catch (e) {
            c.removeFailed++; keep.add('delete:note:' + encodeURIComponent(n.id));
            log(`error deleting note ${n.id}: ${e.message}`); return true;
          }
        });
      } catch (e) { c.removeFailed++; log(`error reading delete requests: ${e.message}`); }
    }
    const live = new Set();
    const changed = [];
    for (const n of all) {
      if (n.locked) { c.skipped++; continue; }
      live.add(n.id);
      if (!state[n.id] || state[n.id].modified !== n.modified) changed.push(n);
    }

    const docs = [], modById = {};
    for (const n of changed) {
      try {
        const d = toDoc(n);
        const prev = state[n.id] || prevState[n.id];
        if (prev && prev.rev) d._rev = prev.rev;
        docs.push(d);
        modById[d._id] = n.id;
      } catch (e) {
        c.errors++;
        log(`error reading note ${n.id}: ${e.message}`);
      }
    }

    // Gone from Notes (or now locked) -> delete in CouchDB.
    const dels = Object.keys(dry ? {} : state).filter(id => !live.has(id))
      .map(id => ({ _id: 'note:' + encodeURIComponent(id), _rev: state[id].rev, _deleted: true }));

    if (dry) {
      const outDir = cwd() + '/out';
      mkdirp(outDir);
      for (const d of docs) {
        writeFile(`${outDir}/${d._id.replace(/^note:/, '')}.json`, JSON.stringify(d, null, 2));
        state[modById[d._id]] = { modified: d.modified };
        c.sent++;
      }
      for (const id of Object.keys(state)) if (!live.has(id)) { delete state[id]; c.deleted++; }
      saveState();
      log(`dry-run: wrote ${c.sent} file(s) to ${outDir}`);
    } else {
      if (docs.length) {
        const r = bulkSend(docs);
        for (const d of docs) {
          if (r.ok.has(d._id)) { state[modById[d._id]] = { modified: d.modified, rev: r.ok.get(d._id) }; c.sent++; }
        }
        c.errors += r.failed.length;
        r.failed.forEach(id => log(`error sending ${id}`));
        saveState();
      }
      if (dels.length) {
        const r = bulkSend(dels);
        for (const d of dels) {
          if (r.ok.has(d._id)) { delete state[decodeURIComponent(d._id.slice(5))]; c.deleted++; }
        }
        c.errors += r.failed.length;
        saveState();
      }
      // Requests are done: the new notes and the deletions are on the server now.
      const reqs = [...inbox, ...delReqs.filter(d => !keep.has(d._id))];
      if (reqs.length) {
        const r = bulkSend(reqs.map(d => ({ _id: d._id, _rev: d._rev, _deleted: true })));
        c.inbox = inbox.filter(d => r.ok.has(d._id)).length;
        c.inboxFailed += inbox.length - c.inbox;
        r.failed.forEach(id => log(`error deleting ${id}`));
      }
    }
  } catch (e) {
    fatal = true;
    c.errors++;
    log(`fatal: ${e.message}`);
  }

  log(`read=${c.read} sent=${c.sent} deleted=${c.deleted} skipped_locked=${c.skipped} errors=${c.errors} inbox=${c.inbox} inbox_failed=${c.inboxFailed} removed=${c.removed} remove_failed=${c.removeFailed} duration=${((Date.now() - t0) / 1000).toFixed(1)}s${dry ? ' (dry-run)' : ''}`);
  if (fatal) $.exit(1);
}
