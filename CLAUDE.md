# bsystem-operations: пам'ятка для роботи з кодом

Моніторинг флоту серверів BRAVO-Toolkit. Агенти на серверах надсилають події й
heartbeat в API, dashboard показує стан. Опис системи, API та автентифікації:
[README.md](README.md). Тут лише команди й обмеження, які легко порушити.

## Структура

- `api/`: Node 22, TypeScript (strict, ESM), Express 4, zod 4, SQLite через `better-sqlite3`.
- `ui/`: React 19, Vite. nginx у контейнері `ui` проксіює `/api/*` до `api`.
- `api/docs/openapi.yaml`: контракт API.
- npm workspaces з одним `package-lock.json` у корені.

## Команди (з кореня)

```bash
npm ci
npm run typecheck
npm run build
npm test
npx vitest run src/routes/enroll.test.ts   # один файл: з каталогу api/ або ui/
npx --yes @redocly/cli@1 lint              # після змін в openapi.yaml
```

ESLint у репозиторії немає. CI додатково виконує `npm audit`, gitleaks і
наскрізний прогін через Docker Compose (`docker-e2e`).

## Контракт з агентами

`/api/v1/enroll`, `/api/v1/events` і `/api/v1/heartbeat` викликають агенти, вже
встановлені на серверах.

- Не роби необов'язкове поле обов'язковим і не звужуй enum чи межі значень: старий агент почне отримувати 400. Нові поля додавай як `.optional()`.
- Змінюєш `api/src/schemas.ts`: онови `api/docs/openapi.yaml`. Для enrollment їх звіряє `openapiEnrollParity.test.ts`, решту звір вручну.
- Ті самі схеми повторює `ekucher/bravo-support-dashboard` у `src/shared/schemas.ts`. У PR вкажи, що зміну треба перенести й туди.
- Повторний `POST /events` з тим самим `eventId` приймається без дубліката.

## База даних

- Схему змінюй лише новим кроком у кінці `MIGRATIONS` (`api/src/migrations.ts`) з наступним номером версії. Уже випущені кроки не редагуй: на робочих БД вони не виконаються вдруге.
- До міграції додай тест у `migrations.test.ts`, зокрема на оновлення старої БД.
- Резервне копіювання й відновлення: `docs/backup-restore.md`.

## Конфігурація і безпека

- Змінні середовища читає лише `api/src/config.ts`. Нову змінну додай також у `.env.example` або `api/.env.example`: це перевіряє `envDocsParity.test.ts`. Якщо вона потрібна в контейнері, додай її і в `docker-compose.yml`.
- `OPERATIONS_BOOTSTRAP_SECRET` не має дефолту навмисно. Не додавай його і не вимикай `COOKIE_SECURE` у базовому `docker-compose.yml`; для локальної роботи є `docker-compose.override.yml.example`.
- API не публікує порт на хост: єдиний вхід через `ui` на `:8082`.
- Middleware автентифікації підключай до кожного маршруту окремо, а не через `router.use()`: роутери мають спільний префікс `/api/v1`.
- Не коміть секрети, навіть тестові: gitleaks перевіряє всю історію. У CI генеруй їх під час запуску.

## Git

- `main` захищена: зміни лише через PR, усі п'ять job'ів CI мають бути зелені, гілка має бути актуальною відносно `main`. Деталі: `docs/REPOSITORY_GOVERNANCE.md`.
