#!/usr/bin/env bash
# Démarre une base jetable avec les vraies migrations du projet, puis PostgREST (la porte d'entrée de Supabase).
# Usage : base.sh <dossier du projet> <dossier de travail>
set -euo pipefail
PROJET=$(realpath "$1"); T=$2; ICI=$(dirname "$(realpath "$0")")
PGB=${PGB:-$(ls -d /usr/lib/postgresql/*/bin | sort -V | tail -1)}
mkdir -p "$T"; T=$(realpath "$T")
ISO=(); if [ "$(id -u)" = 0 ]; then ISO=(setpriv --reuid=postgres --regid=postgres --clear-groups); chown postgres "$T"; chmod 755 "$T"; fi
"${ISO[@]}" "$PGB/initdb" -D "$T/pg" -U postgres -A trust >/dev/null
"${ISO[@]}" "$PGB/pg_ctl" -D "$T/pg" -w -l "$T/pg.log" -o "-p 55432 -k $T -c listen_addresses=127.0.0.1 -c fsync=off" start >/dev/null
PSQL=(psql -h 127.0.0.1 -p 55432 -U postgres -v ON_ERROR_STOP=1 -q -X)
"${PSQL[@]}" -f "$ICI/supabase-local.sql"
for m in "$PROJET"/supabase/migrations/*.sql; do
  sed -E 's/^create extension if not exists pg_(cron|net).*$//' "$m" | "${PSQL[@]}" -1 -f - 2>"$T/err" >/dev/null || { echo "Migration en échec : $(basename "$m")"; cat "$T/err"; exit 1; }
done
if [ ! -x "$T/postgrest" ]; then
  P=${POSTGREST:-}; if [ -n "$P" ]; then cp "$P" "$T/postgrest"; else
  curl -sSfL https://github.com/PostgREST/postgrest/releases/download/v12.2.3/postgrest-v12.2.3-linux-static-x64.tar.xz | tar xJ -C "$T"; fi
fi
PGRST_DB_URI="postgres://authenticator:banc@127.0.0.1:55432/postgres" PGRST_DB_SCHEMAS=public PGRST_DB_ANON_ROLE=anon \
PGRST_JWT_SECRET=secret-du-banc-d-essai-confia-0123456789 PGRST_SERVER_PORT=55433 PGRST_LOG_LEVEL=crit \
  nohup "$T/postgrest" >"$T/pgrst.log" 2>&1 &
echo $! > "$T/pgrst.pid"
for _ in $(seq 50); do curl -s -o /dev/null http://127.0.0.1:55433/ && exit 0; sleep .2; done
echo "PostgREST n'a pas démarré"; cat "$T/pgrst.log"; exit 1
