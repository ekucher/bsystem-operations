# Розгортання й оновлення BSYSTEM Operations

Команди — для Linux-хоста з Docker Compose, з кореня репозиторію.

## Перше розгортання

1. Створіть `.env` і закрийте до нього доступ:

   ```bash
   cp .env.example .env && chmod 600 .env
   openssl rand -hex 32   # значення для OPERATIONS_BOOTSTRAP_SECRET
   ```

   Обов'язково задайте в `.env`:

   | Змінна | Значення |
   |---|---|
   | `OPERATIONS_BOOTSTRAP_SECRET` | випадковий секрет із команди вище |
   | `COMPOSE_FILE` | `docker-compose.yml:docker-compose.lan.yml` — вмикає TLS-проксі |
   | `OPERATIONS_LAN_IP` | статична IPv4-адреса цієї машини, наприклад `192.0.2.10` |

   Решта має робочі типові значення; пояснення — у самому `.env.example`.

2. Створіть центр сертифікації (один раз; потрібен `openssl`):

   ```bash
   sudo sh deploy/lan/create-ca.sh 192.0.2.10
   ```

   Запишіть відбиток (`sha1 Fingerprint`), який виведе команда. Саме через
   `sudo`: ключ `deploy/lan/ca/root.key` має належати root, інакше
   контейнер його не прочитає. Докладніше — розділ «Сертифікати».

3. Запустіть і перевірте:

   ```bash
   export GIT_SHA=$(git rev-parse --short HEAD)
   docker compose up -d --build
   docker compose ps          # api, ui, tls працюють; назовні лише 443
   curl --cacert deploy/lan/ca/root.crt https://192.0.2.10/api/v1/auth/me   # {"error":"unauthorized"}
   docker compose exec api wget -qO- http://127.0.0.1:8080/ready
   ```

4. Створіть облікові записи: `admin` підтверджує сервери, `viewer` лише
   переглядає. Без `--password` команда запитає пароль сама, і він не
   лишиться в історії оболонки:

   ```bash
   docker compose exec api node dist/cli/create-admin.js --username <ім'я> --role admin
   ```

5. Увімкніть щоденний backup бази (розділ нижче).

## Сертифікати

Dashboard працює лише в локальній мережі за адресою `https://<IP>`.
Публічний центр сертифікації для такої адреси не підходить, тому власний
кореневий сертифікат (`root.crt`) встановлюють на кожен сервер BRAVO і
кожен ПК, з якого відкривають dashboard. Без HTTPS не працює ні вхід, ні
агент: BRAVO-Toolkit приймає лише `https://`.

Кореневим сертифікатом можна підписати лише сертифікат вебсервера для
однієї адреси — тієї, з якою його створено. Тож навіть викрадений
`root.key` не дозволить видати себе за інший сайт. Сам ключ:

- не передавайте нікому й не копіюйте на Windows-машини — там потрібен
  тільки `root.crt`;
- у git він не потрапляє (`.gitignore`);
- збережіть копію `deploy/lan/ca/` у менеджері паролів: якщо її втратити,
  сертифікат доведеться замінити на всіх машинах.

Порт 443 обмежуйте в ланцюжку iptables `DOCKER-USER`: опубліковані Docker
порти не проходять через звичайні правила `ufw`.

### Встановити на Windows

Скопіюйте `deploy/lan/ca/root.crt` на машину й виконайте в PowerShell від
адміністратора:

```powershell
$crt = 'C:\Temp\root.crt'
(New-Object Security.Cryptography.X509Certificates.X509Certificate2 $crt).Thumbprint
# порівняйте з відбитком від create-ca.sh (без двокрапок), і лише тоді:
Import-Certificate -FilePath $crt -CertStoreLocation Cert:\LocalMachine\Root
```

`LocalMachine`, а не `CurrentUser`: планові завдання BRAVO працюють від
SYSTEM. Перевірка у Windows PowerShell 5.1:

```powershell
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
(Invoke-WebRequest -UseBasicParsing https://192.0.2.10/).StatusCode   # 200
```

Edge і Chrome користуються тим самим сховищем; Firefox — якщо увімкнено
`security.enterprise_roots.enabled`. Вбудований `curl.exe` вимагає
`--ssl-no-revoke`, бо списку відкликаних сертифікатів тут немає; на
агента це не впливає.

### Поновлення

- **Сертифікат сервера** (30 днів) і проміжний (90 днів) Caddy поновлює
  сам, без перезапуску. На Windows нічого робити не треба. Поновити
  негайно: `docker compose rm -sf tls`, потім
  `docker volume rm <проєкт>_caddy-data` (точна назва — у
  `docker volume ls`) і `docker compose up -d`.
- **Кореневий** діє 10 років. Строк:
  `openssl x509 -in deploy/lan/ca/root.crt -noout -enddate`.
- **Зміна IP-адреси або витік `root.key`** — потрібен новий кореневий
  сертифікат: перенесіть старий каталог `deploy/lan/ca` в інше місце,
  змініть `OPERATIONS_LAN_IP`, повторіть `create-ca.sh`, видаліть том
  `caddy-data`, як вище, і встановіть новий `root.crt` на всі машини.
  Старий видаліть: `Remove-Item Cert:\LocalMachine\Root\<відбиток>`.
  Після зміни адреси оновіть і `ApiBaseUrl` на серверах.

### Власний TLS-проксі замість Caddy

Якщо домен і проксі вже є, не вмикайте `docker-compose.lan.yml`: задайте
`TRUST_PROXY_HOPS=2` і спрямуйте проксі на `http://127.0.0.1:8082`. Він має
передавати незмінений `Host` і додавати адресу клієнта в
`X-Forwarded-For`. Порт `8082` закрийте від мережі: він без шифрування.

## Підключення сервера BRAVO

1. Встановіть `root.crt` (розділ вище).
2. У `BRAVO.local.config` на сервері:

   ```powershell
   'operationsReportingSettings.Enabled' = $true
   'operationsReportingSettings.ApiBaseUrl' = 'https://192.0.2.10'   # без /api
   'operationsReportingSettings.ProductType' = 'LIMS'                # або 'VETOFFICE'
   ```

3. Внесіть bootstrap-секрет через `BRAVO_CREDENTIALS_SETUP.ps1`
   (компонент `Operations`) для облікового запису планових завдань.
4. Після найближчого heartbeat (кожні 30 хв) сервер з'явиться в огляді як
   «очікує підтвердження». Звірте назву й код установи та натисніть
   «Підтвердити».
5. З наступним heartbeat агент сам забере ключ. Події, накопичені до
   підтвердження, надійдуть разом.

### Ключ сервера

Ключ створюється в ту мить, коли по нього приходить агент; у базі
лишається тільки хеш, тож ні база, ні її backup, ні dashboard ключа не
показують. Якщо відповідь загубилася, агент наступного разу отримає новий
ключ, а попередній перестане діяти. Після першого використання видачу
закрито. Не забраний за `ENROLLMENT_KEY_WINDOW_HOURS` (типово 24 год)
ключ сервер уже не отримає — в огляді з'явиться «Агент не забрав ключ
вчасно».

Запускати `BRAVO_OPERATIONS_HEARTBEAT.ps1` вручну не потрібно. Якщо
запускаєте — лише завданням планувальника або від того самого облікового
запису: Credential Manager у кожного запису свій, і ключ, який забрав
адміністратор, планові завдання не побачать. Тоді ключ треба перевидати.

На сторінці сервера адміністратор має дві дії:

- **Перевидати ключ** — старий ключ перестає діяти одразу, агент сам
  забирає новий (зазвичай протягом години). Потрібно, якщо ключ не
  забрано вчасно, втрачено або він міг витекти.
- **Відкликати** — сервер більше не може надсилати дані, доки
  адміністратор не натисне «Перевидати ключ». Бекапів на самому сервері
  це не зупиняє.

Не перевидавайте ключ серверу, який відкликали через злам: новий ключ
видається за claim, що зберігається на сервері, і його могли скопіювати.
Після очищення видаліть `BRAVO_OPERATIONS_SERVER_ID.json` і
`BRAVO_OPERATIONS_ENROLLMENT.json` з каталогу стану BRAVO — сервер
підключиться як новий. Так само підключають сервер, для якого dashboard
повідомив, що ключ забрати не вийде.

### Сервер робочого часу

Сервер, який щовечора вимикають, позначають у налаштуваннях Toolkit
профілем `working-hours`. Dashboard тоді не вважає вимкнення збоєм:

- мовчання до `WORKING_HOURS_OFFLINE_HOURS` (типово 80 год: вечір п'ятниці
  — ранок понеділка із запасом) — нейтральний стан «вимкнено, сервер
  робочого часу» без сповіщення в Discord; довше — звичайна тривога;
- поки сервер вимкнено, бекап вважається простроченим після
  `WORKING_HOURS_BACKUP_OVERDUE_HOURS` (типово 80 год);
- коли сервер увімкнено, діє звичайний поріг `BACKUP_OVERDUE_HOURS`, але
  не раніше ніж через 2 год після ввімкнення: пропущену копію BRAVO
  робить сам.

Підтверджуйте такий сервер і перевидавайте йому ключ, коли він увімкнений:
вікно `ENROLLMENT_KEY_WINDOW_HOURS` коротше за вихідні.

Свята, довші за 80 год, дадуть тривогу. Якщо це заважає, збільште обидва
пороги.

## Backup бази

```bash
mkdir -p backups && chmod 700 backups
F=operations-$(date -u +%Y-%m-%dT%H%M%SZ).sqlite3
docker compose exec -T api node dist/cli/backup.js --out /data/$F &&
  docker compose cp api:/data/$F backups/$F &&
  docker compose exec -T api rm /data/$F
```

API при цьому не зупиняють. Для щоденного запуску додайте ці команди в
cron і копіюйте `backups/` на інший хост. Чому не можна просто скопіювати
файл бази, скільки зберігати копії — [`backup-restore.md`](backup-restore.md).

## Оновлення

1. Зробіть backup бази **до** оновлення й переконайтеся, що файл у
   `backups/` не порожній. Міграції бази односторонні.
2. Запишіть поточну версію: `git rev-parse HEAD`.
3. Оновіть код і порівняйте `.env` з `.env.example`: нові змінні мають
   типові значення, але їх варто переглянути.

   ```bash
   git pull --ff-only
   export GIT_SHA=$(git rev-parse --short HEAD)
   docker compose up -d --build
   docker compose logs --tail 50 api
   docker compose exec api wget -qO- http://127.0.0.1:8080/ready
   ```

   Міграції виконуються під час старту. Якщо міграція не вдалася, API не
   запускається, а база лишається на попередньому кроці.

4. Увійдіть в dashboard і перевірте, що список серверів на місці. Поки API
   перезапускається, агенти складають події в локальну чергу й дошлють їх.

## Відкат

Стара версія навмисно не запускається з новішою схемою бази
(`Database schema version … is newer than supported`), тому разом із кодом
повертають і базу. Події, отримані після оновлення, буде втрачено.

```bash
docker compose stop api
git checkout <попередній commit>
docker compose build
docker compose run --rm --no-deps -T api sh -c \
  'cat > /data/restore.tmp && rm -f /data/operations.sqlite3-wal /data/operations.sqlite3-shm && mv /data/restore.tmp /data/operations.sqlite3' \
  < backups/<файл>
docker compose run --rm --no-deps api node -e \
  "console.log(require('better-sqlite3')('/data/operations.sqlite3').pragma('integrity_check'))"
docker compose up -d
```

Очікувана відповідь перевірки — `[ { integrity_check: 'ok' } ]`. Так само
відновлюють базу після збою, лише без `git checkout` і `build`.
