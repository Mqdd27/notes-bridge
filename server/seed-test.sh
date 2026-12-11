#!/usr/bin/env bash
# Add (or remove) a few sample notes for testing the web app.
# Usage: ./seed-test.sh            add samples
#        ./seed-test.sh --delete   remove them
set -euo pipefail
cd "$(dirname "$0")"
set -a; . ./.env; set +a
BASE="http://127.0.0.1:${HTTP_PORT:-8085}/db/notes"
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
printf 'user = "%s:%s"\n' "$COUCHDB_USER" "$COUCHDB_PASSWORD" > "$TMP/auth"
post() { curl -sS -K "$TMP/auth" -H 'Content-Type: application/json' --data-binary @- "$BASE/$1"; echo; }

IDS='"note:seed-1","note:seed-2","note:seed-3","note:seed-4","note:seed-5","note:seed-6"'

if [[ "${1:-}" == "--delete" ]]; then
  revs=$(printf '{"keys":[%s]}' "$IDS" | post _all_docs |
    grep -o '"id":"note:seed-[0-9]*","key":"[^"]*","value":{"rev":"[^"]*"' |
    sed 's/"id":"\([^"]*\)".*"rev":"\([^"]*\)"/{"_id":"\1","_rev":"\2","_deleted":true}/' | paste -sd, -)
  [[ -n "$revs" ]] || { echo "no sample notes found"; exit 0; }
  printf '{"docs":[%s]}' "$revs" | post _bulk_docs
  exit 0
fi

ago() { date -u -d "$1" +%Y-%m-%dT%H:%M:%S.000Z; }
doc() { # id title folder modified html text
  printf '{"_id":"note:%s","type":"note","title":"%s","folder":"%s","account":"iCloud","html":"%s","text":"%s","created":"%s","modified":"%s"}' \
    "$1" "$2" "$3" "$5" "$6" "$4" "$4"
}

docs=(
  "$(doc seed-1 'Belanja mingguan' 'Personal' "$(ago '-10 minutes')" \
    '<div><b><span style=\"font-size: 24px\">Belanja mingguan</span></b></div><ul class=\"checklist\"><li class=\"checked\">Beras 5 kg</li><li class=\"checked\">Telur</li><li>Kopi</li><li>Sabun cuci</li></ul>' \
    'Belanja mingguan\nBeras 5 kg\nTelur\nKopi\nSabun cuci')"
  "$(doc seed-2 'Anggaran Desember' 'Kerja' "$(ago '-1 day')" \
    '<div><h1>Anggaran Desember</h1></div><div>Ringkasan per pos:</div><object><table style=\"border-collapse: collapse; direction: ltr\"><tbody><tr><td style=\"border-style: solid; border-width: 1px; border-color: #ccc; padding: 3px 5px; min-width: 60px\"><b>Pos</b></td><td style=\"border-style: solid; border-width: 1px; border-color: #ccc; padding: 3px 5px; min-width: 60px\"><b>Jumlah</b></td></tr><tr><td>Server</td><td>Rp 150.000</td></tr><tr><td>Domain</td><td>Rp 15.000</td></tr></tbody></table></object>' \
    'Anggaran Desember\nRingkasan per pos:\nPos Jumlah\nServer Rp 150.000\nDomain Rp 15.000')"
  "$(doc seed-3 'Perintah berguna' 'Kerja/Server' "$(ago '-4 days')" \
    '<div><b>Perintah berguna</b></div><div><tt>docker compose logs -f caddy</tt></div><ul class=\"Apple-dash-list\"><li>Cek RAM: <tt>free -h</tt></li><li>Docs: <a href=\"https://docs.couchdb.org\">CouchDB</a></li></ul>' \
    'Perintah berguna\ndocker compose logs -f caddy\nCek RAM: free -h\nDocs: CouchDB')"
  "$(doc seed-4 'Ide liburan' 'Personal' "$(ago '-20 days')" \
    '<div><b>Ide liburan</b></div><h2>Pantai</h2><ol><li>Lombok</li><li>Belitung</li></ol><h3>Gunung</h3><div>Bromo saat <i>sunrise</i>.</div>' \
    'Ide liburan\nPantai\nLombok\nBelitung\nGunung\nBromo saat sunrise.')"
  "$(doc seed-5 'Catatan rapat Q3' 'Kerja' "$(ago '-75 days')" \
    '<div><b>Catatan rapat Q3</b></div><div>Target: 500 pengguna aktif.</div><script>alert(1)</script><div onclick=\"alert(2)\">Teks ini aman.</div>' \
    'Catatan rapat Q3\nTarget: 500 pengguna aktif.\nTeks ini aman.')"
  "$(doc seed-6 'Resep kopi' 'Personal' "$(ago '-400 days')" \
    '<div><b>Resep kopi</b></div><div>15 g kopi, 250 ml air, 92°C.</div>' \
    'Resep kopi\n15 g kopi, 250 ml air, 92°C.')"
)

printf '{"docs":[%s]}' "$(IFS=,; echo "${docs[*]}")" | post _bulk_docs
