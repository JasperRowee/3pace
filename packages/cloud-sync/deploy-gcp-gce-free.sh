#!/usr/bin/env bash
set -euo pipefail

# One-command deploy for 3pace Cloud Sync on GCP Always-Free Compute Engine (e2-micro)
# Eligible US regions for GCP Always-Free e2-micro: us-west1, us-central1, us-east1 (30 GB standard PD free).
# Persistent disk keeps all encrypted envelopes & blobs across VM restarts at $0/month.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ID="${PROJECT_ID:-$(gcloud config get-value project 2>/dev/null || true)}"
ZONE="${ZONE:-us-west1-b}"
INSTANCE_NAME="${INSTANCE_NAME:-3pace-cloud-sync-vm}"
PORT="${PORT:-8080}"
DISK_SIZE_GB="${DISK_SIZE_GB:-30}"

if ! command -v gcloud >/dev/null 2>&1; then
  echo "Error: gcloud CLI is not installed. Install Google Cloud SDK first." >&2
  exit 1
fi

if [[ -z "$PROJECT_ID" ]]; then
  echo "Error: GCP PROJECT_ID not set. Export PROJECT_ID=<your-gcp-project> or run 'gcloud config set project <id>'." >&2
  exit 1
fi

GENERATED_SECRET=0
if [[ -z "${CLOUD_ADMIN_SECRET:-}" ]]; then
  CLOUD_ADMIN_SECRET="tpadmin_$(openssl rand -hex 24)"
  GENERATED_SECRET=1
fi

echo "==> Provisioning GCP Free-Tier e2-micro VM (${INSTANCE_NAME}, project=${PROJECT_ID}, zone=${ZONE})..."
echo "    Disk: ${DISK_SIZE_GB}GB pd-standard (persistent) | Port: ${PORT}"

if ! gcloud compute instances describe "${INSTANCE_NAME}" --project "${PROJECT_ID}" --zone "${ZONE}" >/dev/null 2>&1; then
  gcloud compute instances create "${INSTANCE_NAME}" \
    --project "${PROJECT_ID}" \
    --zone "${ZONE}" \
    --machine-type=e2-micro \
    --image-family=ubuntu-2404-lts-amd64 \
    --image-project=ubuntu-os-cloud \
    --boot-disk-size="${DISK_SIZE_GB}GB" \
    --boot-disk-type=pd-standard \
    --tags=3pace-cloud-sync
else
  echo "    VM ${INSTANCE_NAME} already exists; reusing existing persistent disk."
fi

# Ensure firewall allows TCP on $PORT
if ! gcloud compute firewall-rules describe "allow-3pace-cloud-sync-${PORT}" --project "${PROJECT_ID}" >/dev/null 2>&1; then
  gcloud compute firewall-rules create "allow-3pace-cloud-sync-${PORT}" \
    --project "${PROJECT_ID}" \
    --allow="tcp:${PORT}" \
    --target-tags=3pace-cloud-sync \
    --description="Allow 3pace Cloud Sync HTTP traffic"
fi

echo "==> Uploading @3pace/cloud-sync source to VM..."
gcloud compute ssh "${INSTANCE_NAME}" --project "${PROJECT_ID}" --zone "${ZONE}" --command="mkdir -p ~/3pace-cloud-sync/data"
gcloud compute scp --recurse --project "${PROJECT_ID}" --zone "${ZONE}" \
  "${SCRIPT_DIR}/Dockerfile" \
  "${SCRIPT_DIR}/docker-compose.yml" \
  "${SCRIPT_DIR}/package.json" \
  "${SCRIPT_DIR}/src" \
  "${INSTANCE_NAME}:~/3pace-cloud-sync/"

echo "==> Installing Docker (if needed) and starting Docker Compose..."
gcloud compute ssh "${INSTANCE_NAME}" --project "${PROJECT_ID}" --zone "${ZONE}" --command="bash -s" <<EOF
set -euo pipefail
if ! command -v docker >/dev/null 2>&1; then
  curl -fsSL https://get.docker.com | sudo sh
  sudo usermod -aG docker "\$USER" || true
fi
cd ~/3pace-cloud-sync
cat > .env <<ENVFILE
CLOUD_ADMIN_SECRET=${CLOUD_ADMIN_SECRET}
PORT=${PORT}
MAX_BLOB_BYTES=${MAX_BLOB_BYTES:-20971520}
MAX_TOTAL_STORAGE_BYTES=${MAX_TOTAL_STORAGE_BYTES:-2147483648}
RATE_LIMIT_PER_MINUTE=${RATE_LIMIT_PER_MINUTE:-120}
BLOB_TTL_DAYS=${BLOB_TTL_DAYS:-30}
ENVFILE
sudo docker compose up -d --build
EOF

EXTERNAL_IP="$(gcloud compute instances describe "${INSTANCE_NAME}" --project "${PROJECT_ID}" --zone "${ZONE}" --format='get(networkInterfaces[0].accessConfigs[0].natIP)')"

echo ""
echo "✅ GCP Free-Tier VM deployed successfully!"
echo "   Cloud Sync URL : http://${EXTERNAL_IP}:${PORT}"
if [[ "$GENERATED_SECRET" -eq 1 ]]; then
  echo "   Admin Secret   : ${CLOUD_ADMIN_SECRET}"
  echo "   (Save this secret into 3pace Settings -> Cloud Sync; it is only printed once!)"
fi
echo ""
echo "Tip: Put Caddy or Cloudflare Tunnel in front of http://${EXTERNAL_IP}:${PORT} for automatic HTTPS."
