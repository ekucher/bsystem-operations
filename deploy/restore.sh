#!/bin/sh
# Відновлення бази dashboard із копії, яку зробив backup.sh.
#   sudo sh deploy/restore.sh <каталог копії>
# Поточна база не видаляється: вона лишається в томі під іменем
# /data/before-restore-<час>.sqlite3. Якщо щось не вдалося, скрипт повертає
# її на місце й запускає api. Інструкція — docs/backup-restore.md.
set -eu
umask 077

fail() {
  echo "$*" >&2
  exit 1
}

[ $# -eq 1 ] || fail "Використання: sudo sh $0 <каталог копії>"
[ -d "$1" ] || fail "Каталогу копії немає або немає доступу: '$1'"
src=$(cd "$1" && pwd)/operations.sqlite3
[ -f "$src" ] || fail "У копії немає бази: $src"
[ -s "$src" ] || fail "База в копії порожня: $src"

cd "$(dirname "$0")/.."

stamp=$(date -u +%Y-%m-%dT%H%M%SZ)-$$
live=/data/operations.sqlite3
new=/data/.restore-$stamp.sqlite3
old=/data/before-restore-$stamp.sqlite3
bad=/data/failed-restore-$stamp.sqlite3

# Команда в одноразовому контейнері api: той самий том і користувач node,
# тож створені файли належать йому.
in_data() {
  docker compose run --rm --no-deps -T api "$@"
}

wait_ready() {
  tries=0
  until answer=$(docker compose exec -T api wget -qO- http://127.0.0.1:8080/ready </dev/null 2>&1); do
    tries=$((tries + 1))
    if [ "$tries" -ge 30 ]; then
      echo "api не відповідає: $answer" >&2
      docker compose logs --tail 30 api >&2
      return 1
    fi
    sleep 2
  done
}

ingest_stopped=no
ingest_note() {
  if [ "$ingest_stopped" = yes ]; then
    echo "$1"
  fi
}

had_db=$(in_data sh -c 'if [ -f "$1" ]; then echo yes; else echo no; fi' sh "$live" </dev/null)
swapping=0

rollback() {
  in_data sh -c '
    set -e
    # Нового файлу під тимчасовим іменем немає — він уже на місці бази.
    if [ "$5" = 1 ] && [ ! -e "$3" ]; then
      for s in "" -wal -shm; do
        if [ -e "$1$s" ]; then mv "$1$s" "$4$s"; fi
      done
    fi
    for s in "" -wal -shm; do
      if [ -e "$2$s" ]; then mv "$2$s" "$1$s"; fi
    done
    rm -f "$3" "$3-wal" "$3-shm"
  ' sh "$live" "$old" "$new" "$bad" "$swapping" </dev/null
}

on_failure() {
  code=$?
  trap - EXIT
  trap '' HUP INT TERM
  set +e
  echo "Відновлення не вдалося. Повертаю попередній стан." >&2
  docker compose stop api
  ingest_note "Вхід для закладів зупинено. Коли api запрацює: docker compose start ingest" >&2
  if ! rollback; then
    echo "НЕ вдалося повернути попередню базу. api зупинено; не запускайте його." >&2
    echo "Попередня база в томі: $old (разом із -wal і -shm)." >&2
    exit 1
  fi
  if [ "$had_db" = yes ]; then
    docker compose up -d api && wait_ready || echo "api не запустився: docker compose logs api" >&2
  else
    echo "Бази до відновлення не було, тому api не запущено." >&2
  fi
  exit "$code"
}
trap on_failure EXIT
trap 'exit 1' HUP INT TERM

docker compose stop api

in_data sh -c 'cat > "$1"' sh "$new" < "$src"
want=$(wc -c < "$src")
have=$(in_data sh -c 'wc -c < "$1"' sh "$new" </dev/null)
[ "$((want))" -eq "$((have))" ] || fail "Копіювання неповне: $((have)) із $((want)) байтів."

in_data node -e '
  const Database = require("better-sqlite3");
  const db = new Database(process.argv[1], { fileMustExist: true });
  const integrity = db.pragma("integrity_check", { simple: true });
  const version = db.pragma("user_version", { simple: true });
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = ? AND name IN (?, ?)")
    .all("table", "servers", "users");
  db.close();
  if (integrity !== "ok" || !(version > 0) || tables.length !== 2) {
    console.error("Копія не є базою dashboard: integrity_check=" + integrity +
      ", user_version=" + version + ", таблиць servers/users: " + tables.length);
    process.exit(1);
  }
' "$new" </dev/null

# База щойно повернулася в минуле: без цієї позначки api дасть серверам час
# озватися, перш ніж сповіщати про «офлайн». Коди підключення з копії
# скасовуються. У старіших копіях цих таблиць немає.
in_data node -e '
  const db = require("better-sqlite3")(process.argv[1], { fileMustExist: true });
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = ? AND name = ?").get("table", "offline_alerts")) {
    db.prepare("DELETE FROM offline_alerts WHERE channel = ?").run("monitor-check");
  }
  // Код, використаний чи скасований після копії, у ній ще чинний.
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = ? AND name = ?").get("table", "enrollment_codes")) {
    db.prepare("UPDATE enrollment_codes SET revoked_at = ? WHERE revoked_at IS NULL").run(new Date().toISOString());
  }
  db.close();
' "$new" </dev/null

# Відкликані сервери й старі ключі з копії знову чинні. Вхід для закладів
# лишається зупиненим, доки адміністратор цього не виправить. У старіших
# версіях такого сервісу немає.
services=$(docker compose --profile ingest config --services)
if printf '%s\n' "$services" | grep -qx ingest; then
  running=$(docker compose --profile ingest ps -q ingest)
  if [ -n "$running" ]; then
    docker compose --profile ingest stop ingest
    ingest_stopped=yes
  fi
fi

swapping=1
# -wal і -shm переносяться разом із базою: це одне ціле, а залишений -wal
# SQLite застосував би до нової бази.
in_data sh -c '
  set -e
  rm -f "$3-wal" "$3-shm"
  for s in "" -wal -shm; do
    if [ -e "$1$s" ]; then mv "$1$s" "$2$s"; fi
  done
  mv "$3" "$1"
' sh "$live" "$old" "$new" </dev/null

docker compose up -d api
wait_ready || fail "api з відновленою базою не запустився."

trap - EXIT HUP INT TERM
echo "Базу відновлено з $src"
if [ "$had_db" = yes ]; then
  echo "Попередню базу збережено в томі: $old"
else
  echo "Попередньої бази не було."
fi
# Без профілю ingest: інакше запустився б і вхід для закладів.
COMPOSE_PROFILES=none docker compose up -d
ingest_note "Вхід для закладів зупинено. Виконайте дії з docs/backup-restore.md («Приведіть сервери до ладу»), потім: docker compose start ingest"
