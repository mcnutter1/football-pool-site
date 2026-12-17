#!/usr/bin/env bash
# Runs ON the server as root (from remote-install.sh). Provisions/updates the isolated sandbox instance, mirroring prod:
#   https://sandbox.$DOMAIN (console at /sandbox) and https://<team>.sandbox.$DOMAIN -> 127.0.0.1:$SANDBOX_PORT
#   data /var/lib/teampoolhub-sandbox, env /etc/teampoolhub/sandbox.env, unit teampoolhub-sandbox.
# Team subdomains get Let's Encrypt certs automatically (same cert-sync job as prod, separate queue and vhosts),
# or one *.sandbox.$DOMAIN wildcard cert when run with SANDBOX_WILDCARD=1 and Route53 credentials.
# The sandbox shares the app code but nothing else: separate DB, uploads, cookies; the core data dir is inaccessible to it.
# The sandbox runs its own copy of the code (/opt/teampoolhub/sandbox-app), so `scripts/deploy.sh --sandbox-only`
# can ship changes to the sandbox first without touching prod; a normal deploy then updates both from the same release.
set -euo pipefail

DOMAIN="${DOMAIN:-teampoolhub.com}"
HOST="sandbox.$DOMAIN"
PORT="${SANDBOX_PORT:-3711}"
SRC="${SRC:-/tmp/teampoolhub-release}"
APP=/opt/teampoolhub/sandbox-app
DATA=/var/lib/teampoolhub-sandbox
ETC=/etc/teampoolhub
CORE_ENV=$ETC/teampoolhub.env
ENVF=$ETC/sandbox.env
VHOST=/etc/apache2/sites-available/teampoolhub-sandbox.conf
PROXY_INC=/etc/apache2/teampoolhub-sandbox-proxy.inc
WEBROOT=/var/www/letsencrypt
CERT_DIR=/etc/letsencrypt/live/$HOST
UNITS=/etc/systemd/system

log() { printf '\033[1;35m[sandbox]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[sandbox]\033[0m %s\n' "$*" >&2; }
die() { printf '\033[1;31m[sandbox]\033[0m %s\n' "$*" >&2; exit 1; }
[[ $(id -u) -eq 0 ]] || die "must run as root"
[[ -f $CORE_ENV ]] || die "core env $CORE_ENV missing — provision the core first"
[[ -d $SRC ]] || die "release not found at $SRC"

set_env_in() {
  if grep -q "^$2=" "$1"; then sed -i "s|^$2=.*|$2=$3|" "$1"; else echo "$2=$3" >> "$1"; fi
}

log "syncing release to $APP"
install -d -m 0755 "$APP"
rsync -a --delete --exclude node_modules --exclude data --exclude data-sandbox --exclude .env "$SRC/" "$APP/"
lock_sha=$(sha256sum "$APP/package-lock.json" | cut -d' ' -f1)
if [[ ! -d $APP/node_modules || "$(cat "$APP/.lock.sha" 2>/dev/null)" != "$lock_sha" ]]; then
  log "installing dependencies (npm ci --omit=dev)"
  (cd "$APP" && npm ci --omit=dev --no-audit --no-fund --loglevel=error)
  echo "$lock_sha" > "$APP/.lock.sha"
fi
chown -R root:teampoolhub "$APP"
chmod -R u=rwX,g=rX,o= "$APP"

install -d -m 0750 -o teampoolhub -g teampoolhub "$DATA" "$DATA/uploads" "$DATA/cert-requests" "$DATA/cert-ready" "$DATA/cert-failed"

if [[ ! -f $ENVF ]]; then
  log "creating $ENVF"
  admins=$(grep -E '^PLATFORM_ADMIN_EMAILS=' "$CORE_ENV" | cut -d= -f2- || true)
  cat > "$ENVF" <<EOF
NODE_ENV=production
SANDBOX_MODE=1
PORT=$PORT
HOST=127.0.0.1
PUBLIC_SCHEME=https
DATA_DIR=$DATA
PLATFORM_ADMIN_EMAILS=$admins
LIVE_POLL_SECONDS=30
SSE_MAX=8
# Shared with the core env so platform admins can open the sandbox with one click.
SANDBOX_SSO_SECRET=$(openssl rand -hex 32)
# Bearer token for scripts/feedback.js (put SANDBOX_URL + this in .env.feedback on your machine).
SANDBOX_FEEDBACK_TOKEN=$(openssl rand -hex 24)
EOF
  chown root:teampoolhub "$ENVF"
  chmod 0640 "$ENVF"
fi
# Prod-like URL settings (re-applied every deploy).
set_env_in "$ENVF" BASE_DOMAIN "$HOST"
set_env_in "$ENVF" WILDCARD_SUBDOMAINS true
set_env_in "$ENVF" COOKIE_DOMAIN ".$HOST"
set_env_in "$ENVF" CERT_AUTOMATION true

# Core learns where the sandbox is and the shared SSO secret (takes effect on the core restart that follows).
set_env_in "$CORE_ENV" SANDBOX_URL "https://$HOST"
set_env_in "$CORE_ENV" SANDBOX_SSO_SECRET "$(grep '^SANDBOX_SSO_SECRET=' "$ENVF" | cut -d= -f2-)"

# ---------- certificates ----------
has_wildcard() { [[ -f $CERT_DIR/fullchain.pem ]] && openssl x509 -in "$CERT_DIR/fullchain.pem" -noout -text | grep -q "DNS:\*\.$HOST"; }

if [[ "${SANDBOX_WILDCARD:-0}" == 1 ]] && ! has_wildcard; then
  log "issuing wildcard certificate for $HOST + *.$HOST via Route53 DNS-01"
  dpkg -s python3-certbot-dns-route53 >/dev/null 2>&1 || apt-get install -y -qq python3-certbot-dns-route53 >/dev/null
  certbot certonly --dns-route53 -d "$HOST" -d "*.$HOST" --cert-name "$HOST" --expand \
    --non-interactive --agree-tos --deploy-hook "systemctl reload apache2" || warn "wildcard issuance failed — falling back to per-team certificates"
fi

# Same cert-sync job as prod (its own copy, so sandbox-only deploys never change prod's), pointed at the sandbox's queue,
# domain, proxy and vhost prefix (low daily cap: LE limits are per registered domain).
install -m 0755 "$APP/deploy/cert-sync.sh" /usr/local/sbin/teampoolhub-sandbox-cert-sync
CERT_ENV="Environment=DOMAIN=$HOST DATA=$DATA PROXY_INC=$PROXY_INC CONF_PREFIX=tphsb- CERT_DAILY_CAP=5 LOCK=/run/teampoolhub-sandbox-cert-sync.lock"
cat > "$UNITS/teampoolhub-sandbox-certs.path" <<EOF
[Unit]
Description=Watch for TeamPoolHub sandbox certificate requests

[Path]
DirectoryNotEmpty=$DATA/cert-requests
Unit=teampoolhub-sandbox-certs.service

[Install]
WantedBy=multi-user.target
EOF
cat > "$UNITS/teampoolhub-sandbox-certs.service" <<EOF
[Unit]
Description=TeamPoolHub sandbox: issue certificates for new team subdomains

[Service]
Type=oneshot
$CERT_ENV
ExecStart=/usr/local/sbin/teampoolhub-sandbox-cert-sync
EOF
cat > "$UNITS/teampoolhub-sandbox-certs-retry.service" <<EOF
[Unit]
Description=TeamPoolHub sandbox: retry failed subdomain certificates

[Service]
Type=oneshot
$CERT_ENV
ExecStart=/usr/local/sbin/teampoolhub-sandbox-cert-sync --retry
EOF
cat > "$UNITS/teampoolhub-sandbox-certs-retry.timer" <<EOF
[Unit]
Description=Periodically retry TeamPoolHub sandbox subdomain certificates

[Timer]
OnBootSec=6min
OnUnitActiveSec=30min

[Install]
WantedBy=timers.target
EOF

install -m 0644 "$APP/deploy/teampoolhub-sandbox.service" "$UNITS/teampoolhub-sandbox.service"
systemctl daemon-reload
systemctl enable -q teampoolhub-sandbox teampoolhub-sandbox-certs.path teampoolhub-sandbox-certs-retry.timer
systemctl start teampoolhub-sandbox-certs.path teampoolhub-sandbox-certs-retry.timer

# ---------- Apache ----------
cat > "$PROXY_INC" <<EOF
# Managed by TeamPoolHub sandbox deploy.
ProxyPreserveHost On
ProxyRequests Off
RequestHeader set X-Forwarded-Proto "https"
SetEnvIf Request_URI "/events\$" no-gzip=1
ProxyPassMatch "^/api/t/([a-z0-9-]+)/c/([a-z0-9-]+)/events\$" "http://127.0.0.1:$PORT/api/t/\$1/c/\$2/events" flushpackets=on timeout=600
ProxyPass / http://127.0.0.1:$PORT/ timeout=60 retry=0
ProxyPassReverse / http://127.0.0.1:$PORT/
LimitRequestBody 5242880
ErrorLog \${APACHE_LOG_DIR}/teampoolhub_sandbox_error.log
CustomLog \${APACHE_LOG_DIR}/teampoolhub_sandbox_access.log combined
EOF

# File name sorts before teampoolhub.conf, so sandbox hosts win over the core's *.$DOMAIN alias.
# On any configtest failure the previous vhost is restored, so prod Apache is never left broken.
write_vhost() {
  local ssl_alias=""
  has_wildcard && ssl_alias="    ServerAlias *.$HOST"
  [[ -f $VHOST ]] && cp "$VHOST" "$VHOST.bak"
  {
    cat <<EOF
# Managed by TeamPoolHub sandbox deploy — changes will be overwritten.
<VirtualHost *:80>
    ServerName $HOST
    ServerAlias *.$HOST
    Alias /.well-known/acme-challenge/ $WEBROOT/.well-known/acme-challenge/
    <Directory $WEBROOT>
        Require all granted
    </Directory>
    RewriteEngine On
    RewriteCond %{REQUEST_URI} !^/\.well-known/acme-challenge/
    RewriteRule ^ https://%{HTTP_HOST}%{REQUEST_URI} [END,NE,R=301]
    ErrorLog \${APACHE_LOG_DIR}/teampoolhub_sandbox_error.log
    CustomLog \${APACHE_LOG_DIR}/teampoolhub_sandbox_access.log combined
</VirtualHost>
EOF
    if [[ -f $CERT_DIR/fullchain.pem ]]; then
      cat <<EOF

<IfModule mod_ssl.c>
<VirtualHost *:443>
    ServerName $HOST
$ssl_alias
    SSLCertificateFile $CERT_DIR/fullchain.pem
    SSLCertificateKeyFile $CERT_DIR/privkey.pem
    Include /etc/letsencrypt/options-ssl-apache.conf
    Include $PROXY_INC
</VirtualHost>
</IfModule>
EOF
    fi
  } > "$VHOST.new"
  mv "$VHOST.new" "$VHOST"
  a2ensite -q teampoolhub-sandbox >/dev/null
  if ! apache2ctl configtest >/dev/null 2>&1; then
    apache2ctl configtest || true
    if [[ -f $VHOST.bak ]]; then mv "$VHOST.bak" "$VHOST"; else a2dissite -q teampoolhub-sandbox >/dev/null; rm -f "$VHOST"; fi
    apache2ctl configtest >/dev/null 2>&1 && systemctl reload apache2
    die "apache configtest failed — sandbox vhost rolled back"
  fi
  rm -f "$VHOST.bak"
  systemctl reload apache2
}

write_vhost
if [[ ! -f $CERT_DIR/fullchain.pem ]]; then
  if getent hosts "$HOST" >/dev/null; then
    log "requesting Let's Encrypt certificate for $HOST"
    if certbot certonly --webroot -w "$WEBROOT" -d "$HOST" --cert-name "$HOST" --non-interactive --agree-tos --keep-until-expiring --deploy-hook "systemctl reload apache2"; then
      write_vhost
    else
      warn "certbot failed for $HOST — the sandbox runs but is not reachable over HTTPS yet"
    fi
  else
    warn "$HOST does not resolve — add a DNS record pointing at this server, then redeploy with SANDBOX=1"
  fi
fi

log "running sandbox migrations"
runuser -u teampoolhub -- bash -c "set -a; . '$ENVF'; set +a; cd '$APP' && node --disable-warning=ExperimentalWarning scripts/migrate.js"

log "restarting sandbox"
systemctl restart teampoolhub-sandbox
for _ in $(seq 1 20); do
  if curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1; then
    log "healthy ✓  https://$HOST/sandbox"
    exit 0
  fi
  sleep 1
done
journalctl -u teampoolhub-sandbox -n 40 --no-pager
die "sandbox did not become healthy"
