#!/usr/bin/env bash
# Issues a Let's Encrypt cert + Apache vhost for every requested team subdomain (HTTP-01 via webroot).
# The app drops a file named <slug> in cert-requests/; this runs as root via teampoolhub-certs.path.
# If a wildcard cert for the apex exists, per-host certs are skipped (the wildcard already covers them).
#   --retry   re-queue failed requests older than an hour (run by teampoolhub-certs-retry.timer)
# The sandbox reuses this script with DOMAIN/DATA/PROXY_INC/CONF_PREFIX/LOCK/CERT_DAILY_CAP set by its units.
set -uo pipefail

DOMAIN="${DOMAIN:-teampoolhub.com}"
DATA="${DATA:-/var/lib/teampoolhub}"
PROXY_INC="${PROXY_INC:-/etc/apache2/teampoolhub-proxy.inc}"
CONF_PREFIX="${CONF_PREFIX:-tph-}"
REQ=$DATA/cert-requests
READY=$DATA/cert-ready
FAILED=$DATA/cert-failed
WEBROOT=/var/www/letsencrypt
APEX_CERT=/etc/letsencrypt/live/$DOMAIN/fullchain.pem
DAILY_CAP="${CERT_DAILY_CAP:-25}"   # stays well under Let's Encrypt's 50 certs/week/domain
LEDGER=$DATA/cert-issued.log
LOCK="${LOCK:-/run/teampoolhub-cert-sync.lock}"

exec 9>"$LOCK"
flock -n 9 || exit 0
mkdir -p "$REQ" "$READY" "$FAILED"

log() { echo "[cert-sync] $*"; }
mark_ready() { touch "$READY/$1"; chown teampoolhub:teampoolhub "$READY/$1"; rm -f "$REQ/$1" "$FAILED/$1"; }

if [[ "${1:-}" == "--retry" ]]; then
  find "$FAILED" -type f -mmin +60 -exec mv -t "$REQ" {} + 2>/dev/null
fi

wildcard=0
[[ -f $APEX_CERT ]] && openssl x509 -in "$APEX_CERT" -noout -text | grep -q "DNS:\*\.$DOMAIN" && wildcard=1

changed=0
for f in "$REQ"/*; do
  [[ -e $f ]] || continue
  slug=$(basename "$f")
  if [[ ! $slug =~ ^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$ ]]; then rm -f "$f"; continue; fi
  host="$slug.$DOMAIN"
  conf=/etc/apache2/sites-available/$CONF_PREFIX$slug.conf

  if [[ $wildcard == 1 ]]; then mark_ready "$slug"; continue; fi

  if [[ ! -f /etc/letsencrypt/live/$host/fullchain.pem ]]; then
    today=$(date -u +%F)
    issued=$(grep -c "^$today " "$LEDGER" 2>/dev/null || true)
    if (( ${issued:-0} >= DAILY_CAP )); then log "daily cap reached; deferring $slug"; mv "$f" "$FAILED/$slug"; continue; fi
    # Confirm DNS for the host points here before spending a validation attempt.
    if ! getent hosts "$host" >/dev/null; then log "$host does not resolve yet"; mv "$f" "$FAILED/$slug"; continue; fi
    log "requesting certificate for $host"
    ok=0
    # Let's Encrypt occasionally returns transient orderNotReady/No such authorization errors; retry with backoff.
    for attempt in 1 2 3; do
      if certbot certonly --webroot -w "$WEBROOT" -d "$host" --cert-name "$host" \
           --non-interactive --agree-tos --keep-until-expiring --deploy-hook "systemctl reload apache2" >/dev/null 2>&1; then
        ok=1; break
      fi
      sleep $((attempt * 10))
    done
    if [[ $ok == 1 ]]; then
      echo "$today $host" >> "$LEDGER"
    else
      log "certbot failed for $host (see /var/log/letsencrypt/letsencrypt.log)"
      mv "$f" "$FAILED/$slug"
      continue
    fi
  fi

  if [[ ! -f $conf ]]; then
    cat > "$conf" <<EOF
# Managed by TeamPoolHub cert-sync — one vhost per team subdomain.
<IfModule mod_ssl.c>
<VirtualHost *:443>
    ServerName $host
    SSLCertificateFile /etc/letsencrypt/live/$host/fullchain.pem
    SSLCertificateKeyFile /etc/letsencrypt/live/$host/privkey.pem
    Include /etc/letsencrypt/options-ssl-apache.conf
    Include $PROXY_INC
</VirtualHost>
</IfModule>
EOF
    a2ensite -q "$CONF_PREFIX$slug" >/dev/null
    changed=1
  fi
  mark_ready "$slug"
  log "$host ready"
done

if [[ $changed == 1 ]]; then
  if apache2ctl configtest >/dev/null 2>&1; then systemctl reload apache2; else log "apache configtest failed!"; apache2ctl configtest; exit 1; fi
fi
exit 0
