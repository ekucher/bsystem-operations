#!/usr/bin/env bash
# Вхід для закладів за власним nginx: справжні docker-compose.nginx.yml,
# Caddyfile.nginx і nginx.conf.example. Запускати з кореня репозиторію, де
# немає .env; образ api вже зібрано. Портів на машині не відкриває.
set -euo pipefail

[ ! -e .env ] || { echo "Тут уже є .env — запускайте в окремій копії." >&2; exit 1; }
export COMPOSE_PROJECT_NAME=ops-ingest-nginx
name=ingest.example.org
work=$(mktemp -d)
finish() {
  status=$?
  [ "$status" = 0 ] || docker compose logs --tail 40 || true
  docker compose down -v --remove-orphans >/dev/null 2>&1 || true
  rm -rf "$work" .env ingest-nginx-ci.yml
  exit "$status"
}
trap finish EXIT
fail() { echo "::error::$*"; exit 1; }
retry() {
  for _ in $(seq 1 40); do if "$@" >/dev/null 2>&1; then return 0; fi; sleep 1; done
  fail "timed out: $*"
}

{
  echo "OPERATIONS_BOOTSTRAP_SECRET=$(openssl rand -hex 32)"
  echo "INGEST_PORT=8081"
  echo "OPERATIONS_PUBLIC_URL=https://$name"
  echo "COMPOSE_PROFILES=ingest"
  echo "COMPOSE_FILE=docker-compose.yml:docker-compose.nginx.yml"
} > .env
if docker compose config --quiet 2>"$work/err"; then fail "INGEST_PROXY_IP is not required"; fi
grep -q INGEST_PROXY_IP "$work/err"

mkdir -p "$work/cert" "$work/conf"
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 2 \
  -subj "/CN=$name" -addext "subjectAltName=DNS:$name" \
  -keyout "$work/cert/privkey.pem" -out "$work/cert/fullchain.pem" 2>/dev/null
sed 's#https://192.0.2.10:8443#https://ingest:443#' deploy/public/nginx.conf.example > "$work/conf/default.conf"
[ "$(grep -c 'https://ingest:443' "$work/conf/default.conf")" = 2 ]
: > "$work/root.crt"
chmod -R a+rX "$work"

cat > ingest-nginx-ci.yml <<YAML
services:
  ingest:
    ports: !reset []
    networks: { edge: {} }
  edge:
    image: nginxinc/nginx-unprivileged:1.30-alpine@sha256:f5116ed4606f3eb015dd4a8e28cb9b351476dc0ad4bc6e9f93b19cec130cdf03
    volumes:
      - $work/conf:/etc/nginx/conf.d:ro
      - $work/cert:/etc/letsencrypt/live/$name:ro
      - $work/root.crt:/etc/nginx/bravo-ingest-root.crt:ro
    networks:
      edge: { ipv4_address: 172.31.250.10 }
      wan: { aliases: [$name] }
  client-a: &client
    image: nginxinc/nginx-unprivileged:1.30-alpine@sha256:f5116ed4606f3eb015dd4a8e28cb9b351476dc0ad4bc6e9f93b19cec130cdf03
    command: [sleep, "600"]
    networks: [wan]
  client-b: *client
  # У мережі nginx, але не nginx.
  stranger:
    <<: *client
    networks: [edge]
networks:
  wan:
  edge:
    ipam: { config: [{ subnet: 172.31.250.0/24 }] }
YAML
{
  echo "INGEST_PROXY_IP=172.31.250.10"
  echo "COMPOSE_FILE=docker-compose.yml:docker-compose.nginx.yml:ingest-nginx-ci.yml"
} >> .env
docker compose config --quiet
docker compose run --rm --no-deps -T ingest caddy validate --config /etc/caddy/Caddyfile >/dev/null 2>&1 \
  || fail "Caddyfile.nginx is not valid"

docker compose up -d --no-build api ingest-gate ingest client-a client-b stranger
root=/data/caddy/pki/authorities/local/root.crt
retry docker compose exec -T ingest test -s "$root"
docker compose exec -T ingest cat "$root" > "$work/root.crt"
docker compose up -d --no-build edge

# code <клієнт> <код> [параметри curl] <шлях>
code() {
  local from=$1 want=$2 got
  shift 2
  got=$(docker compose exec -T "$from" curl -sk --max-time 10 -o /tmp/body -w '%{http_code}' \
    -H 'Content-Type: application/json' "${@:1:$#-1}" "https://$name${*: -1}" </dev/null || true)
  echo "$got $from ${*: -1}"
  [ "$got" = "$want" ] || fail "expected $want, got $got: ${*: -1}"
}
ready() { [ "$(docker compose exec -T client-a curl -sk -o /dev/null -w '%{http_code}' "https://$name/ready" </dev/null)" = 200 ]; }
retry ready

echo "== повний шлях: код → ключ → heartbeat → подія"
password="Ci-$(openssl rand -hex 16)"
docker compose exec -T api node dist/cli/create-admin.js --username ci-admin --password "$password" --role admin </dev/null >/dev/null
enrollment=$(docker compose exec -T -e P="$password" api node --input-type=module - <<'JS'
const base = 'http://127.0.0.1:8080/api/v1';
const headers = { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:8080' };
const login = await fetch(`${base}/auth/login`, {
  method: 'POST', headers, body: JSON.stringify({ username: 'ci-admin', password: process.env.P }),
});
const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
const made = await fetch(`${base}/admin/enrollment-codes`, {
  method: 'POST', headers: { ...headers, Cookie: cookie },
  body: JSON.stringify({ institutionName: 'CI', institutionCode: '00000000', productType: 'LIMS' }),
});
console.log((await made.json()).code);
JS
)
claim=$(openssl rand -hex 32)
code client-a 200 -H "X-Enrollment-Claim: $claim" \
  -d "{\"code\":\"$enrollment\",\"serverId\":\"11111111-1111-4111-8111-111111111111\",\"hostname\":\"CI-SRV-01\"}" /api/v1/register
key=$(docker compose exec -T client-a sed -E 's/.*"apiKey":"([^"]+)".*/\1/' /tmp/body </dev/null)
[ "${#key}" -ge 20 ] || fail "no key"
code client-a 202 -H "X-Api-Key: $key" -d '{}' /api/v1/heartbeat
code client-a 202 -H "X-Api-Key: $key" -d '{"category":"backup","severity":"SUCCESS","payload":{"message":"CI"}}' /api/v1/events

echo "== решта закрита"
for path in / /health /api/v1/auth/login /api/v1/admin/servers /api/v1/enroll; do code client-a 404 "$path"; done

echo "== чуже ім'я сайту не доходить до API як успіх"
code client-a 404 -H 'Host: other.example.org' /
code client-a 200 -H 'Host: other.example.org' /ready

echo "== повз nginx не пускає"
# TLS має встановитися (time_appconnect > 0), а відповіді не бути: інакше
# перевірку «пройшла» б і звичайна помилка мережі.
got=$(docker compose exec -T stranger curl -sk --max-time 5 -o /dev/null -w '%{http_code} %{time_appconnect}' \
  --connect-to "$name:443:ingest:443" "https://$name/ready" </dev/null || true)
echo "$got"
case "$got" in
  "000 0.000000" | "") fail "stranger did not reach ingest, the check proves nothing" ;;
  "000 "*) ;;
  *) fail "ingest answers a client that is not nginx" ;;
esac

echo "== заклади мають окремі адреси, підроблений заголовок не діє"
docker compose exec -T client-b sh -c "for i in \$(seq 1 30); do curl -sk -o /dev/null -w '%{http_code}\n' -H \"X-Forwarded-For: 198.51.100.\$i\" https://$name/api/v1/notifications/x; done" </dev/null | sort | uniq -c | grep -Eq '^ *30 401$' \
  || fail "expected 30 answers 401"
code client-b 429 -H 'X-Forwarded-For: 198.51.100.99' /api/v1/notifications/x
code client-a 401 /api/v1/notifications/x

echo "== чужий сертифікат nginx відхиляє"
cp "$work/root.crt" "$work/good.crt"
cat "$work/cert/fullchain.pem" > "$work/root.crt"
docker compose restart edge >/dev/null 2>&1
bad() { [ "$(docker compose exec -T client-a curl -sk -o /dev/null -w '%{http_code}' "https://$name/ready" </dev/null)" = 502 ]; }
retry bad
cat "$work/good.crt" > "$work/root.crt"
docker compose restart edge >/dev/null 2>&1
retry ready

echo "== ключів у журналах немає, зокрема коли API зупинено"
docker compose stop api >/dev/null 2>&1
fake="fake-$(openssl rand -hex 16)"
code client-a 502 -H "X-Api-Key: $fake" -H "X-Enrollment-Claim: $fake" -d "{\"code\":\"$fake\"}" /api/v1/register
sleep 1
docker compose logs > "$work/all.log" 2>&1
grep 'http.log.error' "$work/all.log" | grep -q '/api/v1/register' || fail "no error record, the check proves nothing"
if grep -qF -e "$fake" -e "$key" -e "$enrollment" -e "$claim" "$work/all.log"; then fail "a secret found in the logs"; fi
echo "УСЕ ПРОЙДЕНО"
