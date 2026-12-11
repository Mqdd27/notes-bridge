# Server

CouchDB behind Caddy, published through a Cloudflare Tunnel and protected by Cloudflare Access. Built for a small home server: CouchDB is capped at 512 MB and Caddy at 64 MB.

```
Cloudflare Access ─► Cloudflare Tunnel ─► 127.0.0.1:8085 Caddy ─┬─ /      static web app (../web)
                                                               └─ /db/* CouchDB (prefix stripped)
```

| File | Purpose |
| --- | --- |
| `docker-compose.yml` | `couchdb` (no published port) and `caddy` (bound to `127.0.0.1` only). |
| `Caddyfile` | Serves `../web`, proxies `/db/*` to CouchDB, blocks Fauxton, compresses with zstd/gzip. |
| `couchdb/local.ini` | Single node, `q=1 n=1`, 7-day cookie sessions. |
| `setup-db.sh` | Creates the databases, users, permissions and write validation. Idempotent. |
| `.env.example` | Template for `.env` (git-ignored). |

## Requirements

- Docker with the Compose plugin
- `curl`
- `cloudflared` with a tunnel, if you want access from outside your network

## Setup

```bash
git clone https://github.com/<you>/notes-bridge.git
cd notes-bridge/server
cp .env.example .env
for v in COUCHDB_PASSWORD WRITER_PASSWORD WEB_PASSWORD; do
  sed -i "s/^$v=.*/$v=$(openssl rand -hex 24)/" .env
done
chmod 600 .env
docker compose up -d
./setup-db.sh
```

`setup-db.sh` creates the following:

| What | Details |
| --- | --- |
| Databases | `_users`, `_replicator` and `notes` (`q=1`, `n=1`). |
| `notes_writer` (role `writer`) | Used by the Mac exporter. |
| `notes_web` (role `web`) | Used by the web app. |
| `notes/_security` | Only the `writer` and `web` roles can access the database. No anonymous access. |
| `_design/auth` | A `validate_doc_update`: `writer` and admins may write anything. `web` may only **create** two kinds of request document, and can never change or delete any document, its own included: `inbox:*` (a new note: `type`, `title`, `text` of at most 20,000 characters, `created`) and `delete:note:<id>` (delete that note: `type`, `created`). |

Upgrading from a version with `notes_reader`: add `WEB_PASSWORD` to `.env` and run `./setup-db.sh`. Once the web app is logged in as `notes_web`, remove `READER_PASSWORD` from `.env` and run it again; that deletes `notes_reader`.

Check that it works:

```bash
curl -s localhost:8085/db/                                            # CouchDB welcome JSON
curl -s -u notes_web:<pw> localhost:8085/db/notes                     # 200
curl -s -u notes_web:<pw> -X POST -H 'Content-Type: application/json' \
  -d '{"x":1}' localhost:8085/db/notes                                # 403 forbidden
docker stats --no-stream                                              # idle memory
```

## Cloudflare Tunnel

Add an ingress rule **above** the catch-all rule in your `cloudflared` config (usually `/etc/cloudflared/config.yml`):

```yaml
ingress:
  - hostname: notes.example.com
    service: http://127.0.0.1:8085
  # ... existing rules ...
  - service: http_status:404
```

Then:

```bash
cloudflared tunnel route dns <tunnel-name> notes.example.com
sudo systemctl restart cloudflared
```

If the tunnel is managed from the Zero Trust dashboard (installed with a token), add the public hostname there instead: **Networks → Tunnels → your tunnel → Public Hostname → Add**.

## Cloudflare Access

In **Zero Trust → Access → Applications → Add an application → Self-hosted**:

1. Application domain: `notes.example.com`.
2. Add a policy for people. Set Action to **Allow**, and Include to **Emails** with your address.
3. Create a service token under **Access → Service Auth → Service Tokens**, e.g. `notes-bridge-mac`. **Copy the Client ID and Client Secret now: the secret is shown only once.**
4. Add a second policy to the application for the exporter. Set Action to **Service Auth**, and Include to **Service Token** `notes-bridge-mac`.

The exporter sends the token as `CF-Access-Client-Id` / `CF-Access-Client-Secret` headers.

## Operations

```bash
docker compose ps                     # status
docker compose logs -f caddy          # access log
docker compose logs -f couchdb
docker compose restart
docker compose pull && docker compose up -d   # update images
```

**Change a user's password:** edit it in `.env`, then run `./setup-db.sh` again. For the admin password, also run `docker compose up -d` so the container picks it up.

**Fauxton** is blocked over the internet. To use it, open an SSH tunnel to the CouchDB container, e.g. `docker compose exec couchdb curl -s localhost:5984/_up`, or temporarily publish port 5984 on `127.0.0.1`.
