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
   | `TRUST_PROXY_HOPS` | `2`, бо перед `ui` стоїть TLS-проксі |
   | `ENROLLMENT_KEY_TTL_MINUTES` | див. «Вікно видачі ключа» нижче |

   Решта має робочі типові значення; пояснення — у самому `.env.example`.

2. Налаштуйте TLS-проксі (nginx, Caddy тощо) на `http://127.0.0.1:8082`.
   Без HTTPS не працює ні вхід (cookie `Secure`), ні агент: BRAVO-Toolkit
   приймає лише `https://`. Проксі має передавати незмінений `Host` і
   додавати адресу клієнта в `X-Forwarded-For`. Порт `8082` закрийте
   фаєрволом від решти мережі: він без шифрування.

3. Запустіть і перевірте:

   ```bash
   export GIT_SHA=$(git rev-parse --short HEAD)
   docker compose up -d --build
   docker compose ps          # обидва сервіси healthy
   docker compose exec api wget -qO- http://127.0.0.1:8080/ready
   ```

4. Створіть облікові записи: `admin` підтверджує сервери, `viewer` лише
   переглядає. Без `--password` команда запитає пароль сама, і він не
   лишиться в історії оболонки:

   ```bash
   docker compose exec api node dist/cli/create-admin.js --username <ім'я> --role admin
   ```

5. Увімкніть щоденний backup бази (розділ нижче).

## Підключення сервера BRAVO

1. У `BRAVO.local.config` на сервері:

   ```powershell
   'operationsReportingSettings.Enabled' = $true
   'operationsReportingSettings.ApiBaseUrl' = 'https://operations.example'   # без /api
   'operationsReportingSettings.ProductType' = 'LIMS'                        # або 'VETOFFICE'
   ```

2. Внесіть bootstrap-секрет через `BRAVO_CREDENTIALS_SETUP.ps1`
   (компонент `Operations`) для облікового запису планових завдань.
3. Після найближчого планового завдання (перевірка стану — кожні 240 хв)
   сервер з'явиться в огляді як «очікує підтвердження». Звірте назву й код
   установи та натисніть «Підтвердити».
4. Після наступного завдання зникне позначка «чекаємо на перший сигнал
   агента». Події, накопичені до підтвердження, надійдуть разом.

### Вікно видачі ключа

Після підтвердження API-ключ можна забрати протягом
`ENROLLMENT_KEY_TTL_MINUTES`. Окремого завдання для зв'язку з dashboard у
BRAVO-Toolkit 5.3 немає, тож агент приходить по ключ лише з наступною
подією, до 240 хв пізніше:

- `5` (типово) — ключ устигне забрати лише запуск
  `BRAVO_OPERATIONS_HEARTBEAT.ps1` одразу після підтвердження, і саме від
  облікового запису планових завдань (SYSTEM): Credential Manager у кожного
  облікового запису свій, ключ адміністратора завдання не побачать;
- `300` — ключ забере найближча перевірка стану без дій на сервері. Ціна:
  відкритий текст ключа лежить у базі (і в її backup) до 5 годин. Прочитати
  його через API однаково можна лише з claim саме цього сервера.

Якщо вікно минуло, сервер лишається «чекаємо на перший сигнал», а в його
журналі є запис про потрібний reissue. Кнопки в dashboard для цього ще
немає — перевидайте ключ запитом (id сервера — у відповіді
`/api/v1/admin/servers`):

```bash
BASE=https://operations.example
read -rp 'Логін: ' U; read -rsp 'Пароль: ' P; echo
jq -n --arg u "$U" --arg p "$P" '{username:$u,password:$p}' |
  curl -fsS -c cookies.txt -H 'Content-Type: application/json' -d @- $BASE/api/v1/auth/login
curl -fsS -b cookies.txt $BASE/api/v1/admin/servers | jq -r '.servers[] | "\(.id) \(.hostname)"'
curl -fsS -b cookies.txt -X POST $BASE/api/v1/admin/servers/<id>/reissue -o /dev/null
rm cookies.txt; unset P
```

Старий ключ перестає діяти одразу, новий агент забере сам. Виняток —
сервер, який відкликали (revoke): його claim стерто, тож новий ключ із
відповіді `reissue` вносять на сервері вручну в Credential Manager
(`BRAVO_OPERATIONS_API_KEY`).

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
