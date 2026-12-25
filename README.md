# BRAVO Монітор (BSYSTEM Operations)

Operations — модуль моніторингу флоту серверів BRAVO-Toolkit (резервне
копіювання, обслуговування LIMS/VetOffice, статус ключових служб) у складі
платформи BSYSTEM. Замінює ручний аналіз повідомлень у Discord на
централізований dashboard з історією подій.

## Статус

Версія v1, **standalone**: працює як окремий застосунок за власною
адресою, без реєстрації в Module Registry BSYSTEM-HUB і без SSO через
authentik — обидва ще не розгорнуті в продакшн. Автентифікація v1 —
локальні облікові записи (Etap 3); міграція на authentik OIDC SSO та
інтеграція з HUB заплановані окремим етапом після їхнього виходу в прод.
Офлайн-алертинг (Etap 4) сповіщає у вибрані месенджери (Discord, Telegram, Slack, Microsoft Teams, Viber) —
окремої нової інфраструктури сповіщень не додано.

## Структура репозиторію

```text
api/   — backend (Node.js + TypeScript), REST API прийому подій від
         агентів BRAVO-Toolkit, зберігання стану/історії, GET /health
ui/    — dashboard (React + TypeScript + Vite): login, overview
         (сервери, що потребують уваги, — першими, з поясненням;
         periodic polling, approve pending-серверів) і detail
         (поточний стан backup/maintenance/health, статус 3 служб,
         історія подій)
```

Монорепозиторій навмисно поєднує backend і frontend цього модуля
(окреме архітектурне рішення — один життєвий цикл на ранній стадії).

## Розробка

```bash
npm install
npm run typecheck
npm run build
npm test
```

Локальний запуск обох частин разом (наприклад, у Docker Desktop) —
`docker-compose.yml`: скопіюйте кореневий `.env.example` → `.env` й
задайте реальний `OPERATIONS_BOOTSTRAP_SECRET` — без нього `docker
compose up` одразу відмовиться стартувати (`variable is not set`,
навмисно: базовий compose-файл більше не має слабкого дефолту на цю
змінну). `COOKIE_SECURE` базовий `docker-compose.yml` не підставляє
взагалі — лишається production-безпечний дефолт `api/src/config.ts`
(`true`). Для локальної розробки по http без TLS скопіюйте
`docker-compose.override.yml.example` → `docker-compose.override.yml`
(лишається local-only, у `.gitignore`, docker compose підхоплює його
автоматично) — там `COOKIE_SECURE=false` і закоментований прямий
host-порт для API.

`docker compose up --build -d` піднімає `ui` на `127.0.0.1:8082` (лише з
цієї машини) — це єдина опублікована на хост адреса за замовчуванням: nginx (`ui`) проксіює
`/api/*` до `api`-сервіса напряму по внутрішній Docker-мережі
(`api:8080`), тож API в базовому `docker-compose.yml` не публікує порт
на хост. Прямий доступ до API з хоста (curl/Postman, в обхід nginx) —
через закоментовану секцію `ports` у
`docker-compose.override.yml.example`. Перший обліковий запис у щойно
піднятому контейнері створюється скомпільованим CLI (не `npm run`, якого
немає в production-образі): `docker compose exec api node
dist/cli/create-admin.js --username <ім'я> --role admin` (пароль команда
запитає). Зміна пароля, вимкнення й перелік записів —
[`docs/deployment.md`](docs/deployment.md#облікові-записи).

Окремо `api/` без Docker — `api/.env.example` → `.env`, потім
`npm run dev --workspace=api`. Перший обліковий запис створюється окремо
через `npm run create-admin --workspace=api`
(див. розділ "Автентифікація" нижче) — БД не має дефолтних облікових
записів.

## API

`GET /health` — liveness (контракт Module Registry, ТЗ §27): не звертається
до БД, відповідає `200`, поки живий сам процес; містить `revision`
(git SHA збірки з `GIT_SHA`, `"unknown"` якщо не задано білдом). `GET
/ready` — readiness: читає SQLite й не частіше ніж раз на хвилину
пробує запис; повертає `503`, якщо БД недоступна чи не приймає запис або
якщо перевірка зв'язку із серверами зупинилася; саме цей маршрут використовує `HEALTHCHECK` в
`api/Dockerfile`, а не `/health`.

Контракт — `api/docs/openapi.yaml`. Потік self-enrollment (Etap 1):

1. Агент генерує GUID, викликає `POST /api/v1/enroll` з
   `X-Bootstrap-Secret` і власним випадковим `X-Enrollment-Claim`
   (генерує й зберігає сам агент; API тримає лише хеш) → сервер отримує
   статус `pending`.
2. Адміністратор підтверджує сервер у dashboard (approve-кнопка на
   overview) або напряму `POST /api/v1/admin/servers/{id}/approve`
   (сесія з роллю `admin`).
3. Агент поллить `GET /api/v1/enroll/{id}` з ОБОМА заголовками —
   `X-Bootstrap-Secret` і `X-Enrollment-Claim` (той самий, що в
   кроці 1). API-ключ створюється в момент цього запиту, у базі лишається
   тільки хеш. Повторне опитування видає новий ключ і скасовує попередній,
   доки ключ не використано; після першого використання або після
   `ENROLLMENT_KEY_WINDOW_HOURS` видачу закрито до reissue.
4. Далі агент відправляє `POST /api/v1/events` і `POST /api/v1/heartbeat`
   з `X-Api-Key`.
5. Адміністратор може `POST /api/v1/admin/servers/{id}/revoke` (пending
   або approved → revoked, ключ одразу перестає працювати) або
   `POST /api/v1/admin/servers/{id}/reissue` (старий ключ одразу перестає
   діяти, агент забирає новий через `GET /enroll/{id}`; для revoked —
   контрольоване повернення). У dashboard — кнопки на сторінці сервера; обидва лише для ролі `admin`,
   пишуть аудит-рядок в `admin_actions`.

`GET /api/v1/admin/servers` і `GET /api/v1/admin/servers/{id}` (Etap 3) —
збагачені дані для dashboard:

- `isOnline` — від останнього сигналу (подія або heartbeat) минуло не
  більше `HEARTBEAT_EXPECTED_INTERVAL_MINUTES` × `HEARTBEAT_MISSED_THRESHOLD`;
- `connection` — `online`, `offline` або `off-hours`: сервер із профілем
  `working-hours` вимкнено не довше за `WORKING_HOURS_OFFLINE_HOURS`, тож
  тривоги й сповіщення немає;
- `last_backup_ok_at` і `backupOverdue` — час останнього успішного прогону
  архівації (повна копія, код 0 або 10) і чи минуло від нього понад
  `BACKUP_OVERDUE_HOURS`;
- `services` — останній відомий знімок служб і його час; зупинена служба
  потребує уваги, якщо її тип запуску (`startMode`) не `Disabled`; невідомий
  стан служби — попередження;
- `latestByCategory` — останній стан `backup`, `bazaSync`, `maintenance`,
  `health`. Агент надсилає синхронізацію BAZA теж як `category=backup`;
  API розділяє їх полем `events.stream`, щоб успішна синхронізація не
  приховувала провалений нічний бекап.

Огляд також попереджає, коли сервер на зв'язку, а перевірка стану старша
за 26 год чи обслуговування — за 50 год (для `working-hours` — 80 год), і
позначає застарілий знімок служб. Синхронізацію BAZA так не перевіряють: її
можна вимкнути.

Історія подій зберігається
90 днів (`EVENT_RETENTION_DAYS`), старіші видаляються фоновою задачею.

## Автентифікація (Etap 3)

Адмін-маршрути (`/api/v1/admin/*`, `/api/v1/auth/me`,
`/api/v1/auth/logout`) вимагають сесії локального облікового запису —
`httpOnly`-cookie `ops_session`, видається `POST /api/v1/auth/login`.
Роль (`admin` | `viewer`) — окреме поле від джерела автентифікації, щоб
пізніше мігрувати на authentik OIDC без переписування RBAC-перевірок;
`viewer` бачить overview/detail, `admin` додатково може підтверджувати
pending-сервери.

Self-registration відсутня навмисно. Перший (і будь-який наступний)
обліковий запис створюється CLI:

```bash
npm run create-admin --workspace=api -- --username <ім'я> [--role admin|viewer]
```

Пароль команда запитає. Далі запис обслуговує `manage-user`:
`set-password <ім'я>`, `disable <ім'я>`, `list`; перші дві завершують сесії
запису.

Пароль зберігається як `scrypt`-хеш (`node:crypto`, без зовнішніх
залежностей). Сесія живе `SESSION_TTL_HOURS` (дефолт 24) і завжди
`Secure`-cookie, якщо явно не вимкнено `COOKIE_SECURE=false` (лише для
локальної розробки по http).

## Офлайн-алертинг (Etap 4)

Фонова перевірка (`OFFLINE_CHECK_INTERVAL_MINUTES`, дефолт 5 хв) обчислює
`isOnline` для кожного `approved`-сервера тим самим правилом, що й
overview/detail (`HEARTBEAT_EXPECTED_INTERVAL_MINUTES` ×
`HEARTBEAT_MISSED_THRESHOLD`), і надсилає повідомлення у ввімкнені месенджери при переході сервера
офлайн і при відновленні. Адреси каналів задають у `.env`, а вмикає їх
адміністратор на сторінці «Сповіщення» (`docs/deployment.md`). Таблиця `offline_alerts` — дедуп-мітки
поточного офлайн-епізоду, окремо для кожного каналу: без них кожен тик
повторно сповіщав би про вже відомий сервер. Мітка змінюється лише після
успішної відправки, тож збій одного месенджера повторить наступний тик, а
решта дубля не отримає. Якщо база не приймає запис, нічого не
надсилається: мітка не збереглася б, і повідомлення повторювалося б. Час
останньої перевірки лежить у тій самій таблиці службовим рядком
`monitor-check`: після довгого простою за ним видно, що серверам треба
40 хв (розпочате очікування — рядок `monitor-settling`), аби озватися, перш ніж оголошувати їх офлайн. Стан доставки каналів
API тримає в пам'яті. Якщо жодного каналу не задано, сповіщення
вимкнено, це не помилка запуску. `pending`-сервери
(ще не підтверджені) ніколи не алертяться.

Сервер робочого часу (`serverProfile: working-hours`) вважається офлайн
лише після `WORKING_HOURS_OFFLINE_HOURS` мовчання.

## Сумісність із BRAVO-Toolkit

Сервери й dashboard оновлюються не одночасно, тому діють правила:

1. **Першим оновлюється dashboard**, потім Toolkit на серверах.
2. У `/api/v1` поля лише **додаються**, і кожне нове — необов'язкове.
   Перейменувати, видалити, зробити обов'язковим чи змінити зміст поля або
   коду відповіді можна тільки в `/api/v2`, поки `/api/v1` ще працює.
3. Якщо Toolkit усе-таки новіший, подія не губиться: невідома `category`
   приймається (`202`) і показується як «Нерозпізнана подія», невідомі
   поля й довідкові значення ігноруються. Відповідь `400` агент вважає
   остаточною, тому вона лишається тільки для зіпсованих запитів.

Еталонні запити кожної версії Toolkit лежать в `api/src/fixtures/` і
перевіряються тестом `compatibility.test.ts`. Файли випущеної версії не
змінюють — для нової додають новий каталог.

## Розгортання й оновлення

`docs/deployment.md` — перше розгортання, підключення сервера BRAVO,
оновлення з попереднім backup бази й відкат.

## Пілотний ролаут (Etap 5)

План — `docs/ETAP5_PILOT_ROLLOUT_PLAN.md`: розгортання Operations API
на production-хості, пілот на 1 сервері найнижчого ризику, контрольована
перевірка heartbeat/events/офлайн-алертингу, критерії успіху перед
розширенням на решту флоту.

## CI та безпека репозиторію

`.github/workflows/ci.yml` (`main`-push і кожен PR): typecheck/build/test
для `api` і `ui`, лінтинг `api/docs/openapi.yaml`, `npm audit` +
gitleaks secret-scanning, і реальний наскрізний `docker compose`-прогін
(build обох образів, fail-closed перевірка без
`OPERATIONS_BOOTSTRAP_SECRET`, login → `/auth/me` → `/admin/servers` →
logout), відновлення бази з копії (`docker-restore`) і TLS-проксі
локальної мережі (`docker-lan`). Обов'язкові для merge у `main` перші пʼять
job'ів — гілка захищена
(`docs/REPOSITORY_GOVERNANCE.md` — деталі й спосіб змінити/перевірити).
`SECURITY.md` — як повідомити про вразливість.

## Плани

Не входить до 1.0, заплановано на наступну версію:

- результати навчального відновлення (drill);
- події відновлення даних;
- позначка «відомий стан» для проблеми, про яку адміністратор уже знає;
- прийом даних з інтернету через окремий публічний вхід, інтерфейс лише в
  локальній мережі.

## Пов'язані джерела

- Технічне завдання платформи BSYSTEM (Operations, §3.7) — визначає
  предметну область модуля.
- `bsystem-hub` — портал платформи, майбутня точка інтеграції (deep-link,
  Module Registry) після виходу в продакшн.
- BRAVO-Toolkit (`modules/BRAVO.Notifications`) — джерело подій
  (Archive/BazaSync, Maintenance, Health), які цей модуль приймає від
  агента на кожному сервері.
