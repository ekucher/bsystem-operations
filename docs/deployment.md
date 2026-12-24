# Розгортання й оновлення BSYSTEM Operations

Команди — для Linux-хоста з Docker Compose, з кореня репозиторію, від
користувача з групи `docker`. Каталоги з ключем і копіями доступні лише
root, тому команди для них наведено з `sudo`.

## Перше розгортання

1. Створіть `.env` і закрийте до нього доступ:

   ```bash
   cp .env.example .env && chmod 600 .env
   openssl rand -hex 32   # значення для OPERATIONS_BOOTSTRAP_SECRET
   nano .env
   ```

   Обов'язково задайте в `.env`:

   | Змінна | Значення |
   |---|---|
   | `OPERATIONS_BOOTSTRAP_SECRET` | випадковий секрет із команди вище; `change-me` і значення, коротше за 32 символи, API не прийме |
   | `COMPOSE_FILE` | `docker-compose.yml:docker-compose.lan.yml` — вмикає TLS-проксі |
   | `OPERATIONS_LAN_IP` | статична IPv4-адреса цієї машини, наприклад `192.0.2.10` |

   Решта має робочі типові значення; пояснення — у самому `.env.example`.

2. Створіть центр сертифікації (один раз; потрібен `openssl`):

   ```bash
   sudo sh deploy/lan/create-ca.sh 192.0.2.0/24
   # або ще й з внутрішнім DNS-ім'ям (тоді задайте OPERATIONS_LAN_DNS у .env):
   sudo sh deploy/lan/create-ca.sh 192.0.2.0/24 operations.example.internal
   ```

   Перший параметр — підмережа, у якій стоїть dashboard: у її межах адресу
   можна змінити без нового сертифіката на серверах.

   Запишіть відбиток (`sha1 Fingerprint`), який виведе команда. Саме через
   `sudo`: ключ `deploy/lan/ca/root.key` має належати root, інакше
   контейнер його не прочитає. Докладніше — розділ «Сертифікати».

3. Запустіть і перевірте:

   ```bash
   export GIT_SHA=$(git rev-parse --short HEAD)
   docker compose up -d --build
   docker compose ps          # api, ui, tls працюють; назовні лише 443
   sudo curl --cacert deploy/lan/ca/root.crt https://192.0.2.10/api/v1/auth/me   # {"error":"unauthorized"}
   docker compose exec api wget -qO- http://127.0.0.1:8080/ready
   ```

4. Створіть облікові записи: `admin` підтверджує сервери, `viewer` лише
   переглядає. Пароль команда запитає сама (двічі):

   ```bash
   docker compose exec api node dist/cli/create-admin.js --username <ім'я> --role admin
   ```

5. Увімкніть щоденний backup бази (розділ нижче).

## Облікові записи

```bash
docker compose exec api node dist/cli/create-admin.js --username <ім'я> --role viewer
docker compose exec api node dist/cli/manage-user.js list
docker compose exec api node dist/cli/manage-user.js set-password <ім'я>   # пароль запитає
docker compose exec api node dist/cli/manage-user.js disable <ім'я>
```

`set-password` і `disable` одразу завершують усі сесії цього запису.
Останнього активного адміністратора вимкнути не можна.

## Сертифікати

Dashboard працює лише в локальній мережі: `https://<IP>` або внутрішнє
DNS-ім'я.
Публічний центр сертифікації для такої адреси не підходить, тому власний
кореневий сертифікат (`root.crt`) встановлюють на кожен сервер BRAVO і
кожен ПК, з якого відкривають dashboard. Без HTTPS не працює ні вхід, ні
агент: BRAVO-Toolkit приймає лише `https://`.

Кореневим сертифікатом можна підписати лише сертифікат вебсервера для
підмережі та імені, з якими його створено. Тож викрадений `root.key` не
дозволить видати себе за сайт в інтернеті, але дозволить — за будь-яку
адресу цієї підмережі. Тому сам ключ:

- не передавайте нікому й не копіюйте на Windows-машини — там потрібен
  тільки `root.crt`;
- у git він не потрапляє (`.gitignore`);
- збережіть копію `deploy/lan/ca/` у менеджері паролів: якщо її втратити,
  сертифікат доведеться замінити на всіх машинах.

Порт 443 обмежуйте в ланцюжку iptables `DOCKER-USER`: опубліковані Docker
порти не проходять через звичайні правила `ufw`.

### Встановити на Windows

Каталог `deploy/lan/ca` доступний лише root, тому для копіювання спершу
зробіть копію сертифіката (це не секрет) у домашньому каталозі:

```bash
sudo cat deploy/lan/ca/root.crt > ~/root.crt
```

Перенесіть `root.crt` на машину й виконайте в PowerShell від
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
  `sudo openssl x509 -in deploy/lan/ca/root.crt -noout -enddate`.
- **Зміна IP-адреси в тій самій підмережі** — змініть `OPERATIONS_LAN_IP`,
  виконайте `docker compose up -d` і оновіть `ApiBaseUrl` на серверах.
  Якщо в `ApiBaseUrl` стоїть DNS-ім'я, досить змінити запис у DNS.
- **Інша підмережа чи ім'я або витік `root.key`** — потрібен новий
  кореневий сертифікат: перенесіть старий каталог `deploy/lan/ca` в інше
  місце (`sudo mv deploy/lan/ca /root/operations-ca.old`), повторіть `create-ca.sh`, видаліть том `caddy-data`, як вище, і
  встановіть новий `root.crt` на всі машини. Старий видаліть:
  `Remove-Item Cert:\LocalMachine\Root\<відбиток>`.

### Власний TLS-проксі замість Caddy

Якщо домен і проксі вже є, не вмикайте `docker-compose.lan.yml`: задайте
`TRUST_PROXY_HOPS=2` і спрямуйте проксі на `http://127.0.0.1:8082`. Він має
передавати незмінений `Host` і додавати адресу клієнта в
`X-Forwarded-For`. Порт `8082` без шифрування, тому відкритий лише для самої
машини: проксі має працювати на ній же. Не дозволяйте проксі писати в
журнал заголовки `X-Api-Key`, `X-Bootstrap-Secret` і
`X-Enrollment-Claim`.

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
Після очищення замініть `OPERATIONS_BOOTSTRAP_SECRET` і видаліть `BRAVO_OPERATIONS_SERVER_ID.json` і
`BRAVO_OPERATIONS_ENROLLMENT.json` з каталогу стану BRAVO — сервер
підключиться як новий. Так само підключають сервер, для якого dashboard
повідомив, що ключ забрати не вийде.

### Сервер робочого часу

Сервер, який щовечора вимикають, позначають у налаштуваннях Toolkit
профілем `working-hours`. Dashboard тоді не вважає вимкнення збоєм:

- мовчання до `WORKING_HOURS_OFFLINE_HOURS` (типово 80 год: вечір п'ятниці
  — ранок понеділка із запасом) — нейтральний стан «вимкнено, сервер
  робочого часу» без сповіщення; довше — звичайна тривога;
- поки сервер вимкнено, бекап вважається простроченим після
  `WORKING_HOURS_BACKUP_OVERDUE_HOURS` (типово 80 год);
- коли сервер увімкнено, діє звичайний поріг `BACKUP_OVERDUE_HOURS`, а
  перші 2 год після ввімкнення — ще довший: пропущену копію BRAVO робить
  сам.

Підтверджуйте такий сервер і перевидавайте йому ключ, коли він увімкнений:
вікно `ENROLLMENT_KEY_WINDOW_HOURS` коротше за вихідні.

Свята, довші за 80 год, дадуть тривогу. Якщо це заважає, збільште обидва
пороги.

Одночасно може чекати підтвердження не більше 100 серверів; якщо в огляді
раптом багато незнайомих заявок, bootstrap-секрет витік: замініть його й
відкличте зайві.

## Сповіщення

Dashboard повідомляє, коли сервер перестав виходити на зв'язок і коли
з'явився знову. Доступні Discord, Telegram, Slack, Microsoft Teams і
Viber, один чи кілька одночасно.

1. Впишіть у `.env` значення для потрібних месенджерів:

   | Месенджер | Змінна | Де взяти |
   |---|---|---|
   | Discord | `DISCORD_ALERTS_WEBHOOK_URL` | Налаштування каналу → «Інтеграції» → «Вебхуки» |
   | Telegram | `TELEGRAM_BOT_TOKEN` | Створіть бота в `@BotFather` (`/newbot`) |
   | | `TELEGRAM_CHAT_ID` | Додайте бота в групу чи канал і впишіть ідентифікатор чату (у груп він від'ємний) або `@ім'я` публічного каналу |
   | Slack | `SLACK_ALERTS_WEBHOOK_URL` | Застосунок Slack → «Incoming Webhooks» |
   | Microsoft Teams | `TEAMS_ALERTS_WEBHOOK_URL` | «Workflows» у каналі → шаблон для запитів вебхука Teams |
   | Viber | `VIBER_AUTH_TOKEN` | Канал Viber → інформація про канал → «Developer Tools» (бачить лише суперадміністратор) |

   У Telegram бот не може написати першим: в особистому чаті спершу
   надішліть йому `/start`, а в канал додайте його адміністратором.

2. Застосуйте зміни: `docker compose up -d`. Для Viber потрібен ще один
   крок, описаний нижче.
3. Увійдіть як адміністратор, відкрийте «Сповіщення», вимкніть зайві
   канали й натисніть «Надіслати перевірне» біля решти.

Заданий канал увімкнено одразу. Адреси й токен dashboard не показує й у
базі не зберігає. Машині потрібен вихідний HTTPS до серверів месенджера.
Teams підтверджує лише прийняття запиту, тому перевірте, що повідомлення
справді з'явилося в каналі.

Це сповіщення самого dashboard. Куди пише BRAVO-Toolkit на сервері,
задають окремо, у налаштуваннях Toolkit.

### Viber: реєстрація каналу

Viber дозволяє писати в канал лише після реєстрації публічної
HTTPS-адреси з офіційним сертифікатом. Вона має відповідати кодом 200 на
POST-запит. Dashboard у локальній мережі такої адреси не має, тож
вкажіть будь-яку свою, наприклад сторінку на сайті установи:

```bash
docker compose exec api node dist/cli/viber-setup.js https://www.example.com/viber
```

Viber перевіряє адресу під час реєстрації. Повідомлень dashboard на неї
не надсилає, а Viber не сповіщає її про дописи, зроблені через API.
Повторіть команду, якщо перевірне повідомлення відхилено з кодом 10.

Боти Viber не підтримуються: з 2024 року їх створюють лише на комерційних
умовах.

## Backup бази

Копію робить `deploy/backup.sh`: база через вбудований інструмент SQLite з
перевіркою цілісності, `.env` і `deploy/lan/ca/`. API при цьому не
зупиняється.

```bash
sudo sh deploy/backup.sh /srv/backups/operations
```

Щоденний запуск — `sudo crontab -e`:

```cron
15 2 * * * cd /opt/bsystem-operations && KEEP_DAYS=30 sh deploy/backup.sh /srv/backups/operations || logger -p user.err 'operations: копія не вдалася'
```

Копії старші за `KEEP_DAYS` діб видаляються лише після успішної нової.
У копії є секрети, тому права — `600`, і на інший хост її передавайте
тільки захищеним каналом. Копія на тому самому диску від його відмови не
захищає. Відновлення — [`backup-restore.md`](backup-restore.md#відновлення).

## Перевірка доступності

`https://<IP>/ready` відповідає `200`, коли працюють проксі, API і база.
Про власну недоступність dashboard не сповістить, тому перевіряйте його з
іншої машини локальної мережі, одним рядком cron:

```cron
*/5 * * * * curl -fsS --max-time 10 --cacert /etc/ssl/operations-root.crt https://192.0.2.10/ready >/dev/null || curl -fsS -H 'Content-Type: application/json' -d '{"content":"BSYSTEM Operations не відповідає"}' "$(cat /root/.operations-webhook)"
```

`operations-root.crt` — копія `root.crt` (як її отримати — розділ
«Встановити на Windows»; на машині перевірки покладіть її в `/etc/ssl/`), `/root/.operations-webhook` —
файл з адресою вебхука Discord (права `600`).

## Оновлення

1. Зробіть копію **до** оновлення: `sudo sh deploy/backup.sh`. Міграції
   бази односторонні.
2. Запишіть поточний commit: `git rev-parse HEAD`.
3. Оновіть код і порівняйте `.env` з `.env.example`: нові змінні мають
   типові значення, але їх варто переглянути.

   ```bash
   git switch main   # після відновлення чи відкату репозиторій стоїть на commit
   git pull --ff-only
   export GIT_SHA=$(git rev-parse --short HEAD)
   docker compose up -d --build --force-recreate
   docker compose logs --tail 50 api
   docker compose exec api wget -qO- http://127.0.0.1:8080/ready
   ```

   `--force-recreate` потрібен, щоб TLS-проксі перечитав `Caddyfile`: про
   зміну самого файлу Compose не знає й лишив би старі налаштування.

   Міграції виконуються під час старту. Якщо міграція не вдалася, API не
   запускається, а база лишається на попередньому кроці.

4. Увійдіть в dashboard і перевірте, що список серверів на місці. Поки API
   перезапускається, агенти складають події в локальну чергу й дошлють їх.

## Відкат

Образи мають тег версії (`docker image ls 'bsystem-operations-*'`), тож
попередній не перезбирають — він лишився на диску. Не запускайте
`docker image prune -a`, доки не переконалися в новій версії.

```bash
git checkout <попередній commit>
docker compose up -d --no-build --force-recreate
docker compose logs --tail 20 api
```

Тег береться з `docker-compose.yml` того commit; інший можна задати
змінною `OPERATIONS_VERSION`. Кожен випуск мусить мати нову версію, інакше
збірка перезапише попередній образ.

Після `git checkout` репозиторій стоїть на конкретному commit, а не на
гілці, тому наступне оновлення починайте з `git switch main`.

Якщо в журналі `Database schema version … is newer than supported`, нова
версія вже змінила схему бази, і стара навмисно з нею не запускається.
Тоді відновіть базу з копії, зробленої перед оновленням
([`backup-restore.md`](backup-restore.md#відновлення)). Події, отримані
після оновлення, буде втрачено.

Базові образи закріплено за digest: випадкова збірка не підтягне іншого
вмісту. Оновлюйте їх свідомо, разом із випуском:
`docker buildx imagetools inspect node:22-alpine` покаже поточний digest
для `FROM` у `api/Dockerfile` та `ui/Dockerfile` і для Caddy в
`docker-compose.lan.yml`.
