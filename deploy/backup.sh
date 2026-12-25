#!/bin/sh
# Щоденна копія dashboard: база, .env і центр сертифікації.
#   sudo sh deploy/backup.sh [каталог]      # типово ./backups
# KEEP_DAYS — скільки діб зберігати (типово 30).
# cron (root):
#   15 2 * * * cd /opt/bsystem-operations && sh deploy/backup.sh /srv/backups/operations || logger -p user.err 'operations: копія не вдалася'
# У копії є секрети (.env, ключ CA): тримайте її так само закрито, як сам
# сервер. Відновлення — docs/backup-restore.md.
set -eu
umask 077

cd "$(dirname "$0")/.."
root=${1:-backups}
keep=${KEEP_DAYS:-30}
case $keep in '' | *[!0-9]*) echo "KEEP_DAYS має бути числом" >&2; exit 1 ;; esac

name=$(date -u +%Y-%m-%dT%H%M%SZ)
tmp=$root/.partial-$name
remote=/data/.backup-$name.sqlite3
mkdir -p "$tmp"
chmod 700 "$root"
cleanup() {
  rm -rf "$tmp"
  docker compose exec -T api rm -f "$remote" "$remote-wal" "$remote-shm" </dev/null >/dev/null 2>&1 || true
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

docker compose exec -T api node dist/cli/backup.js --out "$remote" </dev/null
docker compose exec -T api node -e '
  const r = require("better-sqlite3")(process.argv[1], { readonly: true }).pragma("integrity_check", { simple: true });
  if (r !== "ok") { console.error("integrity_check:", r); process.exit(1); }
' "$remote" </dev/null
docker compose cp "api:$remote" "$tmp/operations.sqlite3"
[ -s "$tmp/operations.sqlite3" ]

cp .env "$tmp/env"
if [ -d deploy/lan/ca ]; then
  cp -R deploy/lan/ca "$tmp/ca"
fi
git -c safe.directory="$PWD" rev-parse HEAD > "$tmp/commit" 2>/dev/null || rm -f "$tmp/commit"
find "$tmp" -type f -exec chmod 600 {} +

# Готова копія з'являється одним перейменуванням; старі видаляються лише
# після успішної нової.
mv "$tmp" "$root/$name"
find "$root" -mindepth 1 -maxdepth 1 -type d -name '20??-??-??T*Z' -mtime "+$keep" -exec rm -rf {} +
echo "$root/$name"
