#!/usr/bin/env bash
# Idempotent CouchDB setup for notes-bridge. Safe to run again at any time.
# Usage (on the server, after `docker compose up -d`): ./setup-db.sh
set -euo pipefail
cd "$(dirname "$0")"
set -a; . ./.env; set +a

BASE="http://127.0.0.1:${HTTP_PORT:-8085}/db"

for v in COUCHDB_USER COUCHDB_PASSWORD WRITER_PASSWORD WEB_PASSWORD; do
  [[ -n "${!v:-}" ]] || { echo "missing $v in .env" >&2; exit 1; }
  [[ "${!v}" =~ ^[A-Za-z0-9._~-]+$ ]] || { echo "$v: use only letters, digits and . _ ~ -" >&2; exit 1; }
done

TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
# Admin credentials go through a curl config file, not argv.
printf 'user = "%s:%s"\n' "$COUCHDB_USER" "$COUCHDB_PASSWORD" > "$TMP/auth"

# req METHOD PATH [BODY] -> prints HTTP status; response body in $TMP/out
req() {
  local args=(-sS -K "$TMP/auth" -o "$TMP/out" -w '%{http_code}' -X "$1" -H 'Content-Type: application/json' "$BASE$2")
  if [[ -n "${3:-}" ]]; then printf '%s' "$3" > "$TMP/body"; args+=(--data-binary "@$TMP/body"); fi
  curl "${args[@]}" 2>/dev/null || true
}

# call METHOD PATH BODY "OK CODES"
call() {
  local code; code=$(req "$1" "$2" "$3")
  [[ " $4 " == *" $code "* ]] || { echo "$1 $2 -> HTTP $code: $(cat "$TMP/out" 2>/dev/null)" >&2; exit 1; }
  echo "$1 $2 -> $code"
}

# Current _rev of a document, or empty.
rev() {
  [[ $(req GET "$1") == 200 ]] && sed -n 's/.*"_rev":"\([^"]*\)".*/\1/p' "$TMP/out" || true
}

revfield() { [[ -n "$1" ]] && printf '"_rev":"%s",' "$1" || true; }

echo "waiting for CouchDB at $BASE ..."
for _ in $(seq 30); do [[ $(req GET /_up) == 200 ]] && break; sleep 2; done
call GET /_up "" "200"

# System databases + the notes database (412 = already exists).
call PUT /_users "" "201 412"
call PUT /_replicator "" "201 412"
call PUT "/notes?q=1&n=1" "" "201 412"

# Users (re-running resets their passwords to the ones in .env).
user() {
  local id="org.couchdb.user:$1"
  call PUT "/_users/$id" "{$(revfield "$(rev "/_users/$id")")\"_id\":\"$id\",\"name\":\"$1\",\"password\":\"$2\",\"roles\":[\"$3\"],\"type\":\"user\"}" "201 202"
}
user notes_writer "$WRITER_PASSWORD" writer
user notes_web "$WEB_PASSWORD" web

# Legacy read-only user from before notes_web: kept only while READER_PASSWORD is set.
if [[ -n "${READER_PASSWORD:-}" ]]; then
  user notes_reader "$READER_PASSWORD" reader
else
  r=$(rev /_users/org.couchdb.user:notes_reader)
  if [[ -n "$r" ]]; then call DELETE "/_users/org.couchdb.user:notes_reader?rev=$r" "" "200"; fi
fi

# Only members can read; nobody anonymous.
call PUT /notes/_security '{"admins":{"names":[],"roles":[]},"members":{"names":[],"roles":["writer","web","reader"]}}' "200"

# "writer" and admins may write anything. "web" may only create two kinds of request
# documents, never change or delete anything: inbox:* (a new note) and delete:note:*
# (delete that note). The Mac carries them out. Everyone else is read-only.
VDU=$(tr -s ' \n' ' ' <<'JS'
function (doc, old, ctx) {
  var r = ctx.roles;
  if (r.indexOf('_admin') !== -1 || r.indexOf('writer') !== -1) return;
  if (r.indexOf('web') === -1) throw({forbidden: 'read-only user'});
  if (old || doc._deleted) throw({forbidden: 'web may only create documents'});
  var allowed;
  if (doc._id.indexOf('inbox:') === 0 && doc.type === 'inbox') {
    allowed = ['type', 'title', 'text', 'created'];
    if (typeof doc.title !== 'string' || doc.title.length > 1000) throw({forbidden: 'title must be a string of at most 1000 characters'});
    if (typeof doc.text !== 'string' || doc.text.length > 20000) throw({forbidden: 'text must be a string of at most 20000 characters'});
  } else if (doc._id.indexOf('delete:note:') === 0 && doc.type === 'delete') {
    allowed = ['type', 'created'];
  } else {
    throw({forbidden: 'web may only create inbox:* or delete:note:* documents'});
  }
  for (var k in doc) if (['_id', '_rev', '_revisions'].concat(allowed).indexOf(k) === -1) throw({forbidden: 'unexpected field ' + k});
  if (typeof doc.created !== 'string' || isNaN(Date.parse(doc.created))) throw({forbidden: 'created must be an ISO 8601 date'});
}
JS
)
call PUT /notes/_design/auth "{$(revfield "$(rev /notes/_design/auth)")\"validate_doc_update\":\"$VDU\"}" "201 202"

echo "done"
