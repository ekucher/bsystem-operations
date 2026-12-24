#!/bin/sh
# Створює кореневий сертифікат dashboard у deploy/lan/ca/.
#   sudo sh deploy/lan/create-ca.sh <підмережа> [внутрішнє DNS-ім'я]
#   sudo sh deploy/lan/create-ca.sh 192.0.2.0/24
#   sudo sh deploy/lan/create-ca.sh 192.0.2.0/24 operations.example.internal
# Його встановлюють на сервери й ПК, тому він навмисно обмежений: ним можна
# підписати лише сертифікат вебсервера для адрес цієї підмережі та цього
# імені. Зміна адреси в межах підмережі нового кореня не потребує.
set -eu

usage() {
  echo "Використання: sudo sh $0 <підмережа, напр. 192.0.2.0/24> [DNS-ім'я]" >&2
  exit 1
}

subnet=${1:-}
dns=${2:-}
printf '%s\n' "$subnet" | grep -Eq '^([0-9]{1,3}\.){3}[0-9]{1,3}/[0-9]{1,2}$' || usage
if [ -n "$dns" ]; then
  printf '%s\n' "$dns" | grep -Eq '^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+$' || usage
fi

prefix=${subnet#*/}
if [ "$prefix" -lt 16 ] || [ "$prefix" -gt 32 ]; then
  echo "Підмережа має бути від /16 до /32: ширша знецінює обмеження." >&2
  exit 1
fi
old_ifs=$IFS
IFS=.
set -- ${subnet%/*}
IFS=$old_ifs
network=
mask=
bits=$prefix
for octet in "$1" "$2" "$3" "$4"; do
  [ "$octet" -le 255 ] || usage
  if [ "$bits" -ge 8 ]; then m=255; bits=$((bits - 8)); else m=$((256 - (1 << (8 - bits)))); bits=0; fi
  network=$network${network:+.}$((octet & m))
  mask=$mask${mask:+.}$m
done

dir=$(dirname "$0")/ca
if [ -e "$dir/root.key" ] || [ -e "$dir/root.crt" ]; then
  echo "$dir вже містить центр сертифікації. Новий вимагав би заміни сертифіката на всіх серверах; якщо це справді потрібно, спершу приберіть старі файли." >&2
  exit 1
fi

umask 077
mkdir -p "$dir"
# Без DNS-імені дозволено лише неіснуюче operations.invalid: коли обмеження
# на імена взагалі немає, дозволені були б усі.
cat > "$dir/openssl.cnf" <<CNF
[req]
distinguished_name = dn
x509_extensions = ext
prompt = no
string_mask = utf8only
[dn]
CN = BSYSTEM Operations LAN CA ($network/$prefix)
[ext]
basicConstraints = critical, CA:TRUE
keyUsage = critical, keyCertSign, cRLSign
extendedKeyUsage = serverAuth
subjectKeyIdentifier = hash
nameConstraints = critical, permitted;IP:$network/$mask, permitted;DNS:${dns:-operations.invalid}
CNF
openssl ecparam -name prime256v1 -genkey -noout -out "$dir/root.key"
openssl req -x509 -new -sha256 -days 3650 -key "$dir/root.key" -config "$dir/openssl.cnf" -out "$dir/root.crt"
rm "$dir/openssl.cnf"
chmod 644 "$dir/root.crt"

echo "Створено $dir/root.crt (встановити на сервери й ПК) і $dir/root.key (нікому не передавати)."
openssl x509 -in "$dir/root.crt" -noout -fingerprint -sha1 -enddate
