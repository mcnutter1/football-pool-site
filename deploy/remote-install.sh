#!/usr/bin/env bash
# Runs ON the server as root (invoked by scripts/deploy.sh). Idempotent: first run provisions, later runs update.
#   remote-install.sh            -> install/update app, migrate, restart
#   remote-install.sh --setup    -> also (re)provision Node, user, Apache vhost, TLS cert, systemd units
set -euo pipefail

DOMAIN="${DOMAIN:-teampoolhub.com}"
PORT="${PORT:-3710}"
SRC=/tmp/teampoolhub-release
APP=/opt/teampoolhub/app
DATA=/var/lib/teampoolhub
ETC=/etc/teampoolhub
ENVF="$ETC/teampoolhub.env"
VHOST=/etc/apache2/sites-available/teampoolhub.conf
WEBROOT=/var/www/letsencrypt
CERT="/etc/letsencrypt/live/$DOMAIN"
NODE_MAJOR=24

log() { printf '\033[1;34m[deploy]\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[deploy]\033[0m %s\n' "$*" >&2; exit 1; }
[[ $(id -u) -eq 0 ]] || die "must run as root"
[[ -d $SRC ]] || die "release not found at $SRC"

# Ship a release to the sandbox only: prod code, env, Apache and service are left exactly as they are.
if [[ "${1:-}" == "--sandbox-only" ]]; then
  [[ -f $ETC/sandbox.env || "${SANDBOX:-0}" == 1 ]] || die "no sandbox provisioned — run with SANDBOX=1 first"
  SRC="$SRC" DOMAIN="$DOMAIN" bash "$SRC/deploy/sandbox-install.sh"
  rm -rf "$SRC"
  exit 0
fi

SETUP=0
[[ "${1:-}" == "--setup" ]] && SETUP=1
[[ -f $ENVF && -f /etc/systemd/system/teampoolhub.service ]] || SETUP=1

install_node() {
  if command -v node >/dev/null && [[ $(node -p 'process.versions.node.split(".")[0]') -ge 22 ]]; then
    log "node $(node -v) present"; return
  fi
  log "installing Node.js $NODE_MAJOR (NodeSource)"
  apt-get update -qq
  apt-get install -y -qq ca-certificates curl gnupg rsync >/dev/null
  curl -fsSL "https://deb.nodesource.com/setup_${NODE_MAJOR}.x" | bash - >/dev/null
  apt-get install -y -qq nodejs >/dev/null
  log "node $(node -v) installed"
}

write_env() {
  [[ -f $ENVF ]] && { log "env file exists ($ENVF) — leaving as is"; return; }
  log "creating $ENVF"
  install -d -m 0750 -o root -g teampoolhub "$ETC"
  cat > "$ENVF" <<EOF
NODE_ENV=production
PORT=$PORT
HOST=127.0.0.1
BASE_DOMAIN=$DOMAIN
PUBLIC_SCHEME=https
WILDCARD_SUBDOMAINS=true
COOKIE_DOMAIN=.$DOMAIN
DATA_DIR=$DATA
PLATFORM_ADMIN_EMAILS=
LIVE_POLL_SECONDS=20
# Apache here is mpm_prefork (150 workers shared with other sites): each live SSE stream pins one
# worker, so keep this small. Viewers beyond the cap transparently poll every few seconds instead.
SSE_MAX=20
CERT_AUTOMATION=true
# AWS SES (fill in to enable real email)
AWS_REGION=
AWS_ACCESS_KEY_ID=
AWS_SECRET_ACCESS_KEY=
SES_FROM_EMAIL=
REQUIRE_EMAIL_VERIFICATION=true
EOF
  chown root:teampoolhub "$ENVF"
  chmod 0640 "$ENVF"
}

has_wildcard_cert() {
  [[ -f $CERT/fullchain.pem ]] && openssl x509 -in "$CERT/fullchain.pem" -noout -text | grep -q "DNS:\*\.$DOMAIN"
}

# Upsert KEY=VALUE in the env file without touching other settings.
set_env() {
  if grep -q "^$1=" "$ENVF"; then sed -i "s|^$1=.*|$1=$2|" "$ENVF"; else echo "$1=$2" >> "$ENVF"; fi
}

# Proxy rules shared by the apex vhost and every per-team vhost written by cert-sync.sh.
write_proxy_include() {
  cat > /etc/apache2/teampoolhub-proxy.inc <<EOF
# Managed by TeamPoolHub deploy.
ProxyPreserveHost On
ProxyRequests Off
RequestHeader set X-Forwarded-Proto "https"
SetEnvIf Request_URI "/events\$" no-gzip=1
ProxyPassMatch "^/api/t/([a-z0-9-]+)/c/([a-z0-9-]+)/events\$" "http://127.0.0.1:$PORT/api/t/\$1/c/\$2/events" flushpackets=on timeout=600
ProxyPass / http://127.0.0.1:$PORT/ timeout=60 retry=0
ProxyPassReverse / http://127.0.0.1:$PORT/
LimitRequestBody 5242880
ErrorLog \${APACHE_LOG_DIR}/teampoolhub_error.log
CustomLog \${APACHE_LOG_DIR}/teampoolhub_access.log combined
EOF
}

write_vhost() {
  local with_ssl=$1
  local ssl_alias="www.$DOMAIN"
  has_wildcard_cert && ssl_alias="www.$DOMAIN *.$DOMAIN"
  log "writing Apache vhost (ssl=$with_ssl, aliases: $ssl_alias)"
  {
    cat <<EOF
# Managed by TeamPoolHub deploy — changes will be overwritten.
<VirtualHost *:80>
    ServerName $DOMAIN
    ServerAlias www.$DOMAIN *.$DOMAIN
    Alias /.well-known/acme-challenge/ $WEBROOT/.well-known/acme-challenge/
    <Directory $WEBROOT>
        Require all granted
    </Directory>
EOF
    if [[ $with_ssl == 1 ]]; then
      cat <<'EOF'
    RewriteEngine On
    RewriteCond %{REQUEST_URI} !^/\.well-known/acme-challenge/
    RewriteRule ^ https://%{HTTP_HOST}%{REQUEST_URI} [END,NE,R=301]
EOF
    fi
    cat <<EOF
    ErrorLog \${APACHE_LOG_DIR}/teampoolhub_error.log
    CustomLog \${APACHE_LOG_DIR}/teampoolhub_access.log combined
</VirtualHost>
EOF
    if [[ $with_ssl == 1 ]]; then
      cat <<EOF

<IfModule mod_ssl.c>
<VirtualHost *:443>
    ServerName $DOMAIN
    ServerAlias $ssl_alias
    SSLCertificateFile $CERT/fullchain.pem
    SSLCertificateKeyFile $CERT/privkey.pem
    Include /etc/letsencrypt/options-ssl-apache.conf
    Include /etc/apache2/teampoolhub-proxy.inc
</VirtualHost>
</IfModule>
EOF
    fi
  } > "$VHOST.new"
  mv "$VHOST.new" "$VHOST"
  a2ensite -q teampoolhub >/dev/null
  apache2ctl configtest 2>&1 | grep -v "^Syntax OK" || true
  apache2ctl configtest >/dev/null 2>&1 || die "apache configtest failed — vhost left at $VHOST"
  systemctl reload apache2
}

provision() {
  install_node
  id teampoolhub >/dev/null 2>&1 || { log "creating system user teampoolhub"; useradd --system --home "$DATA" --shell /usr/sbin/nologin teampoolhub; }
  install -d -m 0750 -o teampoolhub -g teampoolhub "$DATA" "$DATA/uploads" "$DATA/backups" "$DATA/cert-requests" "$DATA/cert-ready" "$DATA/cert-failed"
  install -d -m 0755 /opt/teampoolhub "$WEBROOT"
  write_env
  # Subdomains are the standard URL; every team host gets TLS via wildcard or automatic per-host certs.
  set_env WILDCARD_SUBDOMAINS true
  set_env CERT_AUTOMATION true
  install -m 0644 "$SRC/deploy/teampoolhub.service" /etc/systemd/system/teampoolhub.service
  install -m 0644 "$SRC/deploy/teampoolhub-backup.service" /etc/systemd/system/teampoolhub-backup.service
  install -m 0644 "$SRC/deploy/teampoolhub-backup.timer" /etc/systemd/system/teampoolhub-backup.timer
  install -m 0755 "$SRC/deploy/cert-sync.sh" /usr/local/sbin/teampoolhub-cert-sync
  for u in teampoolhub-certs.service teampoolhub-certs.path teampoolhub-certs-retry.service teampoolhub-certs-retry.timer; do
    install -m 0644 "$SRC/deploy/$u" "/etc/systemd/system/$u"
  done
  systemctl daemon-reload
  systemctl enable -q teampoolhub teampoolhub-backup.timer teampoolhub-certs.path teampoolhub-certs-retry.timer
  systemctl start teampoolhub-backup.timer teampoolhub-certs.path teampoolhub-certs-retry.timer

  log "enabling Apache modules"
  a2enmod -q proxy proxy_http headers rewrite ssl >/dev/null
  write_proxy_include

  if [[ ! -f $CERT/fullchain.pem ]]; then
    write_vhost 0
    log "requesting Let's Encrypt certificate for $DOMAIN + www.$DOMAIN"
    certbot certonly --webroot -w "$WEBROOT" -d "$DOMAIN" -d "www.$DOMAIN" --cert-name "$DOMAIN" \
      --non-interactive --agree-tos --keep-until-expiring --deploy-hook "systemctl reload apache2"
  fi
  write_vhost 1
}

install_app() {
  log "syncing release to $APP"
  install -d -m 0755 "$APP"
  rsync -a --delete --exclude node_modules --exclude data --exclude .env "$SRC/" "$APP/"
  local lock_sha
  lock_sha=$(sha256sum "$APP/package-lock.json" | cut -d' ' -f1)
  if [[ ! -d $APP/node_modules || "$(cat "$APP/.lock.sha" 2>/dev/null)" != "$lock_sha" ]]; then
    log "installing dependencies (npm ci --omit=dev)"
    (cd "$APP" && npm ci --omit=dev --no-audit --no-fund --loglevel=error)
    echo "$lock_sha" > "$APP/.lock.sha"
  fi
  chown -R root:teampoolhub "$APP"
  chmod -R u=rwX,g=rX,o= "$APP"

  log "running migrations"
  runuser -u teampoolhub -- bash -c "set -a; . '$ENVF'; set +a; cd '$APP' && node --disable-warning=ExperimentalWarning scripts/migrate.js"
}

[[ $SETUP == 1 ]] && provision
install_app

if [[ "${SEED:-0}" == 1 ]]; then
  log "seeding Redbirds + demo tenants"
  runuser -u teampoolhub -- bash -c "set -a; . '$ENVF'; set +a; cd '$APP' && node --disable-warning=ExperimentalWarning scripts/seed.js"
fi

# Sandbox: provisioned on SANDBOX=1, then updated on every deploy. Runs before the core restart so the core picks up SANDBOX_URL.
if [[ "${SANDBOX:-0}" == 1 || -f $ETC/sandbox.env ]]; then
  SRC="$SRC" DOMAIN="$DOMAIN" bash "$SRC/deploy/sandbox-install.sh" || log "sandbox step failed — core deploy continues"
fi

log "restarting service"
systemctl restart teampoolhub
for i in $(seq 1 20); do
  if curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1; then
    log "healthy ✓  $(curl -fsS "http://127.0.0.1:$PORT/api/health")"
    rm -rf "$SRC"
    exit 0
  fi
  sleep 1
done
journalctl -u teampoolhub -n 40 --no-pager
die "service did not become healthy"
