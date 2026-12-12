# Доставка Nova Post: контракт для фронтенду (В28, N12)

Дата: 2026-12-11. Описано за фактичним кодом бекенду (задачі N1–N9 у `docs/delivery/novapost-plan.md`).
Значення в прикладах узяті з тестів `tests/int`; `<…>` — те, що генерує сервер.

**Коротко:** фронтенд перейшов на новий формат (F3), тож старий формат `shippingAddress` у
`POST /api/orders/create` (`name`, `city`, `address` без способу доставки) прибрано: такий запит отримує 400
`INVALID_SHIPPING_ADDRESS`. Бекенд з цією зміною можна викочувати лише після фронтенду з F3.

| Метод | Шлях | Хто | Для чого | Задача фронтенду |
|---|---|---|---|---|
| GET | `/api/addresses` | авторизований | список своїх адрес | F1 |
| POST / PATCH / DELETE | `/api/addresses[/:id]` | авторизований | створити, змінити, видалити адресу | F1 |
| GET | `/api/addresses/default` | авторизований | предзаповнення checkout | F3 |
| GET | `/api/novapost/settlements?q=` | усі | пошук населеного пункту | F2 |
| GET | `/api/novapost/divisions?settlementRef=&type=&q=` | усі | відділення й поштомати | F2 |
| POST | `/api/orders/create` | усі | замовлення з адресою | F3 |
| GET | `/api/orders/my` | авторизований | історія замовлень з ТТН і статусом | F4 |
| POST | `/api/orders/:id/shipment/refresh` | власник замовлення | оновити статус доставки | F5 |

Помилки власних ендпоінтів не мають єдиної форми, тож орієнтуйтеся на HTTP-статус і `code` (де він є),
а тексти показуйте свої. `message` / `error` у них англійською.

---

## 0. Вибір способу доставки (Q21)

Checkout пропонує вибір у два кроки:

1. **Спосіб доставки** (`deliveryMethod`):
   - `novapost` — «Nova Post»: далі крок 2 і адреса (розділи 1, 5Б);
   - `other` — «Інший спосіб (узгоджується з менеджером)»: лише отримувач і телефон,
     деталі покупець може написати в `comment`, менеджер зв'яжеться сам. Формат — розділ 5В.
2. **Тип доставки Nova Post** (`deliveryType`, лише для `novapost`): `warehouse` (відділення),
   `postomat` (поштомат), `courier` (кур'єр на адресу).

Третє значення `deliveryMethod` — `pickup` (самовивіз з магазину) — ставить лише менеджер в адмінці; сайт його не приймає.
Збережені адреси (`/api/addresses`) — завжди Nova Post: для `other` нічого не зберігається.

---

## 1. Адреса: формат

Той самий об'єкт використовується в `/api/addresses` і в `shippingAddress` нового формату.

Відділення або поштомат:

```json
{
  "label": "Дім",
  "firstName": "Ion",
  "lastName": "Popescu",
  "phone": "+37360000001",
  "deliveryType": "warehouse",
  "settlement": { "ref": "175133", "name": "Chișinău", "region": "Chișinău" },
  "division": {
    "ref": "1835000",
    "number": "2001/1",
    "name": "Oficiu nr.1",
    "category": "CargoBranch",
    "address": "str. Test 1"
  }
}
```

Кур'єр:

```json
{
  "firstName": "Ana",
  "lastName": "Rusu",
  "phone": "+37360000002",
  "deliveryType": "courier",
  "settlement": { "ref": "175133", "name": "Chișinău" },
  "street": "bd. Decebal",
  "house": "91",
  "apartment": "12"
}
```

| Поле | Обов'язкове | Примітка |
|---|---|---|
| `firstName`, `lastName`, `phone` | так | отримувач, може відрізнятися від власника акаунта |
| `deliveryType` | так | `warehouse`, `postomat` або `courier` |
| `settlement.ref`, `settlement.name` | так | з `/novapost/settlements`; `ref` — рядок |
| `settlement.region` | ні | |
| `division.ref`, `division.name`, `division.category` | для `warehouse` і `postomat` | з `/novapost/divisions` |
| `division.number`, `division.address` | ні | |
| `street`, `house` | для `courier` | |
| `apartment`, `postalCode` | ні | |
| `label` | ні | назва адреси, до 50 символів |
| `country` | ні | лише `MD`, ставиться сам |

Категорія пункту має відповідати способу доставки:

- `warehouse` — `PostBranch` (відділення), `CargoBranch` (вантажне), `PUDO` (пункт видачі партнера);
- `postomat` — лише `Postomat`.

Для `warehouse` покажіть біля назви пункту його категорію (наприклад, «Вантажне»), щоб покупець їх розрізняв.

---

## 2. Адреси клієнта: `/api/addresses`

Стандартні маршрути Payload, потрібна авторизація.

- `GET /api/addresses` повертає `{ docs: [...] }`. Покупець бачить лише свої адреси. Персонал (manager, admin)
  бачить і чужі, тож для кабінету додавайте `?where[customer][equals]=<id користувача>`.
- `POST /api/addresses` з тілом із розділу 1. Поле `customer` передавати не треба: власник — поточний користувач
  (покупець — завжди він сам; admin і manager без `customer` теж створюють адресу на себе).
- `PATCH /api/addresses/:id`, `DELETE /api/addresses/:id`. При зміні `deliveryType` сервер сам прибирає
  поля іншого способу доставки.
- У відповіді є ще `id`, `displayName` (готовий заголовок, напр. `Дом: Chișinău, Oficiu nr.1 Chișinău`
  або `Chișinău, bd. Decebal 91, 12`) і `lastUsedAt` (пише лише сервер).

### Ліміт: три адреси

Четверта адреса — **400**, ознака — `errors[0].data.code === "ADDRESS_LIMIT"`:

```json
{
  "errors": [
    {
      "data": {
        "code": "ADDRESS_LIMIT",
        "errors": [{ "path": "customer", "message": "<текст мовою Accept-Language>" }]
      }
    }
  ]
}
```

(Показано лише потрібні поля.) Інші помилки валідації теж 400, шляхи полів — у `errors[0].data.errors[].path`
(`division.ref`, `street`, `settlement.name` тощо).

**Що зробити:** при трьох адресах вимкнути «Додати», а в checkout сховати прапорець «Зберегти адресу».

---

## 3. Адреса за замовчуванням: `GET /api/addresses/default`

Гість — **401** `{ "message": "Unauthorized" }`. Авторизованому завжди **200** `{ addressId, address }`.

Правило:

1. Останнє нескасоване замовлення клієнта (самовивіз з магазину не враховується): якщо воно зроблене
   зі збереженої адреси і та ще існує — ця адреса.
2. Інакше (разова, видалена чи стара адреса) — знімок адреси з того замовлення, `addressId: null`.
3. Замовлень немає або в останньому немає адреси — збережена адреса, яку використано чи створено останньою.
4. Нічого немає — `{ "addressId": null, "address": null }`.

**Увага: форма `address` залежить від `addressId`.**

| `addressId` | `address` | Що робити |
|---|---|---|
| рядок | документ адреси (розділ 1: `firstName`, `settlement{}`, `division{}`) | вибрати цю адресу, у замовленні надіслати `addressId` |
| `null`, `address` є | знімок із замовлення, поля пласкі | заповнити форму нової адреси |
| `null`, `address: null` | — | порожня форма |

Знімок із замовлення нового формату:

```json
{
  "addressId": null,
  "address": {
    "name": "Ana Popescu",
    "deliveryMethod": "novapost",
    "deliveryType": "warehouse",
    "divisionRef": "1835000"
  }
}
```

(Показано частину полів.) Повний набір: `name`, `phone`, `email`, `city`, `address`, `deliveryMethod`,
`deliveryType`, `country`, `settlementRef`, `settlementName`, `settlementRegion`, `divisionRef`, `divisionNumber`,
`divisionName`, `divisionCategory`, `divisionAddress`, `street`, `house`, `apartment`, `postalCode`.

Якщо останнє замовлення було з іншим способом доставки:

```json
{
  "addressId": null,
  "address": { "deliveryMethod": "other", "name": "Ana Rusu", "phone": "+37360000002", "deliveryType": null }
}
```

Виберіть «Інший спосіб» і заповніть отримувача; поля Nova Post у такому знімку порожні.

- Ім'я в знімку одним рядком `name`; окремих `firstName` і `lastName` немає.
- У старих замовленнях заповнені лише `name`, `phone`, `email`, `city`, `address`, а `deliveryMethod` немає:
  покажіть форму без вибраного способу доставки.

---

## 4. Довідники: `/api/novapost/*`

Авторизація не потрібна. Назви приходять румунською для обох мов сайту.

### `GET /api/novapost/settlements?q=`

`q` — від 2 до 100 символів, можна кирилицею. До 20 результатів.

```json
{ "items": [{ "ref": "175133", "name": "Chișinău", "region": "Chișinău" }] }
```

### `GET /api/novapost/divisions?settlementRef=&type=&q=`

- `settlementRef` — обов'язковий, `ref` населеного пункту;
- `type` — обов'язковий, `warehouse` або `postomat`;
- `q` — необов'язковий (від 2 символів), пошук по назві, номеру й адресі, без урахування регістру й діакритики.

Повертає до 20 пунктів; без `q` — перші 20, тож у великому місті пошук обов'язковий.

```json
{
  "items": [
    {
      "ref": "5",
      "name": "Poștomat nr.2186 Chișinău",
      "number": "2000/5",
      "address": "MD-2000, Chișinău, strada Test, 5",
      "category": "Postomat"
    }
  ]
}
```

Елемент підходить як `division` в адресі без перетворень.

### Помилки обох

| Статус | Тіло | Що робити |
|---|---|---|
| 400 | `{ "code": "INVALID_PARAMS", "message": "…", "fields": ["q"] }` | не надсилати запит, доки параметри неповні |
| 502 | `{ "code": "NOVA_POST_UNAVAILABLE", "message": "Nova Post is temporarily unavailable" }` | показати помилку й дати повторити |

**Що зробити:** debounce близько 300 мс, порожній стан «Нічого не знайдено».

---

## 5. Замовлення: `POST /api/orders/create`

`items`, `paymentType`, `comment`, `SRL`, `promoCode` — без змін. Адреса передається одним із трьох способів.

### А. Збережена адреса

```json
{ "items": [{ "product": "<id>", "quantity": 1 }], "addressId": "<id адреси>" }
```

Лише для авторизованого й лише своя адреса.

### Б. Нова адреса

```json
{
  "items": [{ "product": "<id>", "quantity": 1 }],
  "shippingAddress": {
    "firstName": "Ion",
    "lastName": "Popescu",
    "phone": "+37360000001",
    "email": "ion@example.test",
    "deliveryMethod": "novapost",
    "deliveryType": "warehouse",
    "settlement": { "ref": "175133", "name": "Chișinău", "region": "Chișinău" },
    "division": { "ref": "1835000", "number": "2001/1", "name": "Oficiu nr.1", "category": "CargoBranch", "address": "str. Test 1" }
  },
  "saveAddress": true
}
```

- `deliveryMethod: "novapost"` можна не передавати: без `deliveryMethod` адреса вважається адресою Nova Post.
- `email`: гість передає обов'язково; авторизованому, якщо не передано, береться з акаунта.
- Кожен рядок — не довший за 200 символів, інакше поле вважається незаповненим.
- `saveAddress: true` — зберегти адресу клієнту.

### В. Інший спосіб доставки (узгоджується з менеджером)

```json
{
  "items": [{ "product": "<id>", "quantity": 1 }],
  "shippingAddress": {
    "deliveryMethod": "other",
    "firstName": "Ana",
    "lastName": "Rusu",
    "phone": "+37360000002",
    "email": "ana@example.test"
  },
  "comment": "Таксі до Бєльц"
}
```

- Обов'язкові `firstName`, `lastName`, `phone`; `email` — як у варіанті Б.
- Поля Nova Post (`deliveryType`, `settlement`, `division`, вулиця…) ігноруються.
- `saveAddress: true` нічого не зберігає (`addressSaved: false`).
- Покупцю в листі замість адреси пишеться, що спосіб доставки узгодить менеджер.

### Старий формат прибрано

`shippingAddress` з `name`, `city`, `address` без способу доставки більше не приймається: його поля
перевіряються як адреса Nova Post, тож відповідь — 400 `INVALID_SHIPPING_ADDRESS` з
`fields: ["deliveryType", "firstName", "lastName", "settlement.ref", "settlement.name", …]`.
Старі замовлення з таким знімком у базі лишаються (див. розділ 3).

### Відповідь 201

```json
{ "success": true, "order": { "id": "<id>", "orderNumber": "<номер>", "items": [] }, "addressSaved": true }
```

`addressSaved` є лише тоді, коли передано `saveAddress: true`. `false` означає, що **замовлення створене**,
а адресу не збережено (вже три адреси, гість, `label` довший за 50 символів тощо). Це не помилка оформлення.
Разом з `addressId` `saveAddress` нічого не зберігає.

### Помилки, пов'язані з адресою

| Статус | Тіло | Коли |
|---|---|---|
| 400 | `{ "error": "Shipping address is required" }` | немає ні `addressId`, ні `shippingAddress` |
| 400 | `{ "error": "Invalid shipping address", "code": "INVALID_SHIPPING_ADDRESS", "fields": [...] }` | адреса заповнена неправильно або в старому форматі |
| 404 | `{ "error": "Address not found", "code": "ADDRESS_NOT_FOUND" }` | адреса чужа, видалена або запит від гостя |

`fields` — шляхи полів для підсвічування, наприклад `["house", "email"]` або `["phone", "settlement.ref"]`.
Невідомий спосіб, зокрема самовивіз (`deliveryMethod: "pickup"`), — 400 з `fields: ["deliveryMethod"]`;
`deliveryType: "pickup"` — 400 з `fields: ["deliveryType"]`.

Інші відповіді (409 `INSUFFICIENT_STOCK` тощо) не змінилися.

---

## 6. Історія замовлень: `GET /api/orders/my`

У кожному замовленні з'явилося поле `shipment`:

```json
{ "shipment": { "ttn": "SHMD7952188063", "statusText": "Прибыло в город получателя" } }
```

- `ttn: null` — номера ще немає, блок доставки не показувати.
- `statusText: null` при наявному `ttn` — статус ще не запитували (розділ 7).
- Номер вводить менеджер вручну, тож він з'являється не одразу після замовлення.
- `statusText` приходить мовою запиту (`Accept-Language`). Для рідкісних статусів — румунською.

---

## 7. Оновити статус: `POST /api/orders/:id/shipment/refresh`

Тіло не потрібне. Статус сам по собі не оновлюється: тільки цим запитом (або кнопкою менеджера).

**200:**

```json
{
  "refreshed": true,
  "shipment": {
    "ttn": "SHMD7952188063",
    "statusCode": "6",
    "statusText": "Прибыло в город получателя",
    "statusUpdatedAt": "<ISO дата>",
    "final": false
  }
}
```

- `refreshed: false` — повернуто збережений статус: йому менше 30 хвилин або він кінцевий. Це не помилка.
- `final: true` — статус більше не зміниться, кнопку «Оновити» можна сховати.
- Статус доставки не змінює статус замовлення й оплати.

| Статус | `code` | Коли | Що показати |
|---|---|---|---|
| 401 | `UNAUTHORIZED` | гість | запропонувати увійти |
| 404 | `ORDER_NOT_FOUND` | замовлення немає або воно чуже | — |
| 404 | `SHIPMENT_NOT_FOUND` | Nova Post ще не знає цього номера | «Інформація про відправлення ще не з'явилась» |
| 409 | `NO_TTN` | у замовленні немає номера | сховати блок доставки |
| 502 | `NOVA_POST_UNAVAILABLE` | Nova Post не відповідає | «Спробуйте пізніше», збережений статус лишити |

Відповідь `SHIPMENT_NOT_FOUND` також містить `shipment` зі збереженими даними.
