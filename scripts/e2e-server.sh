#!/usr/bin/env bash
# Throw-away copy of the INSTALLED controller on a real server, for the full Playwright suite.
#
# It runs the release in /opt/betazen-sip/current with the exact systemd sandbox of betazen-api,
# behind an Nginx server block built from the same snippets (headers, CSP, rate limits), but on
# its own database (betazen_e2e, own users) and loopback ports, so the owner's account and data
# are never touched. TLS uses the server's self-signed certificate.
#
#   bash e2e-server.sh up                 start (idempotent: an old instance is removed first)
#   bash e2e-server.sh token enroll-token|login-token
#   bash e2e-server.sh age-mfa            move open sessions' MFA time 10 min back (step-up test)
#   bash e2e-server.sh down               stop, drop the database and users, remove the site
#
# From a workstation (port 8443 is loopback only on the server):
#   ssh -N -L 4443:127.0.0.1:8443 root@<server> &
#   E2E_BASE_URL=https://127.0.0.1:4443 E2E_DISPOSABLE=1 \
#   E2E_TOKEN_CMD='ssh root@<server> bash /root/e2e-server.sh token {cmd}' \
#   E2E_AGE_MFA_CMD='ssh root@<server> bash /root/e2e-server.sh age-mfa' npx playwright test -c e2e
set -euo pipefail
[ "$(id -u)" -eq 0 ] || { echo "run as root" >&2; exit 77; }

PREFIX=/opt/betazen-sip
ETC=/etc/betazen-sip
NODE_BIN=$PREFIX/runtime/node/bin/node
API_UNIT=/etc/systemd/system/betazen-api.service
RUN=/run/betazen-e2e
UNIT=betazen-api-e2e
SITE=/etc/nginx/sites-enabled/zz-betazen-e2e.conf
DB=betazen_e2e
ADMIN_PORT=3901
PUBLIC_PORT=3900
WEB_PORT=8443

env_get() { sed -n "s/^$2=//p" "$1" | tail -1; }
root_uri() {
  local u p rs
  u="$(env_get $ETC/mongodb-root.env MONGODB_ROOT_USER)"
  p="$(env_get $ETC/mongodb-root.env MONGODB_ROOT_PASSWORD)"
  rs="$(sed -n 's/.*replicaSet=\([^&]*\).*/\1/p' <<<"$(env_get $ETC/mongodb-admin.env MONGODB_ADMIN_URI)")"
  printf 'mongodb://%s:%s@127.0.0.1:27017/?authSource=admin&replicaSet=%s' "$u" "$p" "${rs:-rs0}"
}
# Credentials reach mongosh through the environment only (never argv).
mongo_root() { BZ_URI="$(root_uri)" mongosh --quiet --norc --nodb --eval "const c = new Mongo(process.env.BZ_URI); $1"; }
cli_as_api() {
  setpriv --reuid=betazen-api --regid=betazen-api --init-groups --no-new-privs \
    env -i PATH=/usr/bin:/bin NODE_ENV=production BETAZEN_ENV_FILE="$RUN/api.env" "$@"
}

down() {
  systemctl stop "$UNIT" >/dev/null 2>&1 || true
  systemctl reset-failed "$UNIT" >/dev/null 2>&1 || true
  if [ -f "$SITE" ]; then rm -f "$SITE"; nginx -t -q && systemctl reload nginx; fi
  BZ_DB=$DB mongo_root '
    const d = c.getDB(process.env.BZ_DB);
    for (const u of ["betazen_e2e_admin", "betazen_e2e_api"]) { if (d.getUser(u)) d.dropUser(u); }
    if (d.getRole("betazenApp")) d.dropRole("betazenApp");
    d.dropDatabase();' >/dev/null
  rm -rf "$RUN"
  echo "e2e instance removed"
}

up() {
  down >/dev/null
  install -d -m 0750 -o root -g betazen-api "$RUN"
  local admin_pw app_pw rs
  admin_pw="$(openssl rand -hex 24)"
  app_pw="$(openssl rand -hex 24)"
  rs="$(sed -n 's/.*replicaSet=\([^&]*\).*/\1/p' <<<"$(env_get $ETC/mongodb-admin.env MONGODB_ADMIN_URI)")"
  BZ_DB=$DB BZ_PW="$admin_pw" mongo_root '
    c.getDB(process.env.BZ_DB).createUser({ user: "betazen_e2e_admin", pwd: process.env.BZ_PW, roles: [{ role: "dbOwner", db: process.env.BZ_DB }] });
    print("ok");' | grep -qx ok

  # The service env of the real instance, pointed at the throw-away database and ports.
  # Redis: another logical database, so no key can collide with the real instance.
  (
    umask 027
    grep -vE '^(MONGODB_URI|ADMIN_LISTEN_PORT|PUBLIC_LISTEN_PORT|REDIS_URL|BETAZEN_CALL_RUNTIME)=' $ETC/api.env > "$RUN/api.env"
    echo "MONGODB_URI=mongodb://betazen_e2e_api:${app_pw}@127.0.0.1:27017/$DB?replicaSet=$rs&authSource=$DB" >> "$RUN/api.env"
    echo "REDIS_URL=$(env_get $ETC/api.env REDIS_URL | sed -E 's#/[0-9]+$#/15#')" >> "$RUN/api.env"
    echo "ADMIN_LISTEN_PORT=$ADMIN_PORT" >> "$RUN/api.env"
    echo "PUBLIC_LISTEN_PORT=$PUBLIC_PORT" >> "$RUN/api.env"
    # The e2e instance must never register the Stasis app bz-calls: it would take it over from production.
    echo "BETAZEN_CALL_RUNTIME=off" >> "$RUN/api.env"
    # Secrets for the installer-only CLI commands, passed on a file descriptor (never argv).
    printf 'MONGODB_ADMIN_URI=%s\nBETAZEN_DB_APP_PASSWORD=%s\n' \
      "mongodb://betazen_e2e_admin:${admin_pw}@127.0.0.1:27017/$DB?replicaSet=$rs&authSource=$DB" "$app_pw" > "$RUN/admin.env"
  )
  chgrp betazen-api "$RUN/api.env"; chmod 0640 "$RUN/api.env"; chmod 0600 "$RUN/admin.env"

  # Schema and least-privilege service user, exactly as the installer does it.
  cd $PREFIX/current/apps/api
  cli_as_api BETAZEN_SECRETS_FD=3 "$NODE_BIN" dist/cli.js migrate 3<"$RUN/admin.env"
  cli_as_api BETAZEN_SECRETS_FD=3 BETAZEN_DB_APP_USER=betazen_e2e_api "$NODE_BIN" dist/cli.js db-provision-user 3<"$RUN/admin.env"

  # Same [Service] sandbox as betazen-api, other env file.
  local props=() line
  while IFS= read -r line; do
    [[ $line == EnvironmentFile=* ]] && line="EnvironmentFile=$RUN/api.env"
    props+=(-p "$line")
  done < <(sed -n '/^\[Service\]/,/^\[/p' "$API_UNIT" | grep -E '^[A-Za-z]+=' | grep -vE '^(Type|ExecStart|Restart|RestartSec|TimeoutStopSec)=')
  systemd-run --quiet --unit="$UNIT" "${props[@]}" "$NODE_BIN" dist/main.js
  local i
  for i in $(seq 1 30); do curl -fs -m 2 "http://127.0.0.1:$ADMIN_PORT/admin/v1/health" >/dev/null && break; sleep 1; done
  curl -fs -m 2 "http://127.0.0.1:$ADMIN_PORT/admin/v1/health" >/dev/null || { journalctl -u "$UNIT" -n 40 --no-pager; exit 1; }

  # Nginx: the production snippets with the ports rewritten, on a loopback-only TLS port.
  {
    echo "# BetaZen e2e (temporary; removed by: bash e2e-server.sh down)"
    echo "server {"
    echo "    listen 127.0.0.1:$WEB_PORT ssl;"
    echo "    server_name _;"
    echo "    ssl_certificate     $ETC/tls/server.crt;"
    echo "    ssl_certificate_key $ETC/tls/server.key;"
    sed -e "s#127.0.0.1:3001#127.0.0.1:$ADMIN_PORT#g" -e "s#127.0.0.1:3000#127.0.0.1:$PUBLIC_PORT#g" \
      /etc/nginx/snippets/betazen-public-api.conf /etc/nginx/snippets/betazen-admin-app.conf | grep -v '^# Managed' | sed 's/^/    /'
    echo "}"
  } > "$SITE"
  if ! nginx -t -q; then rm -f "$SITE"; echo "nginx rejected the e2e site" >&2; exit 1; fi
  systemctl reload nginx
  for i in $(seq 1 10); do curl -fsk -m 2 "https://127.0.0.1:$WEB_PORT/admin/v1/health" >/dev/null && break; sleep 1; done
  curl -fsk -m 2 "https://127.0.0.1:$WEB_PORT/admin/v1/health" >/dev/null
  echo "e2e instance up: https://127.0.0.1:$WEB_PORT (database $DB, release $(readlink -f $PREFIX/current))"
}

case "${1:-}" in
  up) up ;;
  down) down ;;
  token)
    [[ "${2:-}" =~ ^(enroll-token|login-token)$ ]] || { echo "token enroll-token|login-token" >&2; exit 64; }
    cd $PREFIX/current/apps/api && cli_as_api "$NODE_BIN" dist/cli.js "$2" ;;
  age-mfa)
    BZ_DB=$DB mongo_root '
      const r = c.getDB(process.env.BZ_DB).admin_sessions.updateMany({ revoked_at: null }, { $set: { mfa_verified_at: new Date(Date.now() - 10 * 60000) } });
      print(r.modifiedCount);' ;;
  *) sed -n '2,20p' "$0"; exit 64 ;;
esac
