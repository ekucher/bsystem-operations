# API монітора 1.1

Відповіді для екрана 1.1. Типи: `api/src/monitorViews.ts`. Запити: `api/src/schemas.ts`, `api/docs/openapi.yaml`.
Усі дані беруться з подій, які BRAVO-Toolkit 5.2/5.3 уже надсилає. Назви, коди й телефони в прикладах вигадані.

## Загальні правила

- Адреси починаються з `/api/v1`. Читають `admin` і `viewer`; змінює лише `admin` з того самого Origin (інакше 403). Кожна зміна потрапляє до `admin_actions`. На порту для закладів цих маршрутів немає.
- Час — ISO у UTC. Час у готових текстах (`text`) уже київський.
- **Ніч** — дата початку прогону мінус 12 годин: прогони о 23:00 25.12, о 02:00 і о 09:00 26.12 належать до ночі `2026-12-25`. Дату бере з `generationId`, без нього — з часу події за Києвом.
- **Остання ніч** (`latest`) змінюється на нову о 22:00 за Києвом. Без результату вона `pending` до 08:00 ранку, далі `nodata`. Прогін, що почався між полуднем і 22:00, уже належить новій ночі: картка показує його одразу, а огляд — від 22:00; попередня ніч лишається зі своїм результатом.
- **Період**: `?days=30` або `?from=2026-12-01&to=2026-12-25`, обидві дати включно, від 1 до 400 ночей. Без параметрів — лише остання ніч. `to`, пізніше за `latest`, вкорочується.
- Ночі зберігаються 400 днів, події й етапи — 90. `detailsFrom` — найдавніша ніч, для якої ще є подробиці; для давніших показати «немає подробиць».
- Помилки: `{"error": "invalid_request" | "not_found" | ..., "details"?: ...}`.
- `null` означає «невідомо». Ні `null`, ні `unknown`, ні `nodata` не показувати як успіх.

## Огляд: `GET /admin/servers`

Поля 1.0 без змін. До кожного сервера додано:

```json
{
  "id": "6f0c0d1e-0000-4000-8000-000000000001",
  "institution_code": "90000001", "institution_name": "Лабораторія «Приклад 1»", "hostname": "DEMO-SRV-01",
  "group": "action",
  "since": "new",
  "attention": [
    { "key": "offsite:sftp", "level": "critical", "text": "Копія лише на сервері: SFTP її не прийняв", "at": "2026-12-25T21:58:00.000Z" },
    { "key": "maintenance:last", "level": "warning", "text": "Обслуговування: Обробка trace і логів: попередження", "at": "2026-12-25T23:24:00.000Z" }
  ],
  "acknowledgement": {
    "kind": "work", "by": "olena", "at": "2026-12-26T06:40:00.000Z", "until": "2026-12-27T06:00:00.000Z", "note": "Чекаємо на SFTP",
    "problemKeys": ["offsite:sftp"], "active": true, "closedAt": null, "inactiveReason": null, "newProblemKeys": []
  },
  "copies": {
    "localOkAt": "2026-12-25T21:58:00.000Z", "fresh": true,
    "sftp": { "state": "failed", "at": "2026-12-24T21:55:00.000Z" },
    "smb": { "state": "off", "at": null },
    "localOnly": false,
    "parts": { "published": 3, "enabled": 3 }
  },
  "failedNightsInRow": 0,
  "maintenance": { "outcome": "warning", "startedAt": "2026-12-25T23:00:00.000Z", "finishedAt": "2026-12-25T23:24:00.000Z", "durationMs": 1440000 },
  "contact": { "name": "Контактна особа 1", "role": "адміністратор лабораторії", "phone": "+380 00 000 00 01", "hours": "будні, 09:00–17:00", "note": null, "updatedAt": "2026-12-20T08:00:00.000Z", "updatedBy": "admin" },
  "tags": [{ "id": "0d9c0000-0000-4000-8000-000000000001", "name": "Північ", "color": 0 }],
  "passport": null
}
```

До відповіді додано `tags` (усі теги) і `summary`:

```json
{
  "summary": {
    "total": 12, "fresh": 9, "pending": 1, "inWork": 1,
    "groups": { "action": 5, "review": 3, "ok": 5, "revoked": 0 },
    "since": { "new": 1, "ongoing": 4, "resolved": 2 },
    "commonCauses": [{ "key": "offsite:sftp", "title": "SFTP не прийняв копії", "total": 11, "serverIds": ["…"], "groupedServerIds": ["…"] }],
    "silent": null,
    "lastSignalAt": "2026-12-26T06:58:00.000Z",
    "versions": [{ "version": "5.3.0", "servers": 9, "notFresh": 1 }, { "version": null, "servers": 1, "notFresh": 1 }]
  },
  "tags": [{ "id": "…", "name": "Північ", "color": 0, "institutions": 4 }]
}
```

| Поле | Значення |
|---|---|
| `summary.total`, `fresh` | «Свіжа копія є на `fresh` із `total`»; лише підтверджені сервери. Завжди на зараз, від періоду не залежить |
| `group` | `action` — є критична причина; `review` — лише попередження або чекає підтвердження; `ok`; `revoked` |
| `since` | проти стану 24 години тому: `new` (з'явилася критична проблема, якої тоді не було, навіть якщо інші тривають), `ongoing`, `resolved` (критичного вже немає) або `null` |
| `copies.fresh` | перевірена локальна копія не старша за поріг, і останній прогін не завершився збоєм створення. Збій SFTP свіжості не скасовує. `backupOverdue` — поле 1.0: воно рахує й копії, яких SFTP не прийняв, як відсутні; екрану 1.1 потрібне `fresh` |
| `copies.localOnly` | напис «Копія лише на цьому сервері»: SFTP і мережеву папку вимкнено. Не проблема, на `group` не впливає |
| `copies.sftp.state`, `smb.state` | з останнього зрозумілого прогону, а не з найкращого за ніч |
| `copies.sftp.at` | коли туди востаннє передано копію. Позначка «передано» має залежати від віку цього часу |
| `maintenance` | останнє обслуговування, крім пропущених запусків: `outcome` (`ok`, `warning`, `error`), початок, кінець, тривалість. `null` — подій обслуговування немає; `startedAt` і `durationMs` = `null`, коли тривалості в події немає |
| `acknowledgement.active` | `false`, коли минув строк, з'явилася нова критична проблема або проблем уже немає. Сервер лишається у своїй групі, `fresh` не змінюється. Причина в `inactiveReason`: `expired`, `new_problem`, `resolved` |
| `acknowledgement.closedAt` | коли зникли всі взяті в роботу проблеми. Закрита позначка не оживає: якщо проблема повернулася, `inactiveReason` лишається `resolved`, а ключ є в `newProblemKeys`. Якщо зникла лише частина, справа триває, але повернення зниклої — вже нова проблема |
| `commonCauses` | однакова проблема щонайменше на 3 серверах і 20 % тих, хто міг її мати. Згортати в картку лише `groupedServerIds`; решта мають ще інші критичні проблеми |
| `silent` | `{silent, total}`, коли мовчать щонайменше 3 і 80 % цілодобових серверів: «спершу перевірте мережу монітора» |

Ключі `attention`: `pending`, `offline`, `first-signal`, `key:waiting`, `key:expired`, `backup:first`, `backup:overdue`, `backup:failed:<причина>`, `backup:<причина>`, `backup:last`, `backup:unrecognized`, `offsite:sftp`, `offsite:smb`, `parts:less`, `service:<ім'я>`, `maintenance:<причина>`, `maintenance:last`, `health:<причина>`, `health:last`, `baza:<причина>`, `baza:last`, `stale:health`, `stale:maintenance`.

- `<причина>` — етап, компонент із кодом причини або `код <N>`; чисел і часу з тексту в ній немає, тож між ночами ключ сталий. На кожну причину — окремий запис, тому записів із префіксом `backup:failed:`, `maintenance:` тощо може бути кілька. `…:last` — попередження або помилка без названої причини.
- `backup:first` — жодної локальної копії ще не було: спершу `warning`, після порога прострочення `critical` (замість `backup:overdue`). Такий сервер не буває в `ok`.
- `backup:unrecognized` — прийшов звіт про копіювання, якого монітор не розуміє. Стан копії лишається за попереднім зрозумілим прогоном.
- Відоме обмеження: ключ беруть з однієї події. Якщо про один збій прийде спершу подія без причини й коду завершення (`backup:failed:last`), а потім підсумкова з кодом (`backup:failed:код 40`), це два різні ключі: взята в роботу справа закриється, а проблема стане новою. Перевірені BRAVO-Toolkit 5.2 і 5.3 такої пари зі станом копії не надсилають.
- Нові ключі можливі: показувати `text`, а не розбирати ключ. Якщо друге місце копію прийняло, текст це каже: «SFTP не прийняв копію, у мережевій папці вона є».

## Ночі парку: `GET /admin/fleet/nights?days=30`

```json
{
  "from": "2026-11-26", "to": "2026-12-25", "latest": "2026-12-25", "granularity": "night", "detailsFrom": "2026-09-27",
  "stages": {
    "backup": {
      "total": 11,
      "counts": { "ok": 7, "warning": 1, "error": 2, "none": 1, "off": 1 },
      "servers": { "ok": ["…"], "warning": ["…"], "error": ["…"], "none": ["…"], "off": ["…"] }
    },
    "offsite": {}, "maintenance": {}, "health": {}
  },
  "columns": [{ "from": "2026-12-25", "to": "2026-12-25", "total": 12, "counts": { "full": 8, "local": 1, "partial": 1, "failed": 1, "nodata": 1, "wait": 0 } }],
  "servers": [{ "serverId": "…", "cells": "OOOWOL", "results": { "backup": "ok", "offsite": "error", "maintenance": "ok", "health": "ok" } }]
}
```

- `stages` — чотири смуги. Результат сервера за період — найгірший із його ночей, від найгіршого: `error`, `none`, `warning`, `ok`. Очікувана ніч без результату дає `none`, навіть якщо інші вдалися або були з попередженням; ніч, якої ще чекають, не рахується. Для сервера робочого часу окремі порожні ночі звичайні: `none` — коли в періоді 7 чи більше очікуваних ночей поспіль порожні або коли результату немає вже 4 ночі до кінця періоду (зокрема раніше за його початок: вибрана одна ніч тиші не ховає); інакше без результату — `off`. `off` («не очікується») до `total` не входить. Сервер, якому копіювання поза сервер вимкнено, у `offsite` не входить зовсім (`results.offsite` = `null`).
- `cells` — один знак на стовпчик, у порядку `columns`:

| Знак | Стан | Клас у `counts` |
|---|---|---|
| `O` | повна | `full` |
| `W` | повна з попередженням | `full` |
| `L` | лише на сервері | `local` |
| `P` | неповна | `partial` |
| `F` | помилка | `failed` |
| `N` | немає даних | `nodata` |
| `.` | ще немає результату | `wait` |
| `-` | сервера ще не було (не рахується) | — |

- Понад 90 ночей `granularity` = `week`: стовпчик — тиждень від понеділка, крайні можуть бути коротшими. Тоді `counts` і `total` рахують ночі серверів («повних 1010 із 1050»), а знак — найгіршу ніч тижня, від найгіршої: `F`, `P`, `N`, `L`, `W`, `O`, `.`, `-`. Для сервера робочого часу порожня ніч у знаку теж `N`, хоча в `results` окремі такі ночі не рахуються.
- «Натиснута ніч» — це період з однієї ночі: `?from=2026-12-24&to=2026-12-24`.

## Картка сервера

`GET /admin/servers/{id}` — поля 1.0, усередині `server` ті самі поля, що в огляді, а також:

```json
{
  "lastBackup": {
    "eventId": 9001, "outcome": "local_only", "startedAt": "2026-12-25T21:00:00.000Z", "finishedAt": "2026-12-25T21:58:00.000Z", "durationMs": 3480000,
    "generationId": "20261225_230000", "published": 3, "enabled": 3, "sftp": "failed", "smb": "off",
    "reasons": ["SFTP: резервні копії: немає з'єднання"],
    "stages": [
      { "name": "Архівація MODEL", "status": "ok", "details": null, "durationMs": 1500 },
      { "name": "SFTP: резервні копії", "status": "error", "details": "немає з'єднання", "durationMs": 900 }
    ]
  },
  "lastAttempt": null,
  "lastMaintenance": { "eventId": 9002, "outcome": "error", "startedAt": "2026-12-25T23:00:00.000Z", "finishedAt": "2026-12-25T23:30:00.000Z", "durationMs": 1800000, "reasons": ["Реставрація моделі: mdrepair завершився з кодом 2"], "stages": [] },
  "lastMaintenanceOk": { "eventId": 8800, "outcome": "ok", "startedAt": null, "finishedAt": "2026-12-24T23:25:00.000Z", "durationMs": null, "reasons": [], "stages": [] },
  "nights": [],
  "latestNight": "2026-12-25",
  "passport": null,
  "events": [], "eventsNext": "2026-12-20T21:58:00.000Z_8123"
}
```

- `lastBackup` — остання перевірена локальна копія (`ok`, `warning`, `local_only`). `lastAttempt` — пізніший прогін, що повної копії не дав; `null`, якщо такого не було.
- `lastMaintenanceOk` — останнє обслуговування без помилки; збігається з `lastMaintenance`, якщо те вдалося.
- `stages: null` — подробиць уже немає (подію видалено). Стан етапу `unknown` — слово, якого монітор не знає.
- `nights` — останні 30 ночей (див. нижче). `events` — 100 останніх подій у вигляді 1.0; далі `GET /admin/servers/{id}/events?before=<eventsNext>`.
- `passport` поки завжди `null`: диски, Windows, IP, конфігурація, план розкладу й межі бази надійдуть із новим BRAVO-Toolkit.

### `GET /admin/servers/{id}/nights?days=30`

`{"from", "to", "latest", "detailsFrom", "nights": [...]}`, від давньої до новішої, без пропусків від дня підключення:

```json
{
  "night": "2026-12-25", "state": "local_only", "startedAt": "2026-12-25T21:00:00.000Z", "finishedAt": "2026-12-25T21:58:00.000Z", "durationMs": 3480000,
  "generationId": "20261225_230000", "published": 3, "enabled": 3, "attempts": 2, "reason": "SFTP: резервні копії: немає з'єднання",
  "sftp": "failed", "smb": "off", "maintenance": "error", "maintenanceDurationMs": 1800000, "health": "ok"
}
```

За кількох прогонів лишається найкращий, `attempts` — скільки їх було. Прогін, пропущений через зайняте блокування (код 20), копії не дає: до 08:00 це `pending`, далі `nodata` (`N` у `cells`), обидва з `reason`. Якщо підсумок ночі порахувати не вдалося, вона теж `nodata`, доки її не буде перераховано (до 50 ночей щохвилини). Ночі, події яких уже видалено, не перераховуються й лишаються, як були. `maintenanceDurationMs` = `null` — тривалість невідома. Пропущене обслуговування не змінює ані `maintenance`, ані `lastMaintenance`.

### `GET /admin/servers/{id}/events` і `GET /admin/events`

`?kind=backup|baza|maintenance|health|other&result=all|bad&limit=50&before=<next>` і, за потреби, період. Без періоду — усі збережені події.
Події всіх серверів мають ще `q` (назва закладу, код, ім'я сервера), `tags=<id>,<id>`, `mode=any|all`, `untagged=1`.

```json
{
  "events": [{
    "id": 9001, "serverId": "…", "at": "2026-12-25T21:58:00.000Z", "receivedAt": "2026-12-25T21:58:02.000Z", "kind": "backup", "category": "backup", "severity": "ERROR",
    "message": "Копія 20261225_230000: повна, прогін ЧАСТКОВО (опубліковано 3 з 3, код завершення 50)",
    "reasons": ["SFTP: резервні копії: немає з'єднання"], "stages": [], "details": { "exitCode": 50 }
  }],
  "next": "2026-12-25T21:58:00.000Z_9001"
}
```

`stages` у `details` не повторюється. Пошуку в тексті подій немає: він блокував би API. Подій «зв'язок зник / відновився» теж немає, бо вони не зберігаються.

### `GET /admin/servers/{id}/services?days=7`

```json
{
  "from": "2026-12-19T10:00:00.000Z", "to": "2026-12-26T07:00:00.000Z",
  "services": [{
    "name": "exchangAPI", "state": "stopped", "startMode": "Automatic", "reportedAt": "2026-12-26T04:00:00.000Z",
    "since": "2026-12-26T00:00:00.000Z", "knownFrom": "2026-09-27T04:00:00.000Z",
    "spans": [
      { "from": "2026-12-19T10:00:00.000Z", "to": "2026-12-26T00:00:00.000Z", "state": "running" },
      { "from": "2026-12-26T00:00:00.000Z", "to": "2026-12-26T07:00:00.000Z", "state": "stopped" }
    ]
  }],
  "maintenance": [{ "from": "2026-12-25T23:00:00.000Z", "to": "2026-12-25T23:30:00.000Z" }]
}
```

Стан відомий лише на час перевірок (кілька разів на добу), тому момент зміни приблизний. Понад 26 годин без перевірки — `unknown`. `disabled` — вимкнено навмисно. `maintenance` — прогони, під час яких BRAVO зупиняв служби: зупинка всередині них очікувана.

### `GET /admin/servers/{id}/runs?days=7`

```json
{
  "from": "2026-12-19T10:00:00.000Z", "to": "2026-12-26T07:00:00.000Z", "plan": null, "lastHeartbeatAt": "2026-12-26T06:58:00.000Z",
  "runs": [{ "eventId": 9001, "task": "ARCHIV", "startedAt": "2026-12-25T21:00:00.000Z", "finishedAt": "2026-12-25T21:58:00.000Z", "durationMs": 3480000, "result": "error", "text": "SFTP: резервні копії: немає з'єднання" }]
}
```

`runs` — від найновішого до найдавнішого за `finishedAt`. `task`: `ARCHIV`, `SyncBAZA`, `MAINTENANCE`, `HEALTH`; `result`: `ok`, `warning`, `error`, `skipped` (уже працював інший екземпляр). План, запізнення й пропуски невідомі, доки немає паспорта. Для подій без тривалості `startedAt` = `null`.

### `GET /admin/servers/{id}/history` і `POST /admin/servers/{id}/notes`

```json
{
  "entries": [
    { "at": "2026-12-25T21:58:00.000Z", "kind": "problem_ended", "by": null, "text": "Копія знову повна" },
    { "at": "2026-12-23T10:00:00.000Z", "kind": "note", "by": "olena", "text": "Замінили диск із копіями" },
    { "at": "2026-12-22T21:03:00.000Z", "kind": "problem_started", "by": null, "text": "Почалося: архів не пройшов перевірку цілісності" }
  ],
  "pastCase": { "from": "2026-10-14", "to": "2026-10-15", "nights": 2, "reason": "архів не пройшов перевірку цілісності", "note": "Замінили кабель" }
}
```

`POST …/notes` приймає `{"text": "Замінили диск"}` (до 1000 знаків), відповідає 201 і доданим записом.

### `PUT` і `DELETE /admin/servers/{id}/acknowledgement`

```json
{ "kind": "work", "problemKeys": ["offsite:sftp"], "until": "2026-12-27T06:00:00.000Z", "note": "Чекаємо на SFTP" }
```

- `problemKeys` — критичні ключі, які людина бачила на екрані (не з новішої відповіді): інакше проблема, що з'явилася тим часом, лишилася б непоміченою. Для `work` потрібен хоч один.
- `work` — до 14 днів, `planned` — до 7. Планові роботи терплять `offline`, `backup:overdue` і `backup:first`; будь-яка інша нова критична проблема позначку зупиняє.
- Відповідь — `acknowledgement`. `DELETE` — 204, також коли позначки вже немає. 409 `not_approved` — сервер не підтверджено. 400 `invalid_until` (з `maxDays`) — строк минув або задовгий; 400 `problem_keys_required`.

### `POST /admin/servers/{id}/parts-accepted`

Без тіла. Менша кількість частин стає нормою, `parts:less` зникає, доки їх не стане ще менше. 409 `no_backup` — повної копії ще не було.

### `GET /admin/servers/{id}/recovery`

```json
{
  "server": { "id": "…", "hostname": "DEMO-SRV-01", "institutionCode": "90000001", "institutionName": "Лабораторія «Приклад 1»", "productType": "LIMS" },
  "copies": [{ "generationId": "20261225_230000", "dataAt": "2026-12-25T21:00:00.000Z", "finishedAt": "2026-12-25T21:58:00.000Z", "published": 3, "enabled": 3, "sftp": "failed", "smb": "off" }],
  "lastFailedRun": null,
  "baza": [{ "component": "BAZA_APP", "localAt": "2026-12-25T21:58:00.000Z", "sftpAt": "2026-12-24T17:00:00.000Z" }],
  "contact": null
}
```

`copies` — до чотирьох останніх повних копій, найновіша перша; порожній перелік означає «повної копії в даних монітора немає». Дані повертаються на `dataAt`. Це звіти сервера: чи файл досі є, монітор не знає, тому перший крок — `-ListGenerations`. Команду `InPlace` не показувати.

## Заклад і теги

- `GET /admin/institutions/{code}` → `{"code", "name", "contact", "tags": [...], "servers": [...]}`; сервери — у вигляді огляду. Код в адресі кодувати через `encodeURIComponent`.
- `PUT /admin/institutions/{code}` ← `{"name"?: "…", "contact"?: {"name", "phone", "role"?, "hours"?, "note"?} | null}`. Поле, якого немає, не змінюється; `contact` замінюється цілком. Відповідь `{"code", "name", "contact", "tags"}`. У журналі дій — лише факт зміни контакту, без імені й телефону.
- `PUT /admin/institutions/{code}/tags` ← `{"names": ["Північ", "Договір 2026"]}` — повний перелік, до 10; нові теги створюються. Відповідь `{"tags": [...]}`.
- `GET /admin/tags` → `{"tags": [{"id", "name", "color", "institutions"}]}`.
- `PUT /admin/tags/{id}` ← `{"name"?, "color"?}`; 409 `{"error": "tag_exists", "tagId": "…"}` — така назва вже є (запропонувати об'єднання).
- `POST /admin/tags/{id}/merge` ← `{"into": "<id>"}` → тег, що лишився. `DELETE /admin/tags/{id}` → 204.

Назва тегу — до 24 знаків, без урахування регістру: «Північ» і «північ» — один тег. `color` — номер 0–5.

## Для розробника API

- Міграція 18 одностороння: щоб повернути попередню версію, потрібна копія бази, зроблена до оновлення.
- Навантаження (тимчасова база, 150 серверів, 200 тис. подій, 400 ночей): у каталозі `api` запустити `npx tsx scripts/monitor-load.ts`. Межа — 300 мс на запит.
