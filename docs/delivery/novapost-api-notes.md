# API Nova Post для Молдови: нотатки (N0)

Дата: 2026-12-11. Рішення: В28, план `docs/delivery/novapost-plan.md`.
Джерело — офіційний портал інтеграції **https://api-portal.novapost.com/** (GitBook з вбудованими OpenAPI-схемами).
Це міжнародний API Nova Post (`api.novapost.com`), не `api.novaposhta.ua` v2.0 української Нової пошти:
методи, ідентифікатори й формати відрізняються, приклади з мережі для v2.0 не підходять.

Позначки: **[док]** — підтверджено документацією (посилання поруч); **[перевірено]** — перевірено живим
запитом до прод-API робочим ключем 2026-12-11 (лише GET); **[перевірити]** — ще не підтверджено.

## 0. Результати живої перевірки (2026-12-11, прод, лише читання)

| Що | Результат |
|---|---|
| Авторизація | `200 { jwt }`, JWT діє рівно 60 хв (`exp − iat`) |
| Заголовок | `Authorization: <jwt>` **без** `Bearer` → 200; з `Bearer` → 401 |
| `/settlements` без фільтра | пошук глобальний (`Balti` → Ірландія, США, Канада…) — фільтр країни обов'язковий |
| `/settlements?countryCodes[]=MD` | **працює** (лише великими літерами; `md` → 422 `validation.country_code`). Enum у документації хибний |
| Пошук назвою | `Chisinau`, `Chișinău` і кирилицею `Кишинев` знаходять `Chișinău` (id 175133) — клієнт може вводити російською |
| `/divisions` у Кишиневі | 262 пункти: `Postomat` 232, `PostBranch` 28, `CargoBranch` 2, `PUDO` 0 |
| Номер відділення | формат `2015/2186` (індекс/номер), `name` на зразок `Poștomat nr.2186  Chișinău` (буває подвійний пробіл) |
| `Accept-language: ru` у `/divisions` | 200, але назви румунською (мова ігнорується) |
| Трекінг `SHMD7952188063` | 200, коди `1 → 4 → 5 → 6 → 5 → 101 → 9`; **9 = «Livrat» (доставлено)** |
| Мова `code_name` у трекінгу | без заголовка — англійською; `ro` — румунською; `uk` — українською; **`ru` — порожній рядок** |
| `GET /shipments/tracking` (повний) | `currentStatus { statusCode, status, statusDate, scheduledDate, closingDate, deliveryType, recipientName, … }` — містить ПІБ отримувача |
| Неіснуючий номер | 404 `{ "errors": { "errorMessage": "not_found" } }` |
| Заголовки ліміту | `x-ratelimit-*` у відповідях немає |

**Наслідки для задач:**
- N3: без `Bearer`; змінна ключа — `NOVA_POST_API_KEY` (так названа в `.env`), адреса — `NOVA_POST_API_URL`
  з типовим значенням `https://api.novapost.com/v.1.0`.
- N4: завжди `countryCodes[]=MD`; кирилиця в пошуку працює; назви пунктів — нормалізувати пробіли.
- N8: брати `GET /shipments/tracking/history` (без персональних даних); назву статусу показувати зі
  словника за кодом (`en`/`ru`/`ro`), бо російської в API немає; запасний варіант — `code_name` румунською.
  Повний трекінг дає очікувану дату доставки (`scheduledDate`), але й ПІБ отримувача — його не зберігати й не логувати.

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
  «Bearer token». **[перевірено]**: приймається лише без `Bearer`.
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
  (`cz, de, en, … ro, sk, uk`), `MD` у ньому немає; заголовка `Accept-language` у методу немає.
  **[перевірено]**: `countryCodes[]=MD` працює, enum у документації хибний.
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

## 4. Відправлення (N10)

### 4.1. Перевірено в sandbox (2026-12-11, тестовий ключ, `api-stage.novapost.com`)

Тіло `POST /shipments` у документації не описане; нижче — що прийняв sandbox для відправлення MD→MD.
Усі створені тестові відправлення видалено.

- Обов'язкові: `payerType` (`Sender` | `Recipient`), `sender`, `recipient`, `parcels[]` з `rowNumber`.
  Учасник: `name`, `phone` (E.164, `+373…`), `countryCode: 'MD'`, `settlementId` і один з `divisionId` /
  `divisionNumber` / `addressParts` / `address`. Кур'єр: `addressParts { city, street, building, flat, postCode }`.
- Місце: `cargoCategory: 'parcel'`, `parcelDescription`, `insuranceCost` (> 0, MDL), `actualWeight` (г),
  `length`/`width`/`height` (мм) — **габарити обов'язкові** (422 без них). Поштомат приймає лише одне місце
  (`validation.condition.incorrect_number_of_parcels_for_the_recipient_division`).
- Відповідь **201** `{ id, number: 'SHMD…', scheduledDeliveryDate, status: 'ReadyToShip', cost, parcelsAmount,
  services[], parcels[] }`; `cost` — у MDL, разом з сумою накладеного платежу.
- Накладений платіж: `services: [{ serviceCode: 'COD', shipmentParcelRowNumber: null, amount, contractNumber: null,
  payerType: 'Recipient', additionalParameters: { cod: { cash: { amount, currencyCode: 'MDL', commissionPayer,
  firstName, lastName, phone, taxPayerId, email }, card: null, bankAccount: null } } }]`. Дані в `cash` — того,
  хто отримує гроші (магазин); `phone` лише цифрами без `+` (`37369123456`), `taxPayerId` — IDNP.
  Без `cod` — `validation.incorrect_amount`. Невідомі `serviceCode` API мовчки ігнорує.
- Фірма-відправник (2026-12-14): поля учасника `companyName`, `companyTin` (IDNO). Фірму API шукає за
  `companyTin` серед своїх клієнтів: невідомий код — 422 `{ company: 'not_found' }`; `companyName` без коду
  ігнорується, і відправник записується як `Private person`, а `name` стає контактною особою.
- `DELETE /shipments/{id}` → 200 `{ deletedAt }`; повторно — 422 `shipment_was_deleted`; за номером
  (`SHMD…`) замість `id` — 404 `shipment_not_found`. Помилки — `{ errors: { <поле>: <текст англійською> } }`,
  напр. `{ errorMessage: "Division with id '…' not found" }`.
- Тестовий ключ у проді не приймається (`422 Vip not found in Ukraine`); робочий — навпаки, лише прод.

### 4.2. З документації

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
- Внутрішні відправлення Молдови: справжній номер з кабінету `SHMD7952188063` (від власника, Q19) —
  той самий шаблон, префікс `SHMD`.
- **Для N7:** нормалізація (обрізати пробіли, верхній регістр) і перевірка `^[A-Z]{4}\d{10}$`.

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
| Тіло `POST /test-api-keys` | не потрібно: власник отримав тестовий ключ (2026-12-11) | — |
| Кінцеві коди статусів, крім `9` (підтверджено живим запитом) | менеджер Nova Post | N8 (кеш) |
| Ліміт запитів на хвилину, номерів у трекінгу | менеджер Nova Post | N8, N11 |

Закрито власником 2026-12-11: формат ТТН (Q19, `SHMD…`), категорії пунктів (Q17: усі, крім `Postomat`,
як «Відділення»), мова (Q18: `ro`). Перевірки «в sandbox» робляться прод-ключем лише методами читання (Q20).
