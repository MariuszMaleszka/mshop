# Testy

**Stan na:** 1 grudnia 2026 (dopisek Stage 15C.5C — account checkout binding; wcześniejszy pomiar Stage 10/11 nadal poniżej).

Ten plik opisuje to, co da się uruchomić z repozytorium. Nie nadaje statusu „przetestowane produkcyjnie”.

## Runnery

| Zestaw | Polecenie | Runner | CI |
| --- | --- | --- | --- |
| Cały workspace | `pnpm test` | `pnpm -r test` | tak |
| API | `pnpm --filter @shop/api test` | `node --test` | tak, przez `pnpm test` |
| Web, logika bez Vue | `pnpm --filter @shop/web test` | `node --test test/*.test.js` | tak, przez `pnpm test` |
| Web, strony Nuxt | `pnpm --filter @shop/web test:nuxt` | Vitest 5 i `@nuxt/test-utils` 4, środowisko `nuxt`, DOM `happy-dom` | nie |
| Lint i format | `pnpm lint`, `pnpm format:check` | ESLint, Prettier | tak |
| Build | `pnpm build` | Nuxt oraz `node --check` w API | tak |

`node --test` bez wzorca w `apps/web` wciąga także `test/nuxt/` i przerywa pracę na imporcie `.vue`. Dlatego skrypt `test` ogranicza się do `test/*.test.js`. Vitest obejmuje tylko `apps/web/test/nuxt/**/*.test.js`.

Playwright, jsdom i testy przeglądarkowe nie są zależnościami. Nie ma testów E2E.

## Ostatnie raportowane liczby

Z lokalnego uruchomienia Stage 10 (middleware `admin-session` + gate, 28 listopada 2026):

| Zestaw | Wynik |
| --- | --- |
| Web Node (`@shop/web` `pnpm test`) | 139 pass |
| Nuxt Vitest (middleware, orders, detail, layout CSRF, login, sidebar) | 38 pass |

Wcześniejszy pomiar Stage 8 (API):

| Zestaw | Wynik |
| --- | --- |
| logout + refresh (`logout-account-session` + `refresh-account-session`) | 27 pass |
| + rotate CSRF + `supabase-logout` | 44 pass |
| API (`@shop/api` `pnpm test`) | 362 pass, 65 skipped |

Traktuj te liczby jako wynik konkretnego lokalnego uruchomienia, nie jako trwałą gwarancję. Pliki `*.integration.test.js` w API mogą być pomijane, gdy lokalny PostgreSQL nie jest dostępny.

## Co jest pokryte

`node:test` woła funkcje i trasy z podstawionymi zależnościami. Część plików `*.integration.test.js` w `apps/api` łączy się z PostgreSQL na `127.0.0.1:54322` i używa blokady doradczej. Gdy baza nie działa, wynik zależy od danego pliku. Nie uruchamiaj `supabase db reset` ani `db push`, żeby te testy przeszły.

Account checkout binding (web, `node:test`, poza pełnym `pnpm test` gdy potrzebny wąski przebieg):

```bash
pnpm --filter @shop/web exec node --test \
  test/checkout-binding.test.js \
  test/cart-account-bff.test.js \
  test/checkout-account-bff.test.js \
  test/client-checkout-binding.test.js \
  test/account-cart-client.test.js \
  test/account-checkout-client.test.js \
  test/checkout.test.js
```

Audyt 15C.5C.6: **85 pass / 0 fail** na tym zestawie. Zakres: HMAC / sekret, emisja i weryfikacja BFF, klient, pin lifecycle (A→B, account↔guest, kolejność Idempotency-Key/POST).

Pokryte obszary, bez listy każdego pliku:

- katalog, koszyk gościa i konta, scalanie, checkout (w tym account checkout binding), kwoty, rezerwacje i ich wygaszanie;
- webhook Przelewy24 i rekonsyliacja stanów nierozstrzygniętych w testach jednostkowych;
- JWT, `requireAuth`, `requireAdmin`;
- sesja gościa, CSRF challenge, logowanie wewnętrzne i klienta BFF, strona `/login` w Vitest;
- odczyt sesji, przedłużenie bezczynności oraz odświeżenie access tokenu (`refreshAccountSession`, `refreshSupabaseSession`, `saveRefreshedSession`);
- równoległy refresh z barierą asynchroniczną, spóźniona odpowiedź po 15 s, niezgodna `refresh_generation`, brak INSERT, brak przedłużenia idle/absolute po nieudanym refresh, brak sekretów w odpowiedziach;
- wyścig logout × refresh na **mock store** (`logout-account-session.test.js`): logout w trakcie `pending` + spóźniony save (`rowCount: 0`), brak tokenów w wyniku, nieskuteczne `unknown` po usunięciu wiersza, wariant >15 s + logout, kolejność refresh save → logout, brak INSERT;
- rotacja CSRF sesji (Express + Nuxt BFF), single-flight ensure po stronie klienta, bootstrap w layoucie admina;
- wylogowanie (Express `DELETE ... RETURNING`, best-effort revoke, Nuxt BFF, polityka 403/503 cookie, klient `submitAccountLogout`, UI sidebara);
- gate sesji Nuxt (`gateAccountSession`, `GET /api/v1/auth/session`): `ready` bez tokenów, brak cookie → 401, mapowanie 429/503/transport, cache inspect na jednym requestcie, decyzja middleware 401→login / 503→allow;
- odczyt administracyjny Expressa oraz BFF Nuxt, w tym izolacja dwóch równoległych sesji i mapowanie 429 `rate_limited`;
- mapowanie statusów widoku zamówień oraz zachowanie stron `/admin/orders` i `/admin/orders/:id` w Vitest;
- middleware `admin-session` w Vitest (wywołanie middleware z mockiem `useRequestFetch`): 401→`/login`, ready allow, 503/transport bez redirectu, brak gate na `/login`.

Test integracyjny logowania bywa wrażliwy na zderzenie losowego adresu w oknie 15 minut. Jedno powtórzenie nie jest dowodem błędu produktu. Nie zmieniaj tego testu przy okazji innego zadania.

## Vitest

Testy Nuxt są w `apps/web/test/nuxt/`:

- `admin-orders-page.test.js` — prawdziwa `orders.vue`: ładowanie, sukces, 401/403/503, jedno żądanie po montowaniu, brak Bearer i sekretów;
- `admin-order-detail-page.test.js` — prawdziwa `orders/[id].vue`: ładowanie, sukces, 401/403/404/503, zły UUID bez wywołania BFF;
- `login-page.test.js` — prawdziwa `login.vue`: CSRF po mount, sukces i redirect, 401/403/429/503, awaria CSRF, blokada podwójnego submit, brak Bearer i sekretów w DOM/stanie komponentu;
- `admin-layout-session-csrf.test.js` — layout admina: bootstrap CSRF tylko po client mount, brak rotacji przy reuse sekretu, single-flight, błąd bez czyszczenia cookie i bez logoutu, brak bootstrapu w layoucie sklepu;
- `admin-sidebar-logout.test.js` — `AdminSidebar`: klik wylogowania, blokada przycisku, brak równoległych requestów, redirect `/login` po sukcesie, 403/503 bez redirectu, brak requestu bez CSRF, wyjście ze stanu loading po błędzie;
- `admin-session-middleware.test.js` — middleware `admin-session`: 401→`/login`, ready allow + montaż strony zamówień, 503 i transport bez redirectu, mount `/login` bez wywołania gate.

Powiązane `node:test` (web): `account-session-gate.test.js`, `session-gate-route.test.js`, `read-account-session.test.js`.

`fetch` / `useRequestFetch` jest zastępowany lokalnie. Express nie jest potrzebny.

Te testy nie sprawdzają:

- pełnego SSR dokumentu HTML `/admin/orders` ani jego `Cache-Control` w prawdziwym żądaniu HTTP;
- nawigacji klientowej przez router Nuxt w prawdziwej przeglądarce (middleware jest wołane w teście bezpośrednio z mockiem fetch);
- E2E w prawdziwej przeglądarce;
- roli administratora po stronie frontendu (middleware nie jest testem RBAC);
- wyścigu logout × refresh (ten scenariusz jest w `node:test` API na mock store, nie w Vitest).

## Luki przed uznaniem ścieżki za zamkniętą

- E2E: gość, checkout gotówkowy, logowanie, odczyt panelu, wylogowanie, odmowa klienta bez roli `admin`.
- Wyścig logout × refresh na prawdziwym PostgreSQL oraz osobny `inspect` po obu operacjach (podstawowe kolejności są już na mock store — `docs/AUTH-SESSION.md` §7).
- Frontendowe RBAC (middleware `admin-session` jest wyłącznie UX; Express `requireAdmin` pozostaje źródłem prawdy).
- Wywołanie `POST /api/v1/cart/merge` z Nuxt po zalogowaniu.
- Testy produkcyjnego Przelewy24. Sandbox nie jest dowodem produkcji. Produkcyjny checkout online pozostaje wyłączony.
