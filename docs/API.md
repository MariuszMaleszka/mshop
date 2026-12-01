# Kontrakty REST API — wersja robocza

Zaimplementowane są `GET /api/v1/health`, `GET /api/v1/health/ready`, publiczny odczyt aktywnych kategorii i produktów, `POST /api/v1/session/guest`, koszyk gościa i koszyk konta na ścieżkach `GET /api/v1/cart`, `POST /api/v1/cart/items`, `PATCH /api/v1/cart/items/:id` i `DELETE /api/v1/cart/items/:id` oraz jawne `POST /api/v1/cart/merge`. Pozostałe endpointy w tym dokumencie są planowane. Nie są jeszcze dostępne w Express.

## 1. Konwencje
- Prefix: `/api/v1`
- JSON request/response.
- Operacje konta używają `Authorization: Bearer <Supabase access token>`. Express weryfikuje podpis przez JWKS Supabase Auth. Token nie jest logowany. Koszyk konta już działa w ten sposób. Pozostałe operacje konta są planowane.
- Daty w ISO 8601 UTC.
- Kwoty jako integer w najmniejszej jednostce waluty. Dla PLN `12900` = 129,00 PLN.
- Waluta jako kod ISO 4217. Na MVP Express przyjmuje wyłącznie `PLN`.
- Cena w żądaniu klienta nie jest źródłem prawdy. Checkout bierze kwotę należną, walutę i podatek z katalogu.
- Błędy mają wspólny format.
- Nie zwracaj stack trace ani danych dostawców płatności.
- Każda odpowiedź ma nagłówek `X-Request-Id` nadany przez API. Identyfikator przesłany przez klienta nie jest używany. Nie wchodzi do treści JSON.

## 2. Format odpowiedzi

Sukces:
```json
{
  "data": {},
  "meta": {}
}
```

Błąd:
```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Invalid request data",
    "details": [
      {
        "location": "body",
        "path": "name",
        "code": "too_small",
        "message": "Too small: expected string to have >=1 characters"
      }
    ]
  }
}
```

Niepoprawny JSON nadal zwraca HTTP 400, kod `VALIDATION_ERROR` i komunikat `Request validation failed`. Walidacja schematu Zod zwraca komunikat `Invalid request data`. `details` zawiera tylko lokalizację (`body`, `params`, `query`), ścieżkę pola, kod błędu Zod i komunikat walidacji. Nie zawiera przesłanej wartości, tokenu ani całego żądania.

Handler czyta dane z `req.validated`, na przykład `const { page, limit } = req.validated.query`. Middleware walidacji nie jest globalne.

## 3. Health
- `GET /api/v1/health` — sprawdzenie, że proces API działa. Nie wymaga autoryzacji.

```json
{
  "data": { "status": "ok" },
  "meta": {}
}
```

- `GET /api/v1/health/ready` — sprawdzenie, że wspólna pula PostgreSQL wykonuje `SELECT 1`. Nie wymaga autoryzacji. Nie zwraca szczegółów bazy.

Dostępna baza:

```json
{
  "data": { "status": "ready" },
  "meta": {}
}
```

Niedostępna baza: HTTP 503 i kod `SERVICE_UNAVAILABLE`.

## Uwierzytelnianie
Express sprawdza access token tylko na trasach z middleware `requireAuth`. To middleware nie jest globalne. Hasło przyjmuje wyłącznie `POST /api/v1/internal/login`, wołane przez Nuxt. Publicznego wylogowania i rotacji CSRF sesji Express nie wystawia przeglądarce — tylko wewnętrzne trasy z peera BFF. Odświeżenie access tokenu dzieje się przy `POST /api/v1/internal/account-sessions/inspect` wewnątrz `inspectAndExtendAccountSession`, a nie jako osobna trasa. Rejestracja, OAuth i reset hasła nie są zaimplementowane. Strona przeglądarki `/login` woła Nuxt `POST /api/v1/auth/csrf` i `POST /api/v1/auth/login`. Panel woła Nuxt `GET /api/v1/auth/session` (gate sesji dla middleware), `POST /api/v1/auth/session/csrf` (bootstrap CSRF po reloadzie) oraz `POST /api/v1/auth/logout`.

Szczegóły sesji są w `docs/AUTH-SESSION.md`. Poniższy kontrakt Bearer zostaje dla wywołań, które niosą nagłówek.

Poprawny token udostępnia `req.auth.userId` równe claimowi `sub`. Sprawdzane są podpis, algorytm `ES256` albo `RS256`, issuer `{SUPABASE_URL}/auth/v1`, audience `authenticated`, `exp` i UUID w `sub`.

Brak nagłówka `Authorization` albo token odrzucony:

- HTTP 401
- kod `UNAUTHORIZED`
- komunikat `Authentication required`

Odpowiedź nie zawiera przyczyny kryptograficznej, adresu JWKS ani treści tokenu.

Gdy nie da się pobrać kluczy publicznych:

- HTTP 503
- kod `SERVICE_UNAVAILABLE`
- komunikat `Service unavailable`

Awaria JWKS nie jest zgłaszana jako błąd tokenu. `GET /api/v1/health` i `GET /api/v1/health/ready` nie wymagają nagłówka `Authorization`.

Przyszłe trasy administratora używają `requireAuth`, a potem `requireAdmin`. Rola jest sprawdzana w `public.user_roles` przy każdym żądaniu. Claim roli w JWT nie nadaje uprawnień.

Brak uwierzytelnienia przed sprawdzeniem roli:

- HTTP 401
- kod `UNAUTHORIZED`
- komunikat `Authentication required`

Zalogowany użytkownik bez wiersza `admin`:

- HTTP 403
- kod `FORBIDDEN`
- komunikat `Insufficient permissions`

Błąd odczytu roli z PostgreSQL:

- HTTP 503
- kod `SERVICE_UNAVAILABLE`
- komunikat `Service unavailable`

Odpowiedź 503 nie zawiera SQL, nazw tabel ani szczegółów połączenia. Nie oznacza braku uprawnień.

## 4. Publiczny katalog
Endpointy są publiczne. Nie wymagają `Authorization`. Zwracają tylko rekordy z `is_active = true`. Brak rekordu i rekord nieaktywny dają ten sam HTTP 404 `NOT_FOUND`. Niepoprawne UUID, `page`, `limit` albo `product_type` dają HTTP 400 `VALIDATION_ERROR`.

- `GET /api/v1/categories` — lista aktywnych kategorii. Query: `page`, `limit`. Sortowanie: `sort_order`, `name`, `id`.
- `GET /api/v1/categories/:id` — aktywna kategoria po UUID.
- `GET /api/v1/products` — lista aktywnych produktów. Query: `page`, `limit`, opcjonalnie `category_id` (UUID) i `product_type` (`physical`, `digital`, `service`). Sortowanie: `name`, `id`.
- `GET /api/v1/products/:id` — aktywny produkt po UUID.

Pola kategorii: `id`, `name`, `slug`, `description`, `sort_order`.

Pola produktu: `id`, `category_id`, `name`, `slug`, `description`, `product_type`, `sku`, `price_amount`, `currency`, `tax_status`, `vat_rate`, `stock_quantity`.

W szczegółach produktu `category_id` jest `null`, gdy powiązana kategoria nie jest aktywna. Lista produktów zostawia zapisany `category_id`. Relacja w bazie nie jest zmieniana.

Lista:

```json
{
  "data": [
    {
      "id": "33333333-3333-4333-8333-333333333333",
      "name": "Prints",
      "slug": "prints",
      "description": "Paper",
      "sort_order": 1
    }
  ],
  "meta": { "page": 1, "limit": 20, "total": 1, "totalPages": 1 }
}
```

Szczegóły:

```json
{
  "data": {
    "id": "44444444-4444-4444-8444-444444444444",
    "category_id": null,
    "name": "Session",
    "slug": "session",
    "description": "Portrait",
    "product_type": "service",
    "sku": null,
    "price_amount": 12900,
    "currency": "PLN",
    "tax_status": "standard",
    "vat_rate": 23,
    "stock_quantity": null
  },
  "meta": {}
}
```

`GET /api/v1/products/:slug` nie jest zaimplementowany.

## 5. Konto i klient
Planowane. Supabase Auth ma obsługiwać rejestrację, logowanie, OAuth i odzyskiwanie hasła. Express ma udostępniać:
- `GET /me` — bieżąca tożsamość i podstawowy profil.
- `GET /customers/me` — dane klienta.
- `PUT /customers/me` — aktualizacja danych klienta.
- `GET /customers/me/addresses` — adresy rozliczeniowe.
- `POST /customers/me/addresses` — dodanie adresu rozliczeniowego.
- `PUT /customers/me/addresses/:id` — aktualizacja własnego adresu rozliczeniowego.
- `DELETE /customers/me/addresses/:id` — usunięcie własnego adresu rozliczeniowego.

Adresu dostawy na MVP nie ma. Telefon kontaktowy należy do klienta, nie do profilu konta.

## Sesja gościa
`POST /api/v1/session/guest` jest publiczny. Nie wymaga `Authorization` i nie czyta identyfikatora z body. Tworzy albo odświeża ciasteczko `shop_guest_session`.

Odpowiedź:

```json
{ "data": { "authenticated": false }, "meta": {} }
```

Ciasteczko jest `HttpOnly`, `SameSite=Lax`, `Path=/`, bez `Domain`, z czasem życia 30 dni. W produkcji ma atrybut `Secure`. Wartość to 64 znaki hex z 32 losowych bajtów. Brak ciasteczka, niepoprawny format albo więcej niż jedno wystąpienie `shop_guest_session` powoduje nowe losowanie. Przy duplikatach nie jest wybierana żadna z przesłanych wartości, także gdy są identyczne. Poprawna, pojedyncza wartość zostaje, a czas życia jest ustawiany od nowa.

Surowy identyfikator jest tylko w ciasteczku. SHA-256 tego identyfikatora, zapisany jako 64 znaki hex, jest jedyną postacią w koszyku gościa i w `carts.session_id`. Ten endpoint nie tworzy wiersza koszyka i nie zwraca identyfikatora ani skrótu.

## Bootstrap CSRF
`POST /api/v1/auth/csrf` jest trasą serwera Nuxt. Przeglądarka woła własny host, nie Express. Nuxt sprawdza `Origin`, a gdy go nie ma, origin z `Referer`, względem `WEB_ORIGIN` albo prywatnego `NUXT_BFF_ALLOWED_ORIGIN`. To nie jest publiczne `apiBase` i nie jest nagłówek `Host`. Złe źródło daje HTTP 403 i nie woła Expressa. Brak originu, brak sekretu BFF albo brak adresu gniazda daje HTTP 503. Po poprawnym źródle Nuxt wysyła serwerowe POST na `/api/v1/internal/login-challenges` z adresem wziętym z `socket.remoteAddress`. Odpowiedź przeglądarce zawiera wyłącznie `csrfSecret`. Identyfikator jest tylko w ciasteczku `mshop_login`, a w produkcji w `__Host-mshop_login`: `HttpOnly`, `SameSite=Lax`, `Path=/`, bez `Domain`, `Max-Age=600`. `Secure` jest wyłącznie w produkcji. Odmowa wewnętrzna, zła odpowiedź Expressa i błąd zapisu dają HTTP 503 bez sekretu. Limit CSRF daje HTTP 429 bez sekretu.

## Wewnętrzne wydanie wyzwania
`POST /api/v1/internal/login-challenges` jest wywołaniem Nuxt do Expressa, nie endpointem przeglądarki. Express przyjmuje je tylko od peera z `BFF_TRUSTED_PEERS`, z sekretem `X-Mshop-Internal-Secret` i kanonicznym adresem `X-Mshop-Client-Ip`. Odmowa daje HTTP 403 i `{ "code": "forbidden" }`. Po weryfikacji licznik CSRF zużywa jedną próbę, 60 na adres w oknie 15 minut. Przekroczenie daje HTTP 429. Brak klucza limitera, awaria bazy i błąd zapisu dają HTTP 503. Żaden z tych błędów nie zwraca identyfikatora ani sekretu CSRF. Udany zapis zwraca tylko te dwie wartości Base64URL. W bazie zostają ich skróty SHA-256. Termin ważności ustawia PostgreSQL na 10 minut. Zwykłe trasy API tego adresu nie czytają.

## Wewnętrzne logowanie
`POST /api/v1/auth/login` jest trasą serwera Nuxt. Przeglądarka woła własny host. Nuxt sprawdza źródło tak jak przy bootstrapie CSRF, czyta ciasteczko wyzwania i nagłówek `X-CSRF-Token`, a body ogranicza do `email` i `password`. Potem jeden raz woła `POST /api/v1/internal/login`. Sukces ustawia ciasteczko `mshop_session`, a w produkcji `__Host-mshop_session`: `HttpOnly`, `SameSite=Lax`, `Path=/`, bez `Domain`, `Max-Age=43200`. `Secure` jest wyłącznie w produkcji. JSON dla przeglądarki zawiera wyłącznie nowy `csrfSecret`. Poprawne dotychczasowe ciasteczko sesji idzie do Expressa tylko jako SHA-256. Niepoprawne albo powtórzone nie jest skracane i nie unieważnia wiersza. Po próbie wywołania Expressa Nuxt kasuje ciasteczko wyzwania. Odrzucenie źródła zostawia je. Błędne źródło, wyzwanie albo CSRF dają HTTP 403. Złe body daje HTTP 400. Złe dane logowania dają HTTP 401. Limit daje HTTP 429. Niedostępność daje HTTP 503. Nieoczekiwany błąd daje HTTP 500. Gdy sesja powstała, a ciasteczka nie da się zapisać, Nuxt woła `POST /api/v1/internal/login-sessions/discard` ze skrótem i zwraca HTTP 503.

`POST /api/v1/internal/login-sessions/discard` usuwa wyłącznie wiersz o podanym `sessionHash`. Ma tę samą ochronę peera i sekretu co pozostałe wywołania wewnętrzne. Odmowa daje HTTP 403 `{ "code": "forbidden" }`. Zły skrót daje HTTP 400 `{ "code": "invalid_request" }`. Awaria bazy daje HTTP 503 `{ "code": "unavailable" }`. Sukces daje HTTP 200 `{ "code": "discarded" }` i nie zwraca skrótu. Brak wiersza też jest sukcesem.

`POST /api/v1/internal/login` jest wywołaniem Nuxt do Expressa, nie endpointem przeglądarki. Express przyjmuje je tym samym sprawdzeniem peera, sekretu `X-Mshop-Internal-Secret` i kanonicznego `X-Mshop-Client-Ip`. Odmowa daje HTTP 403 i `{ "code": "forbidden" }` przed walidacją body. Body niesie `challengeId`, `csrfSecret`, `email`, `password` i opcjonalny `previousSessionHash` jako 64 małe znaki hex. Nie niesie adresu IP. Złe body daje HTTP 400 i `{ "code": "invalid_request" }`. Po walidacji Express woła istniejącą operację logowania raz, z adresem z wyniku wewnętrznego wywołania. Sukces daje HTTP 200 i wyłącznie `sessionId` oraz `csrfSecret`. Złe albo zużyte wyzwanie daje HTTP 403 `{ "code": "invalid_challenge" }`. Limit daje HTTP 429 `{ "code": "rate_limited" }`. Złe dane logowania dają HTTP 401 `{ "code": "invalid_credentials" }`. Niedostępność Auth, bazy albo konfiguracji oraz zła odpowiedź Supabase dają HTTP 503 `{ "code": "unavailable" }`. Inny błąd daje HTTP 500 `{ "code": "internal_error" }`. Żadna odpowiedź nie zawiera tokenów, e-maila, hasła, adresu ani skrótów.

## Wewnętrzny odczyt sesji
`POST /api/v1/internal/account-sessions/inspect` jest wywołaniem Nuxt do Expressa, nie endpointem przeglądarki. Ta sama ochrona peera i sekretu co przy logowaniu działa przed odczytem body. Odmowa daje HTTP 403 `{ "code": "forbidden" }` i nie zdradza powodu. Adres bierze się z gniazda, nie z `X-Forwarded-For` i nie z body.

Body to wyłącznie `{ "sessionHash" }` jako 64 małe znaki hex. Brak pola, zły typ i dodatkowe pola dają HTTP 400 `{ "code": "invalid_request" }`. Odpowiedź nie powtarza wejścia.

Po walidacji Express woła raz `inspectAndExtendAccountSession`. Gdy sesja jest `ready` i access token ma przyszły `exp`, idle jest przedłużane i odpowiedź to HTTP 200 z wyłącznie `status`, `userId`, `accessToken`, `refreshToken` oraz `keyVersion`. Gdy `exp` wygasł, ta sama funkcja woła `refreshAccountSession`: limiter, `beginAccountSessionRefresh`, `refreshSupabaseSession`, warunkowy `saveRefreshedSession` i ponowne przedłużenie idle. Sukces też daje HTTP 200 z tą samą piątką pól. Te tokeny zostają na granicy Nuxt–Express i nie wracają do przeglądarki. `not_found`, `expired`, `stale_pending`, `unknown`, `invalid` oraz wynikowy status `unavailable` dają HTTP 401 `{ "code": "invalid_session" }`. Młody `pending` daje HTTP 503 `{ "code": "session_pending" }` i nie przedłuża bezczynności. Przekroczony limit odświeżeń daje HTTP 429 `{ "code": "rate_limited" }` i nie zmienia wiersza na `pending`. Rzucony błąd techniczny `unavailable` daje HTTP 503 `{ "code": "service_unavailable" }`. Rzucony `rejected`, w tym brak albo zły `SESSION_TOKEN_KEY` po poprawnym skrócie, oraz inny nieoczekiwany błąd dają HTTP 500 `{ "code": "internal_error" }`. Trasa ustawia `Cache-Control: no-store` przed obsługą. Niepoprawny JSON łapie globalny parser i ta trasa nie dokłada wtedy własnego `no-store`.

Nuxt czyta sesję funkcją `readAccountSession` (BFF zamówień oraz gate poniżej). Brak albo odrzucone ciasteczko daje `invalid_session` bez wywołania Expressa. Odpowiedź 429 `rate_limited` mapuje na `rate_limited`; BFF zamówień oddaje wtedy HTTP 429 `RATE_LIMITED`. Wynik `readAccountSession` jest cache'owany na obiekcie requestu HTTP, żeby jedno żądanie Nuxt nie dublowało inspect.

## Gate sesji (Nuxt, bez tokenów)

`GET /api/v1/auth/session` jest trasą serwera Nuxt. Przeglądarka i middleware panelu wołają własny host. Trasa ustawia `Cache-Control: no-store`, czyta cookie sesji przez `gateAccountSession` → `readAccountSession` i **nie** zwraca access/refresh tokenów ani `userId`. Nie ustawia ani nie czyści cookie sesji. Korzysta z tego samego inspect co BFF odczytu, więc przy ważnej sesji może przedłużyć idle albo odświeżyć access token po stronie Expressa — bez ujawnienia tokenów klientowi. Trasa **nie** sprawdza `Origin`/`Referer` (w przeciwieństwie do mutacji auth).

Odpowiedzi:

| HTTP | Body | Znaczenie |
| --- | --- | --- |
| 200 | `{ "code": "ready" }` | Sesja gotowa według inspect |
| 401 | `{ "code": "invalid_session" }` | Brak / odrzucone cookie albo inspect: nieważna / wygasła sesja |
| 429 | `{ "code": "rate_limited" }` | Limit odświeżeń inspect |
| 503 | `{ "code": "session_pending" }` | Młody refresh `pending` |
| 503 | `{ "code": "unavailable" }` | Awaria transportu, konfiguracji albo nieoczekiwany wynik inspect |

Middleware `admin-session` przy 401 przekierowuje na `/login`; przy 429/503 i błędzie transportu nie traktuje użytkownika jako wylogowanego. Gate nie potwierdza roli `admin`.

## Rotacja CSRF sesji
`POST /api/v1/auth/session/csrf` jest trasą serwera Nuxt. Przeglądarka woła własny host z `credentials: 'include'`. Nuxt sprawdza źródło jak przy bootstrapie logowania, czyta cookie sesji i woła `POST /api/v1/internal/account-sessions/csrf/rotate` ze skrótem sesji. Sukces zwraca wyłącznie `{ "csrfSecret" }` i `Cache-Control: no-store`. Brak albo złe cookie daje HTTP 401 `{ "code": "unauthorized" }` albo po Expressie `{ "code": "invalid_session" }`. Limit daje HTTP 429 `{ "code": "rate_limited" }`. Młody refresh `pending` mapuje na HTTP 503 `{ "code": "session_pending" }`. Złe źródło daje HTTP 403. Awaria transportu albo konfiguracji daje HTTP 503 `{ "code": "unavailable" }`. Trasa **nie** czyści cookie sesji.

`POST /api/v1/internal/account-sessions/csrf/rotate` jest wywołaniem Nuxt do Expressa. Ta sama ochrona peera i sekretu co przy logowaniu. Body: wyłącznie `{ "sessionHash" }` (64 małe znaki hex). Express zużywa limiter CSRF keyed po identyfikatorze sesji, losuje nowy sekret, zapisuje wyłącznie SHA-256 przy `refresh_state = 'ready'` oraz ważnym idle i absolute, **bez** przedłużania `idle_expires_at`. Sukces: HTTP 200 `{ "csrfSecret" }`. Brak / wygasła / niegotowa sesja: HTTP 401. Limit: HTTP 429. Pending: HTTP 503 `{ "code": "session_pending" }`.

## Wylogowanie
`POST /api/v1/auth/logout` jest trasą serwera Nuxt. Wymaga `Origin`/`Referer` jak pozostałe trasy auth, cookie sesji oraz nagłówka `X-CSRF-Token`. Nuxt woła `POST /api/v1/internal/account-sessions/logout`. Sukces: HTTP 200 `{ "code": "logged_out" }` i kasowanie cookie sesji. Brak cookie na wejściu: HTTP 200 `{ "code": "logged_out" }` bez kasowania. Zły origin, złe cookie albo zły CSRF przed Expressem: HTTP 403 bez kasowania cookie. HTTP 403 z Expressa (zły CSRF): bez kasowania cookie. HTTP 5xx i błąd transportu: kasowanie cookie (niepewny stan) oraz HTTP 503. Odpowiedź nie zawiera tokenów ani sekretów.

`POST /api/v1/internal/account-sessions/logout` jest wywołaniem Nuxt do Expressa. Body: `{ "sessionHash", "csrfSecret" }`. Express porównuje skrót CSRF, kasuje wiersz `DELETE ... RETURNING`, potem best-effort unieważnia access token w Supabase Auth. Lokalny `logged_out` nie zależy od wyniku revoke. Zły CSRF: HTTP 403 `{ "code": "invalid_csrf" }` bez kasowania wiersza. Brak wiersza: HTTP 200 `{ "code": "logged_out" }`.

Żądanie z Nuxt do API jest cross-origin. CORS przepuszcza wyłącznie dokładny `WEB_ORIGIN`, domyślnie `http://localhost:3000`. Dla tego originu odpowiedź ma `Access-Control-Allow-Credentials: true` oraz nagłówki `Content-Type`, `Authorization` i `Idempotency-Key`. Nie ma `Access-Control-Allow-Origin: *` i origin z żądania nie jest odbijany. Przeglądarka zapisze i odeśle ciasteczko, gdy klient wyśle `credentials: 'include'`. Żądanie bez `Origin` oraz żądanie z innego originu nie dostają nagłówków dostępu.

## 6. Koszyk
Zaimplementowane są koszyk gościa, koszyk konta i `POST /api/v1/cart/merge`. Te cztery ścieżki same koszyków nie scalają.

Te same cztery ścieżki wybierają koszyk po nagłówku `Authorization`. Brak nagłówka oznacza koszyk gościa. Nagłówek, także zapisany inną wielkością liter, oznacza koszyk konta i przechodzi przez `requireAuth`. Pusty, błędny albo wygasły token daje HTTP 401 `UNAUTHORIZED`. Poprawne ciasteczko gościa nie otwiera wtedy koszyka gościa.

Koszyk gościa wymaga jednego poprawnego ciasteczka `shop_guest_session`. Brak ciasteczka, zły format albo więcej niż jedno wystąpienie dają HTTP 401. Te endpointy nie losują nowej sesji. Surowy identyfikator i jego skrót nie wracają w JSON ani w logu.

Koszyk konta bierze właściciela wyłącznie z `req.auth.userId`, czyli ze zweryfikowanego `sub`. `user_id` z body, query albo ciasteczka nie jest używany. Przy poprawnym tokenie ciasteczko nie jest czytane, jego skrót nie trafia do SQL, a wiersz koszyka gościa nie jest zmieniany. Oba koszyki mogą istnieć jednocześnie.

Cena pozycji nie jest zapisywana. Odpowiedź bierze aktualne `products.price_amount` i walutę. Wartość pozycji to cena jednostkowa razy ilość, na liczbach całkowitych. `total_amount` sumuje pozycje w `PLN`. Pola ceny, waluty, `session_id` i `user_id` przesłane przez klienta są ignorowane.

- `GET /api/v1/cart` — koszyk wybranego właściciela. Brak wiersza `carts` daje pustą listę i `total_amount: 0`, bez błędu.
- `POST /api/v1/cart/items` — dodanie produktu. Body: `productId` (UUID) i `quantity` (dodatni integer, najwyżej 2147483647). Produkt nieaktywny albo nieistniejący daje HTTP 404 `NOT_FOUND`. Waluta inna niż `PLN` daje HTTP 400 `VALIDATION_ERROR`. Ten sam produkt w koszyku zwiększa ilość. Przekroczenie zakresu `integer` daje HTTP 400 i nie zapisuje nowej ilości. Przekroczenie kwoty, której nie da się oddać jako bezpieczny integer JavaScriptu, daje HTTP 400 i wycofuje transakcję.
- `PATCH /api/v1/cart/items/:id` — ustawienie ilości własnej pozycji. Body: `quantity`. Cudza albo nieistniejąca pozycja daje HTTP 404.
- `DELETE /api/v1/cart/items/:id` — usunięcie własnej pozycji. Cudza albo nieistniejąca pozycja daje HTTP 404.

Sukces tych czterech endpointów to HTTP 200 i aktualny koszyk:

```json
{
  "data": {
    "currency": "PLN",
    "items": [
      {
        "id": "66666666-6666-4666-8666-666666666666",
        "product_id": "44444444-4444-4444-8444-444444444444",
        "name": "Session",
        "price_amount": 12900,
        "currency": "PLN",
        "quantity": 2,
        "line_amount": 25800
      }
    ],
    "total_amount": 25800
  },
  "meta": {}
}
```

Błąd bazy daje HTTP 503 `SERVICE_UNAVAILABLE` bez treści SQL. Kwota poza kontraktem liczbowym API daje HTTP 400 `VALIDATION_ERROR` ze ścieżką `total_amount`, także na `GET`. To nie jest awaria bazy.

Własność jest w zapytaniu. Koszyk gościa to aktywny wiersz z `user_id` pustym i `session_id` równym skrótowi ciasteczka. Koszyk konta to aktywny wiersz z `user_id` równym `req.auth.userId` i `session_id` pustym. Zmiana koszyka bierze najpierw transakcyjną blokadę `pg_advisory_xact_lock` swojego właściciela. Odczyt tej blokady nie bierze. Utworzenie używa `INSERT ... ON CONFLICT DO NOTHING` na właściwym indeksie częściowym, a potem osobnego `SELECT ... FOR UPDATE` na tym samym połączeniu. Drugie polecenie ma nową migawkę, więc widzi koszyk utworzony przez równoległe żądanie. `updated_at` koszyka nie jest przy tym ruszane. Pozycja używa unikalności `(cart_id, product_id)` i dodaje ilość. Suma kwot jest liczona na `bigint` pod blokadą koszyka, zanim pozycja zostanie zapisana. Równoległe dodania różnych produktów czekają na tę samą blokadę. Jeden właściciel ma jeden aktywny koszyk danego rodzaju.

Dla zalogowanego klienta Nuxt wystawia te same ścieżki koszyka na własnym hoście (`GET/POST/PATCH/DELETE /api/v1/cart…`). Odczyt (`cart-account-bff.js`) sprawdza cookie sesji i `readAccountSession`, potem woła Express wyłącznie z Bearer — bez Origin/CSRF. Przy HTTP 200 Nuxt dokłada do odpowiedzi `meta.checkoutBinding`: nieprzezroczysty, sesyjnie powiązany fingerprint kontekstu (`v1.` + 43 znaki base64url bez paddingu). Wartość to HMAC-SHA-256 wyprowadzony z `sessionHash` cookie i `NUXT_BFF_INTERNAL_SECRET` (klucz pochodny z osobną domeną `mshop:checkout-binding:v1`). Binding **nie** jest tokenem autoryzacyjnym i **nie** zastępuje cookie sesji, CSRF, Bearera ani kontroli właściciela koszyka; odpowiedź nie zawiera sekretu ani `sessionHash`. Brak lub niepoprawny sekret BFF uniemożliwia emisję bindingu (HTTP 503 `unavailable` na ścieżce account GET). Mutacje (`cart-account-mutation-bff.js`) wymagają Origin/Referer, cookie sesji, session CSRF oraz przekazują do Express Bearer, `x-mshop-account-session-hash` i `X-CSRF-Token` (Express weryfikuje CSRF względem tej sesji, jak przy merge). Brak cookie: HTTP 401 `{ "code": "no_account_session" }`. Nieważna sesja: HTTP 401 `{ "code": "invalid_session" }`. Storefront (`use-cart.js` + `account-cart-client.js`): po zalogowaniu odczyt i mutacje idą najpierw przez Nuxt BFF; klient odczytuje `meta.checkoutBinding` tylko przy poprawnym formacie. **Guest fallback (Express bez Bearer) jest dozwolony wyłącznie przy `no_account_session`.** `invalid_session`, 403, 429, 503, timeout i błędny JSON dają tryb `unavailable` / błąd i **nie** przełączają na koszyk gościa. Przed mutacją klient woła `ensureAccountSessionCsrf`, jeśli sekret session CSRF zniknął z pamięci (np. po reloadzie).

`POST /api/v1/cart/merge` scala koszyk gościa z koszykiem konta. Sam nagłówek `Authorization` na czterech ścieżkach koszyka powyżej nie uruchamia scalania — wymagane jest jawne `POST`. Endpoint Express zawsze przechodzi przez `requireAuth`, a następnie weryfikację session CSRF: nagłówki `x-mshop-account-session-hash` oraz `X-CSRF-Token` muszą pasować do wiersza `account_sessions` **tej konkretnej sesji** (nie wystarczy sam `userId`). Brak albo błędny token daje HTTP 401. Brak albo niezgodność CSRF / session hash dają HTTP 403 przed scaleniem. Awaria weryfikacji tokenu albo CSRF daje HTTP 503. Właścicielem koszyka konta jest wyłącznie `req.auth.userId`. Body nie niesie właściciela ani sesji; pola `user_id` i `session_id` są ignorowane.

Dla zalogowanego klienta Nuxt wystawia `POST /api/v1/cart/merge` na własnym hoście (`apps/web/server/api/v1/cart/merge.post.js` → `mergeGuestCart` w `cart-merge-bff.js`). BFF sprawdza Origin/Referer, cookie sesji konta, `X-CSRF-Token` (session CSRF), odczytuje sesję przez `readAccountSession`, liczy `sessionHash` ze raw cookie i woła Express z Bearer, `x-mshop-account-session-hash` oraz przekazanym CSRF. Jeśli istnieje poprawne ciasteczko gościa, BFF dokłada je do wywołania Express; w przeciwnym razie Express i tak kończy bez scalania. Sukces BFF: HTTP 200 `{ "code": "processed" }` gdy było ciasteczko gościa albo `{ "code": "skipped" }` gdy go nie było (nie ma czego scalać). Brak cookie sesji: HTTP 401. Zły origin / CSRF: HTTP 403. Limit / pending / awaria: 429 lub 503. BFF nie udaje sukcesu przy błędzie Express.

Storefront: po udanym `POST /api/v1/auth/login` strona `/login` zapisuje session CSRF (`rememberSessionCsrf`), czyści challenge CSRF i woła `mergeGuestCartAfterLogin` (`apps/web/app/modules/cart/merge-after-login.js`) z session CSRF na Nuxt BFF. Klient mapuje wynik na `processed` / `skipped` (ew. lokalne `skipped` + `reason: 'missing_csrf'`) albo soft-fail `failed` (401/403/429/503, timeout, zła odpowiedź). Logowanie pozostaje udane niezależnie od wyniku merge; zawsze następuje `navigateTo('/')`.

UX soft-fail (15C.4P): `processed` i zwykłe `skipped` (brak koszyka gościa) **nie** ustawiają komunikatu. `failed` oraz `skipped` + `missing_csrf` ustawiają jednorazowy notice w pamięci modułu `merge-notice-handoff.js` (stały tekst PL, bez statusów HTTP i szczegółów technicznych). Strona główna `/` w `onMounted` odbiera notice przez `takeMergeFailureNotice()` i pokazuje go lokalnie (`role="alert"`). Notice nie jest częścią CSRF ani sesji; nie trafia do `localStorage` / `sessionStorage` / query string.

Koszyk gościa bierze się z jednego poprawnego ciasteczka `shop_guest_session` i z `hashGuestSessionId`. Brak ciasteczka, zły format albo więcej niż jedno wystąpienie oznacza, że nie ma czego scalać: endpoint Express zwraca aktualny koszyk konta i nie tworzy sesji ani wiersza `carts`. Ciasteczko nie jest przy tym ustawiane ani usuwane.

Gdy ciasteczko jest poprawne, scalanie idzie jedną transakcją. Najpierw blokada gościa `pg_advisory_xact_lock(71001, …)`, potem blokada konta `pg_advisory_xact_lock(71002, …)`, potem `FOR UPDATE` koszyka gościa. Brak aktywnego koszyka gościa albo brak jego pozycji kończy transakcję bez zapisu. Koszyk gościa bez pozycji zostaje `active`.

Są pozycje gościa i nie ma koszyka konta: ten sam wiersz `carts` dostaje `user_id`, `session_id` staje się puste, status zostaje `active`. Identyfikator koszyka i identyfikatory pozycji zostają. Są oba koszyki: ilości tego samego produktu są sumowane w koszyku konta, produkt tylko z koszyka gościa jest dopisywany dotychczasowym `INSERT`, a koszyk gościa dostaje status `abandoned` z niezmienionym `session_id` i pustym `user_id`. Produkty nieaktywne też przechodzą. Cena nadal pochodzi z katalogu.

Suma ilości powyżej `2147483647` daje HTTP 400 ze ścieżką `quantity` i wycofuje całą transakcję. Kwota pozycji albo suma koszyka poza bezpiecznym integerem JavaScriptu daje HTTP 400 ze ścieżką `total_amount` i wycofuje transakcję. Waluta koszyka albo produktu inna niż `PLN` daje HTTP 400 ze ścieżką `currency` i wycofuje transakcję. Sukces to HTTP 200 i aktualny koszyk konta w formacie powyżej. Powtórne wywołanie nie dolicza pozycji drugi raz, bo koszyk gościa nie jest już aktywnym źródłem.

Cena pozycji koszyka nie jest utrwalana jako cena sprzedaży.

Backend sprawdza aktywność produktu, ilość, aktualną kwotę należną i zgodność waluty produktu z walutą koszyka. Nie ufaj cenom, podatkowi ani walucie przesłanym przez frontend.

## 7. Checkout i zamówienia
`POST /api/v1/checkout` dla `paymentMethod = cash` tworzy zamówienie w jednej transakcji, gdy sprzedawca nie jest `unknown` i gdy nie trzeba wybierać strategii VAT dla stawki `standard`. Odpowiedź HTTP 201 zawiera identyfikator, numer, status płatności `pending`, status realizacji `new`, metodę `cash`, walutę i kwoty tekstowe w groszach. Ten sam klucz idempotencji i ten sam hash body zwracają ten zapis także po konwersji koszyka. Inny hash daje HTTP 409 `IDEMPOTENCY_KEY_REUSED`. Sprzedawca `registered` z produktem `standard` daje HTTP 409 `VAT_POLICY_NOT_CONFIRMED`. `stock_quantity` równe `NULL` daje HTTP 409 `STOCK_UNKNOWN`. Za mała dostępność, liczona jako stan minus aktywne rezerwacje, daje HTTP 409 `INSUFFICIENT_STOCK`. Checkout nie zmniejsza `stock_quantity`.

Storefront ma formularz wyłącznie dla `cash` oraz stronę `/orders/{id}`, która ponownie woła odczyt zamówienia. Nie wysyła płatności online i nie traktuje powrotu z Przelewy24 jako potwierdzenia. Płatność gotówkowa zostaje `pending`, a jej rezerwacja `active` z pustym `expires_at`, dopóki administrator nie potwierdzi odbioru przez `POST /api/v1/admin/orders/:id/mark-paid` albo nie anuluje zamówienia przez `POST /api/v1/admin/orders/:id/cancel`.

`paymentMethod = online` działa wyłącznie przy kompletnej konfiguracji sandbox Przelewy24. Brak tej konfiguracji albo środowisko produkcyjne daje HTTP 503 i nie tworzy zamówienia. Produkcyjny checkout online pozostaje wyłączony. E-mail dłuższy niż 50 znaków daje HTTP 400. Checkout w jednej transakcji zapisuje zamówienie, płatność `pending` / `not_started`, rezerwację aktywną na 15 minut od commitu zamówienia i odpowiedź idempotencyjną. Rejestracja P24 następuje dopiero po tym commicie. `payments.id` jest `sessionId`. Rejestracja nie jest ponawiana automatycznie. Stan `unknown` nie wraca do `not_started` i nie uruchamia drugiego `transaction/register`. Ponowienie tego samego klucza zwraca aktualny stan płatności, a nie zapisaną wcześniej odpowiedź z nieaktualnym tokenem. Po commicie błąd operatora daje HTTP 201 ze stanem `unknown` i bez adresu przekierowania. Zapisany token wraca jako stały adres `https://sandbox.przelewy24.pl/trnRequest/{TOKEN}`. Host zależy wyłącznie od środowiska i nie pochodzi z konfiguracji ani z odpowiedzi operatora. Specyfikacja REST 1.0.18 podaje bezpośrednio tylko produkcyjny `https://secure.przelewy24.pl/trnRequest/{TOKEN}`, więc host sandboxu wymaga końcowego potwierdzenia podczas testu sandbox. Produkcyjny checkout tego adresu nie wydaje. Powrót przeglądarki na `urlReturn` nie ma endpointu i nie potwierdza płatności. Worker `pnpm --filter @shop/api expiry:worker` wygasza należne rezerwacje online bez zmiany `stock_quantity`. Potwierdzenie płatności nie przywraca rezerwacji wygasłych i nie ustawia realizacji zamówienia.

Nagłówek `Idempotency-Key` jest wymagany: jeden, od 1 do 255 widocznych znaków ASCII. Udane zamówienie gotówkowe zapisuje go w tej samej transakcji. Błąd walidacji i błąd biznesowy nie zostawiają zakończonej odpowiedzi. Body: `email`, `customerType` (`individual` albo `company`), `paymentMethod` (`online` albo `cash`) oraz `billing` zgodny ze snapshotem rozliczeniowym (`firstName`, `lastName`, `companyName`, `nip`, `phone`, `recipient`, `street`, `buildingNumber`, `apartmentNumber`, `postalCode`, `city`, `countryCode`). Adresu wysyłki nie ma. Osoba fizyczna wymaga imienia i nazwiska. Firma wymaga nazwy i NIP z 10 cyfr. Ulica, numer budynku, kod `NN-NNN`, miasto i dwuliterowy kraj są zawsze wymagane.

Właściciela wybiera nagłówek `Authorization`, tak jak w koszyku. Konto przechodzi przez `requireAuth`, a potem weryfikację session CSRF: nagłówki `x-mshop-account-session-hash` oraz `X-CSRF-Token` muszą pasować do wiersza `account_sessions` tego użytkownika. Brak albo niezgodność dają HTTP 403 `FORBIDDEN` przed transakcją. Awaria weryfikacji CSRF daje HTTP 503. Gość wymaga jednego poprawnego `shop_guest_session` i nie wysyła session hash ani CSRF; gałąź gościa nie czyta `account_sessions`. Checkout nie scala koszyków i nie czyta identyfikatora koszyka z body.

Dla zalogowanego klienta Nuxt wystawia `POST /api/v1/checkout` na własnym hoście. BFF sprawdza kolejno: Origin/Referer, cookie sesji, format `X-CSRF-Token` (session CSRF), gotową sesję przez `readAccountSession`, a następnie nagłówek `X-Mshop-Checkout-Binding` względem bindingu wyliczonego z **aktualnego** `sessionHash` cookie i `NUXT_BFF_INTERNAL_SECRET` (ten sam algorytm co `meta.checkoutBinding` z account cart GET; porównanie MAC stałoczasowe). Brak, zły format albo niezgodność bindingu daje HTTP `409` `{ "error": { "code": "CHECKOUT_CONTEXT_CHANGED", "message": "…", "details": [] } }` **przed** wywołaniem Express i bez guest fallback. Brak lub niepoprawny sekret BFF daje HTTP 503 `unavailable` (fail closed). Dopiero po pozytywnej weryfikacji BFF woła Express z Bearer, `x-mshop-account-session-hash` oraz przekazanym CSRF. Body i `Idempotency-Key` idą bez zmiany; BFF nie generuje nowego klucza i **nie** ponawia automatycznie nieudanego checkoutu. Brak cookie daje `401` `{ "code": "no_account_session" }`. Nieważna sesja daje `401` `{ "code": "invalid_session" }`. BFF nie woła guest checkout i nie przekazuje ciasteczka gościa.

Storefront (`use-checkout.js`, `account-checkout-client.js`, `/checkout`): przy pierwszym udanym, niepustym `load()` przypina w pamięci composable `pinnedCheckoutContext` (`mode` oraz dla account `checkoutBinding`). Kolejne `load()` nie nadpisują pinu. Submit wykonuje świeży GET koszyka **bez** mutacji pinu, porównuje pinned z current **przed** zapisem próby, utworzeniem `Idempotency-Key` i jakimkolwiek POST; niezgodność mode/binding, błąd świeżego GET lub pusty koszyk kończy lokalnym `409 CHECKOUT_CONTEXT_CHANGED` bez account i bez guest POST. Zgodny kontekst account: POST Nuxt z session CSRF, `Idempotency-Key` w `sessionStorage` (ten sam klucz przy `NETWORK_ERROR` / timeout; nowy po zmianie payloadu) oraz `X-Mshop-Checkout-Binding` z **pinu**. Zmiana pozycji koszyka przy tej samej sesji (ten sam binding) jest dozwolona; ceny i dane zamówienia nadal waliduje Express. Guest Express POST tylko gdy pin i świeży GET są oba `guest`. Binding nie chroni przed XSS ani przed wyścigiem wielu kart tej samej sesji. **Brak automatycznego retry.**

Kolejność w transakcji: blokada doradcza właściciela, idempotencja, koszyk `FOR UPDATE`, `shop_profile` `FOR SHARE`, produkty `FOR UPDATE` po `id`. Status `unknown` daje HTTP 409 `SELLER_TAX_STATUS_UNKNOWN` i wycofuje transakcję. Brak koszyka właściciela daje HTTP 404. Sam koszyk `converted` daje HTTP 409 `CART_CONVERTED`, chyba że ten sam klucz i hash odtwarzają wcześniejszą odpowiedź. Pusty koszyk `active` daje HTTP 409 `CART_EMPTY`. Nieaktywny albo brakujący produkt daje HTTP 409 `PRODUCT_UNAVAILABLE`.

`GET /api/v1/orders/:id` zwraca szczegóły własnego zamówienia. Konto czyta `orders.user_id` z tokenu. Gość czyta `orders.session_id` równe SHA-256 jednego poprawnego `shop_guest_session`. Brak zamówienia i brak uprawnień dają HTTP 404 `NOT_FOUND` o tym samym kształcie. Niepoprawny token nie przechodzi na sesję gościa. Odpowiedź zawiera numer, status płatności i realizacji, metodę, walutę, kwoty tekstowe w groszach oraz pozycje ze snapshotu nazwy, ilości, ceny brutto, kwoty pozycji i waluty. Płatność online dodaje `payment.initializationStatus`. Nie zwraca danych billing, e-maila, telefonu, NIP-u, sprzedawcy, skrótu sesji, tokenu, identyfikatora operatora ani zdarzeń płatności. Odczyt niczego nie zapisuje i nie oznacza zamówienia jako opłaconego. Status `pending` oraz `initializationStatus` równy `unknown` albo skutek `verification_requested` bez `verification_accepted` pozostają nierozstrzygnięte.

Dla zalogowanego klienta Nuxt wystawia `GET /api/v1/orders/:id` na własnym hoście (`order-account-bff.js`). BFF czyta cookie sesji i `readAccountSession`, potem woła Express wyłącznie z Bearer — przeglądarka nie wysyła access tokenu. Brak cookie daje `401` `{ "code": "no_account_session" }`. Nieważna sesja daje `401` `{ "code": "invalid_session" }`. Odczyt nie wymaga CSRF ani Origin/Referer (jak account cart GET). Storefront (`use-order.js`, `account-order-client.js`, `/orders/:id`): najpierw Nuxt BFF; guest Express tylko przy `no_account_session`. Inne błędy sesji nie przechodzą na guest. Zamówienie innego użytkownika albo zamówienie gościa otwarte z sesją konta daje to samo neutralne HTTP 404 co brak rekordu; odpowiedź nie ujawnia tokenów, session hash ani danych billing.

Planowane później:
- `GET /orders` — lista zamówień zalogowanego klienta.
- `POST /orders/:id/cancel` — anulowanie przez klienta. Nie jest zaimplementowane. Administrator anuluje nieopłaconą gotówkę przez `POST /api/v1/admin/orders/:id/cancel`.

Checkout jest zablokowany, gdy `seller_tax_status` wynosi `unknown`.

Zapis gotówkowy jest jedną transakcją: ponowna walidacja katalogu, snapshot rozliczeniowy, snapshot katalogowy i zastosowany snapshot podatku, sumy `net_amount`, `tax_amount` i `gross_amount`, płatność `pending`, rezerwacja oraz oznaczenie koszyka jako przekonwertowanego. Nie twórz zamówienia w stanie częściowym.

`gross_amount` jest kwotą do zapłaty. Dla `standard` przy czynnym podatniku tymczasowa polityka techniczna jest w `docs/DATABASE.md`: metoda „w stu”, bez zaokrąglania wyników pośrednich. Agregacja pozycji albo stawek przed half-up ma status `OPEN — ACCOUNTANT CONFIRMATION REQUIRED`. Dla `zero_rated`, `exempt`, `not_subject` oraz przy sprzedawcy `exempt` podatek wynosi 0, a netto równa się brutto. Zamówienie nie zapisuje statusu `unknown`.

`GET /orders` obejmuje zamówienia, których `user_id` jest kontem z tokenu. Nowe zamówienie gościa zapisuje skrót `shop_guest_session` w `orders.session_id`. Sam e-mail nie jest powiązaniem właściciela. Pojedyncze zamówienie czyta `GET /api/v1/orders/:id`.

## 8. Płatności
`POST /webhooks/payments/przelewy24` przyjmuje surowe JSON przed zwykłym parserem Express. Limit body to 64 KiB. Po poprawnym podpisie webhook bierze blokadę sesyjną `71003` i w krótkiej transakcji ponownie sprawdza płatność `przelewy24`, zamówienie, walutę, kwoty, `provider_transaction_id` oraz zdarzenia `verification_requested` i `verification_accepted`. Tylko `pending` bez takiego zdarzenia i przy nieopłaconym zamówieniu commituje `verification_requested` z `provider_event_id` null. Payload ma wyłącznie teksty `sessionId`, `orderId`, `amount`, `originAmount`, `currency` i `methodId`. Dopiero po commicie webhook wywołuje `transaction/verify`, nadal trzymając blokadę sesyjną i bez blokad wierszy. Jednoznaczny sukces to odpowiedź adaptera ze statusem `success` po HTTP 200 i `responseCode` 0. Po tym HTTP, nadal pod blokadą sesyjną i już bez blokad z czasu wywołania, krótka transakcja blokuje zamówienie, płatność i rezerwacje, wstawia `verification_accepted` i ustawia płatność oraz zamówienie na `paid` razem z `provider_transaction_id`, `paid_at` i wpisem historii płatności. To daje HTTP 202 i `data.status = accepted`. Rezerwacje, ilość magazynowa i realizacja zamówienia zostają bez zmian, także gdy rezerwacje są wygasłe. Błąd dowolnego zapisu wycofuje tę transakcję. Zostaje `verification_requested`, a kolejne powiadomienie nie wywołuje weryfikacji drugi raz i nie finalizuje płatności. Zgodny stan `paid` oraz pozostałe stany terminalne dają HTTP 202 i `data.status = unchanged`. Wcześniejsze `verification_accepted` albo już zapisane `verification_declined` też daje `unchanged` i nie wywołuje P24 ponownie. Tylko dokładny `data.status` równy `success` uruchamia finalizację. Każdy inny tekst statusu, inna wielkość liter, brak statusu i niepoprawny typ zostają nierozstrzygnięte: zostaje `verification_requested`, bez `verification_declined` i bez `verification_accepted`. Lista definitywnych odmów nie jest zaimplementowana. Nieznana płatność daje HTTP 404. Konflikt powiązania daje HTTP 409. Timeout blokady, błąd odczytu, timeout, błąd sieci, błąd HTTP albo niejednoznaczna odpowiedź dają HTTP 503 i zostawiają już zatwierdzone `verification_requested`. `orderId`, `amount` i `originAmount` zostają dokładnym tekstem cyfr. Błędny JSON, pola albo podpis dają HTTP 400 i nie sięgają do bazy. Body ponad limit daje HTTP 413. Brak konfiguracji P24 daje HTTP 503. Webhook nie używa `Idempotency-Key`. Produkcyjny checkout online pozostaje wyłączony.
- `POST /payments/:id/retry` — ponowienie płatności, jeśli dozwolone. Nowa próba jest nową płatnością. Planowane.
- `POST /webhooks/payments/:provider` — inni operatorzy nie są podłączeni.
`POST /api/v1/admin/orders/:id/mark-paid` potwierdza odbiór gotówki. Wymaga `requireAuth`, `requireAdmin` i nagłówka `Idempotency-Key`. Nie dotyczy płatności online. W jednej transakcji, po blokadzie zamówienia, płatności, rezerwacji i produktów, zmniejsza `stock_quantity` o ilości aktywnych rezerwacji tego zamówienia, ustawia te rezerwacje na `consumed`, płatność i `orders.payment_status` na `paid` z `paid_at`, zostawia realizację `new`, dopisuje historię płatności oraz zdarzenie `payment_events` z `provider = manual` i `event_type = cash_received`. Ten sam klucz i to samo zamówienie zwracają zapisany wynik. Inny odcisk klucza daje HTTP 409 `IDEMPOTENCY_KEY_REUSED`. Brak zamówienia daje HTTP 404. Metoda inna niż `cash` daje HTTP 409 `NOT_CASH_PAYMENT`. Płatność inna niż jedno `pending` daje HTTP 409 `PAYMENT_NOT_PENDING`. Brak albo nieaktywna rezerwacja daje HTTP 409 `RESERVATION_NOT_ACTIVE`. Stan, który zszedłby poniżej zera, daje HTTP 409 `INSUFFICIENT_STOCK` i nie zostawia częściowych zmian. Klient bez roli `admin` dostaje HTTP 403.

`POST /api/v1/admin/orders/:id/cancel` anuluje nieopłaconą gotówkę. Wymaga tych samych uprawnień i nagłówka `Idempotency-Key`. Body jest puste. W jednej transakcji blokuje zamówienie, płatność i rezerwacje w tej samej kolejności co potwierdzenie, bez blokowania produktów. Rezerwacje przechodzą z `active` na `released`. `payments.status` i `orders.payment_status` przechodzą z `pending` na `cancelled`. Realizacja przechodzi z `new` na `cancelled`. `stock_quantity` i `paid_at` zostają bez zmian. Historia dostaje wpis płatności i wpis realizacji z `changed_by` administratora. Zdarzenie ma `provider = manual` i `event_type = cash_cancelled`. Operacja `admin.cash_cancel` jest osobna od `admin.cash_receipt`. Ten sam aktywny klucz dla innego zamówienia daje HTTP 409 `IDEMPOTENCY_KEY_REUSED`. Zamówienie online daje `NOT_CASH_PAYMENT`. Płatność inna niż `pending`, w tym `paid` i już anulowana, daje `PAYMENT_NOT_PENDING`. Realizacja inna niż `new` daje `FULFILLMENT_NOT_NEW`. Brak albo nieaktywna rezerwacja daje `RESERVATION_NOT_ACTIVE`. Po wygaśnięciu klucza statusy anulowanego zamówienia nie pozwalają wykonać operacji drugi raz. Równoległe potwierdzenie i anulowanie kończą się jednym sukcesem.

Operatorem online w MVP jest Przelewy24. Checkout online jest sandboxowy. Webhook i `transaction/verify` są podłączone. Nie ma ogólnego API integracji, outboxa ani panelu „Integracje”. Kierunek dla przyszłych dostawców jest w `docs/INTEGRATIONS.md` i nie dodaje tu endpointów. Kontrakt nadal przewiduje gotówkę, a schemat zachowuje `stripe` na później. `payments.amount` równa się `orders.gross_amount`, a `payments.currency` równa się `orders.currency`. Po utworzeniu tych pól nie zmieniamy. Webhook nie ponawia `verifyTransaction`. Stany `unknown` oraz `verification_requested` bez `verification_accepted` wymagają procedury z `docs/P24_RECONCILIATION.md`. Kod nie odzyskuje ich automatycznie.

Nie uznawaj płatności na podstawie query parametru ani powrotu klienta na stronę sukcesu. `cancelled` oznacza płatność niedoszłą. Zwrot po wpłacie to `refunded` albo `partially_refunded`.

## 9. Admin
Wdrożone trasy administracyjne to `GET /api/v1/admin/orders`, `GET /api/v1/admin/orders/:id`, `POST /api/v1/admin/orders/:id/mark-paid` i `POST /api/v1/admin/orders/:id/cancel`. Wszystkie używają `requireAuth` i `requireAdmin`. Middleware sprawdza wiersz `admin` w `user_roles`.

`GET /api/v1/admin/orders` jest odczytem. Nie zapisuje zamówień, płatności ani historii. Query przyjmuje `page` (domyślnie 1), `limit` (domyślnie 20, najwyżej 100), opcjonalne `search`, `paymentStatus`, `fulfillmentStatus`, `paymentMethod`, `sortBy` i `sortOrder`. `search` szuka fragmentu `order_number` bez rozróżniania wielkości liter. Znaki `%`, `_` i `\` są traktowane dosłownie. Filtry statusu i metody pochodzą ze sprawdzeń tabeli `orders` i działają łącznie. `sortBy` przyjmuje `createdAt` albo `orderNumber`, domyślnie `createdAt`. `sortOrder` przyjmuje `asc` albo `desc`, domyślnie `desc`. Drugi klucz to zawsze `id` w tym samym kierunku. Niepoprawna wartość daje HTTP 400 `VALIDATION_ERROR`. Brak tokenu daje HTTP 401, a konto bez roli `admin` daje HTTP 403.

Odpowiedź ma `data` oraz `meta.page`, `meta.limit`, `meta.total` i `meta.totalPages`. Pusta lista ma `total` 0 i `totalPages` 0. Element listy zawiera `id`, `orderNumber`, `createdAt`, `customer.email`, `customer.type`, `grossAmount` jako tekst w groszach, `currency`, `paymentMethod`, `paymentStatus` i `fulfillmentStatus`. Nie zwraca adresu, telefonu, NIP-u, snapshotu sprzedawcy, `user_id`, `session_id`, tokenów, kluczy idempotencji ani wierszy płatności. Zapytanie czyta wyłącznie `orders`, więc pozycje i płatności nie powielają zamówienia. `total` używa tych samych warunków co lista.

`GET /api/v1/admin/orders/:id` jest odczytem jednego zamówienia. Nie zmienia statusów, rezerwacji, magazynu ani płatności i nie woła Przelewy24. Identyfikator musi być UUID. Zły format daje HTTP 400 `VALIDATION_ERROR` zanim sprawdzi token. Brak tokenu daje HTTP 401, konto bez roli `admin` daje HTTP 403, a brak zamówienia daje HTTP 404 `NOT_FOUND`.

Odpowiedź ma `data` i puste `meta`. `data.order` pochodzi z `orders`: numer, daty, metoda, status płatności, status realizacji, kwoty tekstowe w groszach, waluta i snapshot sprzedawcy. `data.customer` bierze e-mail, typ i `customer_id` z zamówienia oraz znane pola `billing_snapshot`. Nie czyta tabeli `customers` ani `auth.users`. `data.items` pochodzi z `order_items`, łącznie z identyfikatorem produktu zapisanym na pozycji. Cena i nazwa są snapshotem, nie aktualnym katalogiem. `data.payments` to wiersze `payments` tego zamówienia: status płatności, kwota, zwrot, daty, `provider`, `provider_transaction_id` i `initialization_status` bez zmiany wartości. `unknown` i `verification_requested` nie są mapowane na inny status. `redirect_token` nie jest zwracany. `data.reservations` to `inventory_reservations` tego zamówienia. `data.history` to `order_status_history` z `changed_by` i notatką. `data.paymentEvents` to typ, dostawca, `provider_event_id`, daty utworzenia i `processed_at`. Payload zdarzenia nie jest zwracany. Jedno zamówienie jest jednym `SELECT` z podzapytaniami `json_agg`, ograniczonymi do jego identyfikatora.

Te same dwa odczyty mają trasy Nuxt o identycznych ścieżkach. Przeglądarka woła własny host z ciasteczkiem sesji i bez `Authorization`. Nuxt ustawia `Cache-Control: no-store`, czyta sesję i przy gotowej sesji wykonuje jedno `GET` do Expressa z `Authorization: Bearer` z tej sesji. Nie wysyła `X-Mshop-Internal-Secret` ani `X-Mshop-Client-Ip`. Nie sprawdza roli. Express nadal robi `requireAuth` i `requireAdmin`.

Brak sesji daje HTTP 401 `{ "error": { "code": "UNAUTHORIZED", "message": "Authentication required", "details": [] } }`. `rate_limited` daje HTTP 429 `RATE_LIMITED`. `session_pending` i `service_unavailable` dają HTTP 503 `SERVICE_UNAVAILABLE`. Lista przekazuje do Expressa tylko tekstowe `page`, `limit`, `search`, `paymentStatus`, `fulfillmentStatus`, `paymentMethod`, `sortBy` i `sortOrder`. Inne klucze są odrzucane. Wartość z listy, która nie jest tekstem, daje lokalne HTTP 400 i nie woła Expressa. Szczegóły sprawdzają UUID przed odczytem sesji. Zły identyfikator daje HTTP 400 `VALIDATION_ERROR` bez wywołania Expressa. Poprawny identyfikator bez sesji daje 401.

Sukces wymaga dokładnie `{ "data", "meta" }`. Błędy 400, 401, 403, 404 i 503 są przyjmowane tylko przy oczekiwanym kodzie i bezpiecznej kopercie. Przeglądarka dostaje stały komunikat i puste `details`, nie tekst z Expressa. Body zawierające token, ciasteczko albo sekret wewnętrzny oraz nieznany status dają HTTP 503. Limit czasu jednego odczytu to 8 sekund, bez ponowienia.

Panel nie woła `mark-paid` ani `cancel`. Te zapisy zostają bezpośrednimi trasami Expressa.

Pozostałe endpointy są planowane:
- `GET /admin/dashboard`
- CRUD `/admin/products`
- CRUD `/admin/categories`
- `PATCH /admin/orders/:id/fulfillment-status`
- `GET /admin/customers`
- `GET /admin/payments`

## 10. Paginacja i filtrowanie
Wspólny schemat czyta `page` i `limit` z query string. `page` domyślnie wynosi 1, `limit` domyślnie 20, a najwyższy `limit` to 100. Obie wartości muszą być dodatnimi liczbami całkowitymi. `offset` wynosi `(page - 1) * limit`. Katalog nie przyjmuje sortowania ani filtrów innych niż `category_id` i `product_type` przy produktach. Filtry i sortowanie listy administracyjnej są opisane w sekcji 9. Paginacja kursorowa nie jest zaimplementowana.

## 11. Idempotencja
`POST /api/v1/checkout`, `POST /api/v1/admin/orders/:id/mark-paid` i `POST /api/v1/admin/orders/:id/cancel` wymagają nagłówka `Idempotency-Key`. Udane odpowiedzi tych operacji są w `idempotency_keys`. Zapis wiersza będzie też wymagany dla:

- `POST /payments/:id/retry`
- `POST /orders/:id/cancel`

Klucz jest unikalny dla właściciela i pola `operation`, nie globalnie. Ten sam klucz i ten sam odcisk żądania zwracają zapisany wynik. Inny odcisk jest konfliktem. Gość używa skrótu sesji. Po zalogowaniu klucze gościa nie przechodzą na konto.

Webhooki nie używają tego nagłówka. Zapisują zdarzenie w `payment_events` i nie wykonują drugi raz zmiany, która ma już `processed_at`. Operacje płatnicze sprawdzają zgodność kwoty, waluty, zamówienia i statusu.

## 12. Statusy
Status płatności: `pending`, `paid`, `failed`, `cancelled`, `refunded`, `partially_refunded`.
Status realizacji: `new`, `processing`, `completed`, `cancelled`.

Nie mieszaj statusu płatności ze statusem realizacji zamówienia.
