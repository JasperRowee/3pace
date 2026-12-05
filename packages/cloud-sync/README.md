# @3pace/cloud-sync

Standalone, optional, **zero-dependency** self-hosted cloud sync relay for **3pace v0.3.0**.

- **Pure Node.js (20/22)** — uses only `node:http`, `node:crypto`, `node:fs`, `node:path`, `node:url`. Zero external runtime npm packages.
- **End-to-End Encrypted (E2EE) Blind Relay** — stores only opaque AES-256-GCM envelopes and content-addressed encrypted blobs. The relay never holds your encryption keys.
- **Scoped Token Isolation & Instant Revocation** — share a single `friend`, `group`, or `project` namespace with a scoped `tpsync_...` token and revoke it immediately (`HTTP 401 token_revoked`).
- **Hard Cost-Protection Guardrails** — strict size, storage quota, rate-limit, and TTL caps prevent runaway bills on VPS or serverless deployments.

---

## Quick Start

### 1. Local / Node.js

```bash
CLOUD_ADMIN_SECRET="replace-with-strong-secret" \
DATA_DIR="./data" \
PORT=8080 \
node src/server.mjs
```

### 2. Docker Compose (VPS / Homelab)

```bash
export CLOUD_ADMIN_SECRET="$(openssl rand -hex 24)"
docker compose up -d --build
curl http://127.0.0.1:8080/health
```

### 3. Google Cloud Run ($0 Idle Cost + Optional GCS Persistent Volume)

```bash
# Ephemeral /tmp storage (zero setup, resets on cold start)
PROJECT_ID=my-gcp-project REGION=asia-east1 ./deploy-gcp-cloud-run.sh

# Recommended: Persistent Cloud Storage FUSE volume (survives cold restarts)
PROJECT_ID=my-gcp-project REGION=asia-east1 GCS_BUCKET=my-3pace-sync-bucket ./deploy-gcp-cloud-run.sh
```

Deploys with `--min-instances=0 --max-instances=2 --memory=256Mi --cpu=1`, keeping idle cost at **$0/month** within Cloud Run's free tier. Passing `GCS_BUCKET` automatically attaches a Cloud Storage FUSE volume at `/data` (`DATA_DIR=/data`) so envelopes and encrypted blobs persist across cold starts.

### 4. Google Compute Engine Always-Free `e2-micro` VM (Persistent Disk + Docker Compose)

```bash
PROJECT_ID=my-gcp-project ZONE=us-west1-b ./deploy-gcp-gce-free.sh
```

Provisions a GCP Always-Free `e2-micro` VM (`us-west1`, `us-central1`, or `us-east1`) with a 30 GB persistent standard disk, uploads `@3pace/cloud-sync`, and launches it via Docker Compose. Ideal when you want always-on local disk persistence at **$0/month** (pair with Caddy or Cloudflare Tunnel for HTTPS).

---

## Hard Cost-Protection Guardrails

| Environment Variable | Default | Behavior When Exceeded |
| --- | --- | --- |
| `MAX_BLOB_BYTES` | `20971520` (20 MB) | Rejects upload with `HTTP 413` (`blob_too_large`) |
| `MAX_TOTAL_STORAGE_BYTES` | `2147483648` (2 GB) | Rejects write with `HTTP 507` (`storage_quota_exceeded`) |
| `RATE_LIMIT_PER_MINUTE` | `120` | Rejects request with `HTTP 429` (`rate_limit_exceeded`) |
| `BLOB_TTL_DAYS` | `30` | Periodic + on-demand sweep deletes blobs & envelopes older than TTL |

---

## HTTP API Reference

- `GET /health` — Public health check (`{ ok, service, version, uptimeSec }`)
- **Admin** (`Authorization: Bearer <CLOUD_ADMIN_SECRET>`):
  - `GET /v1/stats` — Storage usage, guardrail caps, active tokens, envelope & blob counts
  - `POST /v1/tokens/issue` — `{ scope: "owner"|"friend"|"group"|"project", scopeId, label? }` → `{ ok, tokenId, token, scope, scopeId }`
  - `POST /v1/tokens/revoke` — `{ tokenId?, token? }` → `{ ok, revoked: true, tokenId }`
  - `POST /v1/admin/sweep` — Run immediate TTL cleanup
- **Sync** (`Authorization: Bearer <adminSecret | scopedToken>`):
  - `POST /v1/envelopes` — `{ namespace, senderId, kind, ciphertext, iv, tag, encrypted }` → `{ ok, seq, id }`
  - `GET /v1/envelopes?namespace=<ns>&sinceSeq=0&limit=200` → `{ ok, namespace, envelopes, latestSeq }`
  - `PUT /v1/blobs/:sha256` (`X-Namespace: <ns>` or `?namespace=<ns>`) — Raw bytes or JSON `{ dataBase64 }`
  - `GET /v1/blobs/:sha256?namespace=<ns>` — Streams raw blob bytes
