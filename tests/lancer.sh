#!/usr/bin/env bash
# Lance tous les tests. Il faut PostgreSQL et Deno (GitHub les installe tout seul à chaque modification).
set -uo pipefail
ICI=$(dirname "$(realpath "$0")"); PROJET=${CONFIA_PROJET:-$(realpath "$ICI/..")}; T=$(mktemp -d)
PGB=${PGB:-$(ls -d /usr/lib/postgresql/*/bin | sort -V | tail -1)}
arreter() { [ -f "$T/pgrst.pid" ] && kill "$(cat "$T/pgrst.pid")" 2>/dev/null
  if [ -d "$T/pg" ]; then if [ "$(id -u)" = 0 ]; then setpriv --reuid=postgres --regid=postgres --clear-groups "$PGB/pg_ctl" -D "$T/pg" -m immediate stop >/dev/null; else "$PGB/pg_ctl" -D "$T/pg" -m immediate stop >/dev/null; fi; fi; }
trap 'arreter; rm -rf "$T"' EXIT
"$ICI/banc/base.sh" "$PROJET" "$T" || exit 1
R=0
CONFIA_PROJET="$PROJET" "${DENO:-deno}" test -A --no-check --no-lock --node-modules-dir=none "$ICI/erreurs.test.ts" "$ICI/abus.test.ts" "$ICI/limites.test.ts" "$ICI/audit3.test.ts" "$ICI/fiscal.test.ts" "$ICI/hasard.test.ts" 2>"$T/journal" || R=1
[ $R = 1 ] && tail -40 "$T/journal"
python3 "$PROJET/tests/securite.py" || R=1
python3 "$PROJET/outils/versions.py" --verifier || R=1
python3 "$PROJET/tests/interface.py" || R=1
# La copie de secours : une base neuve, copiée, chiffrée, restaurée, comparée
arreter; rm -rf "$T/pg"; "$ICI/banc/base.sh" "$PROJET" "$T" || exit 1
kill "$(cat "$T/pgrst.pid")"; sleep 1; python3 "$ICI/sauvegarde.py" || R=1
exit $R
