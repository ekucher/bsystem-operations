#!/bin/sh
# Створює кореневий сертифікат для https://<IP> у deploy/lan/ca/.
#   sudo sh deploy/lan/create-ca.sh 192.0.2.10
# Його встановлюють на сервери й ПК, тому він навмисно обмежений: ним можна
# підписати лише сертифікат веб-сервера для цієї однієї адреси. Навіть
# викрадений ключ не дозволить видати себе за інший сайт.
set -eu

ip=${1:-}
if ! printf '%s' "$ip" | grep -Eq '^([0-9]{1,3}\.){3}[0-9]{1,3}$'; then
  echo "Використання: sudo sh $0 <IPv4-адреса сервера>" >&2
  exit 1
fi

dir=$(dirname "$0")/ca
if [ -e "$dir/root.key" ] || [ -e "$dir/root.crt" ]; then
  echo "$dir вже містить центр сертифікації. Новий вимагав би заміни сертифіката на всіх серверах; якщо це справді потрібно, спершу приберіть старі файли." >&2
  exit 1
fi

umask 077
mkdir -p "$dir"
cat > "$dir/openssl.cnf" <<CNF
[req]
distinguished_name = dn
x509_extensions = ext
prompt = no
string_mask = utf8only
[dn]
CN = BSYSTEM Operations LAN CA ($ip)
[ext]
basicConstraints = critical, CA:TRUE
keyUsage = critical, keyCertSign, cRLSign
extendedKeyUsage = serverAuth
subjectKeyIdentifier = hash
nameConstraints = critical, permitted;IP:$ip/255.255.255.255, permitted;DNS:operations.invalid
CNF
openssl ecparam -name prime256v1 -genkey -noout -out "$dir/root.key"
openssl req -x509 -new -sha256 -days 3650 -key "$dir/root.key" -config "$dir/openssl.cnf" -out "$dir/root.crt"
rm "$dir/openssl.cnf"
chmod 644 "$dir/root.crt"

echo "Створено $dir/root.crt (встановити на сервери й ПК) і $dir/root.key (нікому не передавати)."
openssl x509 -in "$dir/root.crt" -noout -fingerprint -sha1 -enddate
