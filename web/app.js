// notes-bridge web app: read-only Apple Notes viewer.
// One-way sync from CouchDB _changes into IndexedDB; everything renders from memory.

const DB = '/db';
const ALL = '*';          // "all notes" pseudo-folder
const PAGE = 100;         // list rows rendered per chunk
const DAY = 864e5;

const $ = s => document.querySelector(s);
const enc = encodeURIComponent;
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

// ---------- IndexedDB ----------
let dbp;
const idb = () => dbp ||= new Promise((res, rej) => {
  const r = indexedDB.open('notes-bridge', 1);
  r.onupgradeneeded = () => {
    r.result.createObjectStore('notes', { keyPath: '_id' });
    r.result.createObjectStore('meta');
  };
  r.onsuccess = () => res(r.result);
  r.onerror = () => rej(r.error);
});
async function tx(stores, mode, fn) {
  const db = await idb();
  return new Promise((res, rej) => {
    const t = db.transaction(stores, mode);
    const req = fn(t);
    t.oncomplete = () => res(req && req.result);
    t.onerror = t.onabort = () => rej(t.error);
  });
}
const idbAll = () => tx('notes', 'readonly', t => t.objectStore('notes').getAll());
const metaGet = k => tx('meta', 'readonly', t => t.objectStore('meta').get(k));
// Notes and last_seq in one transaction, so a crash never skips changes.
const idbApply = (puts, dels, seq) => tx(['notes', 'meta'], 'readwrite', t => {
  const s = t.objectStore('notes');
  puts.forEach(d => s.put(d));
  dels.forEach(id => s.delete(id));
  t.objectStore('meta').put(seq, 'last_seq');
});
const idbClear = () => tx(['notes', 'meta'], 'readwrite', t => {
  t.objectStore('notes').clear();
  t.objectStore('meta').clear();
});

// ---------- state ----------
const notes = new Map();  // _id -> doc (+ _s search text, _snip)
let route = { view: 'folders', folder: ALL, id: null };
let query = '';

const fkey = d => `${d.account}|${d.folder}`;
const leaf = path => path.split('/').pop();
const folderName = k => k === ALL ? 'Semua' : leaf(k.slice(k.indexOf('|') + 1));

function prep(d) {
  const title = d.title || '';
  const lines = (d.text || '').split('\n');
  if (lines[0].trim() === title.trim()) lines.shift();
  d._snip = lines.join(' ').replace(/\s+/g, ' ').trim().slice(0, 140) || 'Tidak ada teks tambahan';
  d._s = (title + '\n' + (d.text || '')).toLowerCase();
  return d;
}

// ---------- dates ----------
const TIME = new Intl.DateTimeFormat('id-ID', { hour: '2-digit', minute: '2-digit' });
const WEEKDAY = new Intl.DateTimeFormat('id-ID', { weekday: 'long' });
const MONTH = new Intl.DateTimeFormat('id-ID', { month: 'long', year: 'numeric' });
const LONG = new Intl.DateTimeFormat('id-ID', { dateStyle: 'long', timeStyle: 'short' });
const today = () => { const n = new Date(); return new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime(); };
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);

function fmtDate(iso) {
  const t = new Date(iso), start = today();
  if (t >= start) return TIME.format(t);
  if (t >= start - DAY) return 'Kemarin';
  if (t >= start - 6 * DAY) return cap(WEEKDAY.format(t));
  const p = n => String(n).padStart(2, '0');
  return `${p(t.getDate())}/${p(t.getMonth() + 1)}/${p(t.getFullYear() % 100)}`;
}
function groupOf(iso) {
  const t = new Date(iso), start = today();
  if (t >= start) return 'Hari Ini';
  if (t >= start - 7 * DAY) return '7 Hari Terakhir';
  if (t >= start - 30 * DAY) return '30 Hari Terakhir';
  return cap(MONTH.format(t));
}

// ---------- sanitizing ----------
DOMPurify.addHook('afterSanitizeAttributes', n => {
  if (n.tagName === 'A') { n.setAttribute('target', '_blank'); n.setAttribute('rel', 'noopener noreferrer'); }
});
const clean = html => DOMPurify.sanitize(html || '', {
  FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select'],
});

// ---------- render: folders ----------
function renderFolders() {
  const counts = new Map(), accounts = new Set();
  for (const d of notes.values()) {
    const k = fkey(d);
    counts.set(k, (counts.get(k) || 0) + 1);
    accounts.add(d.account);
  }
  const row = (k, name, n, depth) =>
    `<a class="folder" href="#/f/${enc(k)}" data-k="${esc(k)}" style="--depth:${depth}">` +
    `<svg><use href="#i-folder"/></svg><span class="name">${esc(name)}</span><span class="count">${n}</span></a>`;

  let html = row(ALL, 'Semua', notes.size, 0), lastAcc;
  for (const k of [...counts.keys()].sort((a, b) => a.localeCompare(b, 'id'))) {
    const i = k.indexOf('|'), acc = k.slice(0, i), path = k.slice(i + 1);
    if (accounts.size > 1 && acc !== lastAcc) { html += `<p class="group-label">${esc(acc)}</p>`; lastAcc = acc; }
    html += row(k, leaf(path), counts.get(k), path.split('/').length - 1);
  }
  $('#folder-list').innerHTML = html;
  markFolder();
}
function markFolder() {
  for (const a of document.querySelectorAll('.folder')) a.classList.toggle('sel', a.dataset.k === route.folder);
}

// ---------- render: note list (chunked) ----------
let items = [], shown = 0, lastGroup = null;
const more = new IntersectionObserver(es => {
  for (const e of es) if (e.isIntersecting) { more.unobserve(e.target); e.target.remove(); showMore(); }
}, { root: $('#note-list'), rootMargin: '600px' });

function renderList() {
  const f = route.folder, q = query.trim().toLowerCase();
  items = [...notes.values()]
    .filter(d => (f === ALL || fkey(d) === f) && (!q || d._s.includes(q)))
    .sort((a, b) => (a.modified < b.modified ? 1 : -1));
  $('#list-title').textContent = folderName(f);
  const box = $('#note-list'), top = box.scrollTop;
  box.innerHTML = items.length ? '' : `<p class="empty">${q ? 'Tidak ada hasil' : 'Tidak ada catatan'}</p>`;
  shown = 0; lastGroup = null;
  showMore();
  box.scrollTop = top;
}
function showMore() {
  let html = '';
  const end = Math.min(shown + PAGE, items.length);
  for (; shown < end; shown++) {
    const d = items[shown], g = groupOf(d.modified);
    if (g !== lastGroup) { html += `<h2 class="group">${g}</h2>`; lastGroup = g; }
    html += `<a class="row" href="#/n/${enc(route.folder)}/${enc(d._id)}" data-id="${esc(d._id)}">` +
      `<div class="row-title">${esc(d.title || 'Catatan Baru')}</div>` +
      `<div class="row-sub"><time>${fmtDate(d.modified)}</time>${esc(d._snip)}</div>` +
      (route.folder === ALL ? `<div class="row-folder"><svg><use href="#i-folder"/></svg>${esc(leaf(d.folder))}</div>` : '') +
      `</a>`;
  }
  if (shown < items.length) html += '<div class="more"></div>';
  const box = $('#note-list');
  box.insertAdjacentHTML('beforeend', html);
  const s = box.querySelector('.more');
  if (s) more.observe(s);
  markRow();
}
function markRow() {
  for (const a of document.querySelectorAll('.row')) a.classList.toggle('sel', a.dataset.id === route.id);
}

// ---------- render: note ----------
function renderNote() {
  const box = $('#note-body'), d = route.id && notes.get(route.id);
  const back = $('#note-back');
  back.href = `#/f/${enc(route.folder)}`;
  back.querySelector('span').textContent = folderName(route.folder);
  if (!d) {
    box.dataset.key = '';
    box.innerHTML = route.id ? '<p class="empty">Catatan tidak ditemukan</p>' : '';
    return;
  }
  const key = d._id + d._rev;
  if (box.dataset.key === key) return;
  box.dataset.key = key;
  box.innerHTML = `<p class="note-date">${LONG.format(new Date(d.modified))}</p><div class="note-content">${clean(d.html)}</div>`;
  box.scrollTop = 0;
}

// ---------- routing: #/  #/f/<folder>  #/n/<folder>/<id> ----------
function parseRoute() {
  const [, kind, a, b] = location.hash.split('/');
  const folder = a ? decodeURIComponent(a) : ALL;
  if (kind === 'n' && b) return { view: 'note', folder, id: decodeURIComponent(b) };
  if (kind === 'f') return { view: 'list', folder, id: null };
  return { view: 'folders', folder: ALL, id: null };
}
function onRoute() {
  const prev = route;
  route = parseRoute();
  document.body.dataset.view = route.view;
  if (prev.folder !== route.folder) {
    query = $('#search').value = '';
    $('#note-list').scrollTop = 0;
    renderList();
  }
  markFolder(); markRow(); renderNote();
}
function renderAll() { renderFolders(); renderList(); renderNote(); }

// ---------- sync ----------
let ctl = null, syncing = false, wake = null;
const setSync = html => { $('#sync').innerHTML = html; };
const sleep = ms => new Promise(r => { const t = setTimeout(r, ms); wake = () => { clearTimeout(t); r(); }; });

async function applyChanges(results, seq) {
  const puts = [], dels = [];
  for (const r of results) {
    if (r.deleted) { dels.push(r.id); notes.delete(r.id); }
    else if (r.doc && r.doc.type === 'note') { puts.push(r.doc); notes.set(r.id, prep({ ...r.doc })); }
  }
  await idbApply(puts, dels, seq);
  if (puts.length || dels.length) renderAll();
}

async function syncLoop() {
  if (syncing || document.hidden) return;
  syncing = true;
  let delay = 2000;
  setSync('Menyinkronkan…');
  try {
    while (!document.hidden) {
      ctl = new AbortController();
      try {
        const since = (await metaGet('last_seq')) ?? 0;
        const res = await fetch(
          `${DB}/notes/_changes?since=${enc(since)}&include_docs=true&feed=longpoll&timeout=55000&limit=500`,
          { credentials: 'include', signal: ctl.signal, redirect: 'manual', cache: 'no-store' });
        if (res.status === 401) { showLogin(); return; }
        // Cloudflare Access session expired: it redirects to its login page.
        if (res.type === 'opaqueredirect') { setSync('Sesi habis. <a href="">Muat ulang</a>'); return; }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const { results, last_seq } = await res.json();
        await applyChanges(results, last_seq);
        delay = 2000;
        setSync(`Tersinkron ${TIME.format(new Date())}`);
      } catch (e) {
        if (e.name === 'AbortError') return;
        setSync('Offline');
        await sleep(delay);
        delay = Math.min(delay * 2, 60000);
      }
    }
  } finally {
    syncing = false; ctl = null;
  }
}

// No requests while the app is in the background.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { ctl?.abort(); wake?.(); } else syncLoop();
});
addEventListener('online', () => wake?.());

// ---------- login ----------
function showLogin() { $('#login').hidden = false; setSync('Belum masuk'); }
$('#login-form').addEventListener('submit', async e => {
  e.preventDefault();
  const f = new FormData(e.target), err = $('#login-error');
  err.hidden = true;
  const res = await fetch(`${DB}/_session`, {
    method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: f.get('name'), password: f.get('password') }),
  }).catch(() => null);
  if (res?.ok) { $('#login').hidden = true; e.target.reset(); syncLoop(); return; }
  err.textContent = res ? 'Nama pengguna atau kata sandi salah.' : 'Tidak bisa terhubung ke server.';
  err.hidden = false;
});

// ---------- menu + theme ----------
const mq = matchMedia('(prefers-color-scheme: dark)');
function applyTheme() {
  const t = localStorage.getItem('theme') || 'system';
  const dark = t === 'dark' || (t === 'system' && mq.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelector('meta[name=theme-color]').content = dark ? '#1C1C1E' : '#F2F2F7';
  for (const b of document.querySelectorAll('#theme-choice button')) b.setAttribute('aria-pressed', b.value === t);
}
mq.addEventListener('change', applyTheme);
$('#theme-choice').addEventListener('click', e => {
  const v = e.target.closest('button')?.value;
  if (!v) return;
  v === 'system' ? localStorage.removeItem('theme') : localStorage.setItem('theme', v);
  applyTheme();
});
$('#menu-btn').addEventListener('click', () => $('#menu').showModal());
$('#logout').addEventListener('click', async () => {
  ctl?.abort();
  await fetch(`${DB}/_session`, { method: 'DELETE', credentials: 'include' }).catch(() => {});
  await idbClear();
  notes.clear();
  renderAll();
  $('#menu').close();
  location.hash = '#/';
  showLogin();
});

// ---------- search ----------
let debounce;
$('#search').addEventListener('input', e => {
  clearTimeout(debounce);
  debounce = setTimeout(() => { query = e.target.value; $('#note-list').scrollTop = 0; renderList(); }, 150);
});

// ---------- start ----------
applyTheme();
for (const d of await idbAll()) notes.set(d._id, prep(d));
route = parseRoute();
document.body.dataset.view = route.view;
renderAll();
addEventListener('hashchange', onRoute);
syncLoop();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
