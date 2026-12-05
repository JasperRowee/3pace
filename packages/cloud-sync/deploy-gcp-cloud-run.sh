#!/usr/bin/env bash
set -euo pipefail

# One-command deploy for 3pace Cloud Sync to Google Cloud Run
# Scale-to-zero (--min-instances=0) + strict cap (--max-instances=2, 256Mi) => $0 idle cost!

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SERVICE_NAME="${SERVICE_NAME:-3pace-cloud-sync}"
REGION="${REGION:-asia-east1}"
PROJECT_ID="${PROJECT_ID:-$(gcloud config get-value project 2>/dev/null || true)}"

MAX_BLOB_BYTES="${MAX_BLOB_BYTES:-20971520}"                 # 20 MB per blob
MAX_TOTAL_STORAGE_BYTES="${MAX_TOTAL_STORAGE_BYTES:-2147483648}" # 2 GB total cap
RATE_LIMIT_PER_MINUTE="${RATE_LIMIT_PER_MINUTE:-120}"        # 120 req/min per token or IP
BLOB_TTL_DAYS="${BLOB_TTL_DAYS:-30}"                         # Auto-expire after 30 days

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

echo "==> Deploying ${SERVICE_NAME} to Google Cloud Run (project=${PROJECT_ID}, region=${REGION})..."
echo "    Cost guardrails: --min-instances=0 --max-instances=2 --memory=256Mi --cpu=1"
echo "    Storage guardrails: MAX_BLOB_BYTES=${MAX_BLOB_BYTES}, MAX_TOTAL_STORAGE_BYTES=${MAX_TOTAL_STORAGE_BYTES}, RATE_LIMIT_PER_MINUTE=${RATE_LIMIT_PER_MINUTE}, BLOB_TTL_DAYS=${BLOB_TTL_DAYS}"

gcloud run deploy "${SERVICE_NAME}" \
  --project "${PROJECT_ID}" \
  --region "${REGION}" \
  --source "${SCRIPT_DIR}" \
  --allow-unauthenticated \
  --min-instances=0 \
  --max-instances=2 \
  --memory=256Mi \
  --cpu=1 \
  --timeout=60 \
  --set-env-vars="DATA_DIR=/tmp/3pace-cloud-sync-data,CLOUD_ADMIN_SECRET=${CLOUD_ADMIN_SECRET},MAX_BLOB_BYTES=${MAX_BLOB_BYTES},MAX_TOTAL_STORAGE_BYTES=${MAX_TOTAL_STORAGE_BYTES},RATE_LIMIT_PER_MINUTE=${RATE_LIMIT_PER_MINUTE},BLOB_TTL_DAYS=${BLOB_TTL_DAYS}"

SERVICE_URL="$(gcloud run services describe "${SERVICE_NAME}" --project "${PROJECT_ID}" --region "${REGION}" --format='value(status.url)')"

echo ""
echo "✅ Deployed successfully!"
echo "   Cloud Sync URL : ${SERVICE_URL}"
if [[ "$GENERATED_SECRET" -eq 1 ]]; then
  echo "   Admin Secret   : ${CLOUD_ADMIN_SECRET}"
  echo "   (Save this secret into 3pace Settings -> Cloud Sync; it is only printed once!)"
fi
echo ""
echo "Tip: To persist data across cold starts on Cloud Run, mount a Cloud Storage FUSE volume at /data and set DATA_DIR=/data."
