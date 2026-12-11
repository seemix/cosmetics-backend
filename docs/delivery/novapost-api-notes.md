# API Nova Post для Молдови: нотатки (N0)

Дата: 2026-12-11. Рішення: В28, план `docs/delivery/novapost-plan.md`.
Джерело — офіційний портал інтеграції **https://api-portal.novapost.com/** (GitBook з вбудованими OpenAPI-схемами).
Це міжнародний API Nova Post (`api.novapost.com`), не `api.novaposhta.ua` v2.0 української Нової пошти:
методи, ідентифікатори й формати відрізняються, приклади з мережі для v2.0 не підходять.

Позначки: **[док]** — підтверджено документацією (посилання поруч); **[перевірити]** — у документації
суперечливо або неповно, перевіряється в sandbox або в менеджера Nova Post до коду, що на цьому спирається.

---

## 1. Середовища

| Середовище | Базовий URL | Джерело |
|---|---|---|
| Прод | `https://api.novapost.com/v.1.0/` | [док] [JWT](https://api-portal.novapost.com/novaposhta-docs/integration-guide/how-to-generate-a-jwt-token.md) |
| Sandbox | `https://api-stage.novapost.com/v.1.0/` | [док] [Testing](https://api-portal.novapost.com/novaposhta-docs/integration-guide/testing.md) |

- Прод-ключ видає менеджер Nova Post. [док]
- Тестовий ключ: `POST /test-api-keys` у sandbox з номером телефону, зареєстрованим у клієнтському порталі
  `https://my.novapost.com/`; у проді маршруту немає. Тіло запиту в документації не описане. [перевірити]
- Sandbox не надсилає справжніх вебхуків про зміну статусу. [док] [Webhooks](https://api-portal.novapost.com/methods/methods/webhooks/event-types-and-tracking-status-codes.md)

## 2. Автентифікація

- `GET /clients/authorization?apiKey={apiKey}` → `200 { "jwt": "..." }`; помилки 401, 422, 503. [док] [Authorization](https://api-portal.novapost.com/methods/methods/authorization.md)
- Ключ: від 32 до 40 символів. [док] [API errors](https://api-portal.novapost.com/methods/methods/api-errors.md)
- JWT діє ~1 годину; після цього запитати новий, довше не зберігати. [док]
- Заголовок: сторінка JWT пише `Authorization: {jwt}` без `Bearer`, а текст помилки 401 згадує
  «Bearer token». **[перевірити]** у sandbox, який варіант приймається.
- 422 «Jwt creation is not allowed, api key status is …» — ключ не в статусі `ACTIVE`. [док]

**Для N3:** кешувати JWT у пам'яті процесу з запасом (оновлювати за ~5 хв до години або при 401
«Expired token» — один повтор з новим токеном). Ключ передається в query, тож URL запиту авторизації
не логувати.

## 3. Довідники

### 3.1. Населені пункти

- `GET /settlements` — параметри `textSearch`, `countryCodes[]`, `limit` (за замовч. 15), `page`. [док] [Dictionaries](https://api-portal.novapost.com/methods/methods/dictionaries.md)
- Поля відповіді: `id` (ціле), `name`, `country { name, code }`, `region { id, name, parent }`,
  `latitude`, `longitude`, `postCode1`, `postCode2`, `alternativeNames`, `externalId`,
  `prohibitedIssuance`, `prohibitedSending`; пагінація `current_page`, `last_page`, `per_page`, `total`, `items`. [док]
- **Проблема:** enum `countryCodes[]` у схемі `/settlements` — мовні коди в нижньому регістрі
  (`cz, de, en, … ro, sk, uk`), `MD` у ньому немає; заголовка `Accept-language` у методу немає. **[перевірити]**
  чи працює `countryCodes[]=MD`. Якщо ні — фільтрувати відповідь на сервері за `country.code === 'MD'`.
- Офлайн-довідник: `GET /dictionary/settlements/versions?countryCode=MD` (enum `UA`, `MD`),
  `Accept-language`: `en`, `ro`, `uk`; відповідь — версія й посилання на файли. [док]

### 3.2. Відділення й поштомати

- `GET /divisions` — параметри: `countryCodes[]` (є `MD`), `settlementIds[]`, `divisionCategories[]`
  (`Postomat`, `PostBranch`, `CargoBranch`, `PUDO`), `statuses[]` (за замовч. лише `Working`),
  `prohibitedSending`, `prohibitedIssuance`, `latitude`, `longitude`, `limit` (15), `page`;
  заголовок `Accept-language` (є `ro`, `en`, `uk`; **`ru` немає**). [док]
- Поля: `id`, `name`, `shortName`, `number`, `address`, `fullAddress { settlement, street, building, zipcode, … }`,
  `settlement { id, name, region }`, `divisionCategory`, `status`, `workSchedule`, `latitude`, `longitude`,
  `maxWeightPlaceRecipient` (г), `maxLengthPlaceRecipient` (мм), `maxCostPlace`, `externalId`,
  специфічні для Молдови `logisticsCode`, `attributes.printFormDeliveryRegion`. [док]
- `externalId` може змінити зміст (чекліст на порталі) — **не використовувати як ключ**, лише `id`. [док]
- Офлайн-довідник: `GET /dictionary/divisions` — маніфест із `.json.gz`, оновлюється раз на добу. [док]

### 3.3. Мови

- Російської в довідниках немає (`/divisions`: `ro`, `en`, `uk`; `/settlements` без вибору мови). [док]
- **Наслідок для В28:** назви міст і відділень зберігаються й показуються румунською для обох локалей сайту.

## 4. Відправлення (для довідки; створення через API відкладено — N10)

- `POST /shipments` (статус при створенні лише `ReadyToShip`), `PUT /shipments/{id}` (лише `ReadyToShip`
  і до друку етикетки), `DELETE /shipments/{id}`. [док] [Shipments](https://api-portal.novapost.com/methods/methods/shipments.md)
- Отримувач/відправник: `phone` у E.164, `countryCode`, `settlementId`, `divisionId`, `divisionCategory`,
  `address`/`addressParts`; місця: вага в грамах, габарити в мм. [док]
- Окремої сторінки для внутрішніх відправлень Молдови (MD→MD) немає: розділ створення описує Україну,
  Європу й транскордонні. [док] [Create shipments](https://api-portal.novapost.com/methods/methods/shipments/create-shipments.md)

## 5. Трекінг

- Простий: `GET /shipments/tracking/history?numbers[]=…` (один або масив; `extended=1`) →
  `items[] { id, number, history_tracking[] { code, code_name, country_code, settlement, date }, related_numbers }`. [док] [Tracking](https://api-portal.novapost.com/methods/methods/shipments/tracking-shipment.md)
- Повний: `GET /shipments/tracking` (`numbers[]`, `ids[]`, `countryCode`, `withUndeliveryReason`, …) →
  `currentStatus[] { statusCode, status, statusDate, … }` та деталі. [док]
- Логіку будувати на числових `code`/`statusCode`, не на текстових назвах. [док]
- Максимум номерів у запиті не вказаний. [перевірити]
- Чи працює трекінг без ключа (як у v2.0) — не вказано; вважаємо, що потрібен JWT.

### 5.1. Коди статусів (з документації)

1 готове до відправки · 2 видалене · 4 прийняте до відправки · 5 відправлене з відділення відправника ·
6 прибуло в місто отримувача · 7 прибуло у відділення · 8 прибуло в поштомат · 9 закрите ·
10 закрите, переказ відправнику надіслано · 11 закрите, відправник отримав переказ ·
13/16 транзитний сортувальний центр · 70 додано в маніфест · 99 доставка в поштомат неможлива ·
101 передано кур'єру · 102 повернення · 103 відмова · 104 переадресація · 105 утилізація ·
107 у пункті видачі · 110 тимчасове зберігання · 111 невдала спроба доставки · 112 доставку перенесено ·
113/141/144 строк зберігання минув · 123 чекає інформації від отримувача · 138 затримка через неточні дані
отримувача · 149 на зберіганні · 155 передано на утилізацію · 999 не визначено; решта — митні (30–31, 80–81,
114–121, 130–135, 197–199), для Молдови всередині країни не очікуються.

**Кінцеві статуси документація не позначає.** Робочий список для N8 до підтвердження менеджером Nova Post:
`2, 9, 10, 11, 105, 155` (видалене, закрите, утилізоване). Повернення (102) кінцевим не вважається:
після нього йде окреме відправлення. Список — одна константа в коді. [перевірити]

### 5.2. Вебхуки

Є підписка на події (`Received`, `Returned`, `Deleted`, `InCityRecipient`, `AwaitingOnDivision`, …),
секрет у заголовку, повтори з `x-np-attempt`. Ендпоінти підписки не вивчались. Альтернатива автооновленню
за розкладом (N11, відкладено). [док] [Webhooks](https://api-portal.novapost.com/methods/methods/webhooks/event-types-and-tracking-status-codes.md)

## 6. Номер відправлення (ТТН)

- У схемі `number` — шаблон `^[A-Z]{4}\d{10}$` (4 латинські літери + 10 цифр, напр. `SHPL5795674539`). [док] [Shipments](https://api-portal.novapost.com/methods/methods/shipments.md)
- Чи такий самий формат і який префікс у внутрішніх відправлень Молдови — **не задокументовано**. [перевірити]
- **Для N7:** не жорсткий шаблон, а нормалізація (обрізати пробіли, верхній регістр) і перевірка
  `^[A-Z0-9]{8,20}$`. Звузити, коли буде приклад справжнього номера з кабінету Nova Post.

## 7. Помилки й ліміти

- Тіло помилки: `{ "errors": { "<поле>": "<код>" } }`, напр. `"number": "validation.document_number_format"`. [док] [API errors](https://api-portal.novapost.com/methods/methods/api-errors.md)
- Коди: 400, 401 («Invalid token», «Expired token»), 403, 404, 405, 422, **429 «Too Many Attempts»** (ліміт
  на хвилину, число не вказане, `Retry-After` не згадано), 502 («timeout error»). [док]
- **Для N3:** повтор лише на мережеву помилку й 502/503 (один раз); 401 «Expired token» — новий JWT і один
  повтор; 429 — без повтору, помилка нагору (N4 віддає 502 і не кешує).

---

## Не підтверджено (зібрати до N3/N7)

| Що | Як дізнатися | Блокує |
|---|---|---|
| Префікс `Bearer` у `Authorization` | запит у sandbox | N3 |
| Тіло `POST /test-api-keys` | менеджер Nova Post або sandbox | N3 (тести вручну) |
| `countryCodes[]=MD` для `/settlements` | запит у sandbox | N4 |
| Формат ТТН внутрішніх відправлень Молдови | приклад номера з кабінету | N7 (звуження перевірки) |
| Кінцеві коди статусів | менеджер Nova Post | N8 (кеш) |
| Ліміт запитів на хвилину, номерів у трекінгу | менеджер Nova Post | N8, N11 |
| Які категорії відділень показувати клієнту (`PostBranch`, `CargoBranch`, `PUDO`) | власник (Q17) | N4, N1 |
