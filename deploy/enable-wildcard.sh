#!/usr/bin/env bash
# Run ON the server as root once a wildcard DNS record (*.teampoolhub.com -> this server) exists in Route53.
# Requires AWS credentials allowed to change Route53 TXT records for the zone, e.g.:
#   sudo AWS_ACCESS_KEY_ID=... AWS_SECRET_ACCESS_KEY=... bash /opt/teampoolhub/app/deploy/enable-wildcard.sh
# IAM policy needed: route53:ListHostedZones, route53:GetChange, route53:ChangeResourceRecordSets (on the zone).
set -euo pipefail
DOMAIN="${DOMAIN:-teampoolhub.com}"
ENVF=/etc/teampoolhub/teampoolhub.env

[[ $(id -u) -eq 0 ]] || { echo "run as root"; exit 1; }
[[ -n "${AWS_ACCESS_KEY_ID:-}" || -f /root/.aws/credentials ]] || { echo "AWS credentials required (env or /root/.aws/credentials)"; exit 1; }

if ! snap list certbot-dns-route53 >/dev/null 2>&1; then
  snap set certbot trust-plugin-with-root=ok
  snap install certbot-dns-route53
  snap connect certbot:plugin certbot-dns-route53 || true
fi

# Persist credentials for automatic renewals (root-only).
if [[ -n "${AWS_ACCESS_KEY_ID:-}" ]]; then
  install -d -m 0700 /root/.aws
  umask 077
  printf '[default]\naws_access_key_id = %s\naws_secret_access_key = %s\n' "$AWS_ACCESS_KEY_ID" "$AWS_SECRET_ACCESS_KEY" > /root/.aws/credentials
fi

certbot certonly --dns-route53 -d "$DOMAIN" -d "*.$DOMAIN" --cert-name "$DOMAIN" \
  --non-interactive --agree-tos --deploy-hook "systemctl reload apache2"

sed -i 's/^WILDCARD_SUBDOMAINS=.*/WILDCARD_SUBDOMAINS=true/' "$ENVF"

# Re-render the vhost so *.DOMAIN is served on 443 with the new cert.
mkdir -p /tmp/teampoolhub-release && rsync -a /opt/teampoolhub/app/ /tmp/teampoolhub-release/ --exclude node_modules
bash /tmp/teampoolhub-release/deploy/remote-install.sh --setup
echo "Wildcard enabled: https://<team>.$DOMAIN"
