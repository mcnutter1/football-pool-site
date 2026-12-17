#!/usr/bin/env bash
# Deploy / update TeamPoolHub on the shared Ubuntu server.
#   scripts/deploy.sh            # update (tests -> rsync -> npm ci if needed -> migrate -> restart -> health check)
#   scripts/deploy.sh --setup    # first-time provisioning (Node, user, Apache vhost, Let's Encrypt, systemd)
#   SEED=1 scripts/deploy.sh     # also run the idempotent seed (Redbirds + demo)
#   SANDBOX=1 scripts/deploy.sh  # also provision the isolated sandbox at sandbox.<domain> (updated automatically afterwards)
#   scripts/deploy.sh --sandbox-only   # ship this code to the sandbox only; prod keeps running its current release
# Env: DEPLOY_HOST (ubuntu@teampoolhub.com), DEPLOY_KEY (~/Downloads/new-shared-server.pem), SKIP_TESTS=1
set -euo pipefail

HOST="${DEPLOY_HOST:-ubuntu@teampoolhub.com}"
KEY="${DEPLOY_KEY:-$HOME/Downloads/new-shared-server.pem}"
SSH=(ssh -i "$KEY" -o StrictHostKeyChecking=accept-new)
cd "$(dirname "$0")/.."

if [[ "${SKIP_TESTS:-0}" != 1 ]]; then
  echo "[deploy] running tests"
  npm test --silent
fi

echo "[deploy] uploading release to $HOST"
rsync -az --delete -e "${SSH[*]}" \
  --exclude node_modules --exclude data --exclude data-sandbox --exclude feedback --exclude .git --exclude .env --exclude '.env.*' --exclude '*.db' --exclude '*.db-*' --exclude .DS_Store \
  ./ "$HOST:/tmp/teampoolhub-release/"

"${SSH[@]}" "$HOST" "sudo SEED=${SEED:-0} SANDBOX=${SANDBOX:-0} bash /tmp/teampoolhub-release/deploy/remote-install.sh ${1:-}"
echo "[deploy] done"
