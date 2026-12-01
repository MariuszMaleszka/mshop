# PROJECT HANDOFF – mshop

**Stan na:** 1 grudnia 2026 (Stage 15C.5C.7 — zamknięcie dokumentacyjne account checkout binding; audyt 15C.5C.6: **SAFE FOR MVP**)

**Cel pliku:** bezpieczne wznowienie pracy po przerwie bez czytania historii rozmów.

> W razie rozbieżności najpierw sprawdź kod i właściwy dokument (`AUTH-SESSION.md`, `API.md`, `DATABASE.md`, `ROADMAP.md`). Ten plik nie jest nowszy niż repozytorium.

## A. Stan projektu

### Snapshot Git (na moment aktualizacji handoff — 15C.5C.7)

Stan **nie** jest gwarancją bezterminową; przed pracą sprawdź `git status` i `git log -1`.

| Pole | Wartość na moment 15C.5C.7 |
| --- | --- |
| Branch | `main` |
| HEAD | `e989246` |
| Message | `Enhance checkout process with binding validation and context management` |
| Zakres w HEAD | account checkout binding (15C.5C.2–5C.5) + docs API; wcześniejszy `4541e20` = 15C.4L–T |
| Working tree przed 15C.5C.7 | czysty |
| vs `origin/main` | zsynchronizowany (0 ahead / 0 behind) |

Historia: `4541e20` zamyka storefront account flow 15C.4L–T; `e989246` dodaje checkout binding (HMAC, pin kontekstu, weryfikacja BFF). Nie traktuj wcześniejszych wzmianek o „zaległym WT” albo otwartym race checkout A→B jako statusu bieżącego dla account binding.

### Opis

Monorepo jednego sklepu internetowego (`mshop`): katalog, koszyk gościa i konta, scalanie koszyków (Express + Nuxt BFF + wywołanie po loginie), account-aware checkout gotówkowy i sandboxowy checkout online (Przelewy24), account-aware odczyt zamówienia klienta oraz odczyt zamówień administratora, sesja konta z logowaniem, dwoma slotami CSRF (challenge vs session), rotacją CSRF po reloadzie, odświeżeniem access tokenu, wylogowaniem oraz middleware nawigacyjnym panelu.

### Stos

| Warstwa | Technologia |
| --- | --- |
| Frontend | Nuxt 4.6.x, Vue 3, JavaScript (bez TypeScript) |
| Backend | Node.js + Express 5, ES modules |
| Baza / Auth | Supabase PostgreSQL + Supabase Auth (JWKS) |
| Walidacja | Zod |
| Monorepo | pnpm workspaces (`apps/web`, `apps/api`, `packages/shared`) |
| Testy | `node:test` w `pnpm test`; Vitest + `@nuxt/test-utils` w `test:nuxt` (poza CI) |
| CI | GitHub Actions: lint, format:check, test, build |

Wymagane: Node.js `>=22.22.3`, pnpm `10.34.9`.

### Architektura

- `apps/web` — UI i BFF Nuxt (CSRF challenge, login, session CSRF, logout, gate sesji, inspect sesji, cart merge, account cart, account checkout, account order GET, admin orders, middleware `admin-session`).
- `apps/api` — logika biznesowa, PostgreSQL (`pg`), JWT, role, płatności, logout i rotacja CSRF sesji, weryfikacja session CSRF na mutacjach konta / merge / checkout.
- `packages/shared` — schematy Zod i stałe, bez logiki biznesowej.
- `supabase/` — migracje SQL, seed, `config.toml`.

Express jest właścicielem logiki. Frontend nie zapisuje zamówień, płatności ani ról. Przeglądarka nie trzyma access/refresh tokenów.

### Ukończone obszary

- Fundament monorepo, CI, health API.
- Katalog publiczny, koszyk gościa i konta w Express.
- Checkout gotówkowy; sandboxowy checkout online P24; webhook `transaction/verify`; worker wygaszania rezerwacji online (15 min).
- Odczyt zamówienia klienta w Express; lista i szczegóły admin w Express + BFF Nuxt.
- Sesja konta: CSRF challenge, login, strona `/login`, inspect z przedłużeniem idle, odświeżenie access tokenu (Stage 3F.1 i 3F.2), **rotacja CSRF sesji** (BFF + layout admina), **logout** (Express + Nuxt BFF + UI w `AdminSidebar`), **middleware `admin-session`** (Stage 10) na stronach panelu.
- **Storefront account flow (15C.4F–15C.4P, audyty 15C.4M/Q):**
  - dwa sloty CSRF w `csrf-memory.js` (challenge vs session);
  - `POST /api/v1/cart/merge` Nuxt BFF + `mergeGuestCartAfterLogin` po loginie;
  - UX soft-fail merge: jednorazowy notice na `/` (`merge-notice-handoff.js`) przy `failed` / `skipped`+`missing_csrf`;
  - account cart GET/mutacje przez Nuxt BFF; guest fallback tylko `no_account_session`;
  - account checkout przez Nuxt BFF (session CSRF + Idempotency-Key, bez auto-retry);
  - account order GET przez Nuxt BFF (Bearer tylko po stronie serwera).
- **Account checkout binding (15C.5C.1–15C.5C.6) — SAFE FOR MVP / CLOSED:**
  - HMAC `meta.checkoutBinding` na account cart GET; weryfikacja `X-Mshop-Checkout-Binding` w checkout BFF przed Express;
  - pin `pinnedCheckoutContext` w closure `useCheckout`; porównanie pinned/current przed attempt, Idempotency-Key i POST;
  - Stage 15C.5C.5 naprawił lifecycle (świeży GET nie nadpisuje pinu); 15C.5C.6 audyt końcowy **SAFE FOR MVP** (85 pass / 0 fail na zestawie binding).
- Testy jednostkowe / route (Node / Vitest Nuxt): m.in. CSRF memory, merge BFF/client, merge notice handoff, account cart client, checkout BFF/client/binding, order BFF/client; panel: `/admin/orders`, `/login`, layout session CSRF, sidebar logout, middleware `admin-session`; Vitest: `shop-home-page` (notice).

### Częściowe / niezrealizowane

- **Wyścig logout × refresh** — podstawowe kolejności pokryte mock store (Stage 8); deferred: PostgreSQL, osobny `inspect` po race, E2E (sekcja 7 `AUTH-SESSION.md`).
- **Frontendowe RBAC** — brak (rola tylko w Express `requireAdmin`; middleware panelu nie sprawdza roli).
- **Brak E2E** login → merge → cart → checkout → order oraz brak pełnych testów integracyjnych Express order z bazą w CI (część testów API order jest `skip` bez DB).
- Produkcyjny checkout online — wyłączony.
- Zwrot płatności, dokumenty sprzedaży, powiadomienia, dostawa, faktury, fiskalizacja — poza MVP albo decyzja.
- Blokady checkoutu: `SELLER_TAX_STATUS_UNKNOWN`, `VAT_POLICY_NOT_CONFIRMED`; `stock_quantity = NULL` → `STOCK_UNKNOWN`.

Account checkout binding **nie** jest już otwartym gapem race A→B / account↔guest między init a submit (zamknięty w 15C.5C). Świadomie poza MVP bindingu: multi-tab race **tej samej** sesji, brak guest binding, brak E2E całej strony `/checkout`, brak testu soft-nav z ponownym użyciem tej samej instancji composable (sukces kończy się `window.location.assign`).

## B. Aktualny stan uwierzytelniania

Szczegóły: `docs/AUTH-SESSION.md`. Trasy: `docs/API.md`.

### Login

1. Strona `/login` → `POST /api/v1/auth/csrf` (bootstrap challenge cookie + sekret **challenge** CSRF w slocie challenge `csrf-memory.js`).
2. `POST /api/v1/auth/login` na hoście Nuxt z hasłem i `X-CSRF-Token` (challenge).
3. Nuxt → Express `POST /api/v1/internal/login` (sekret BFF, peer, IP klienta).
4. Po sukcesie: HttpOnly cookie sesji (`mshop_session` / `__Host-mshop_session`), tokeny tylko w PostgreSQL (AES-256-GCM), hash CSRF w DB, jawny **session** CSRF w slocie session; challenge CSRF jest czyszczony.
5. Zaraz potem: `mergeGuestCartAfterLogin` → Nuxt `POST /api/v1/cart/merge` z session CSRF; zawsze `navigateTo('/')` (login udany niezależnie od merge).
6. Soft-fail UX: `failed` lub `skipped`+`missing_csrf` → jednorazowy notice w `merge-notice-handoff.js`; `/` pokazuje stały komunikat PL bez statusów HTTP. `processed` / zwykłe `skipped` — bez notice.
7. Brak access/refresh w `localStorage` / `sessionStorage` / HTML.
8. Błędy logowania: 401 hasło, 403 CSRF, 429 rate limit, 503 niedostępność — mapowane w UI bez sekretów.

### CSRF sesji po zalogowaniu

- Dwa niezależne sloty: challenge (tylko login) vs session (merge, mutacje koszyka, checkout, logout).
- Po reloadzie sekret w pamięci znika. Layout `admin.vue` w `onMounted` (client-only) woła `ensureAccountSessionCsrf` → `POST /api/v1/auth/session/csrf` → Express rotate.
- Rotacja tylko dla sesji `ready`; nie przedłuża idle. Single-flight i reuse sekretu w tej samej karcie.
- Strony publiczne / layout sklepu **nie** bootstrappują session CSRF przy loadzie; storefront odtwarza sekret przez `ensureAccountSessionCsrf` przy mutacji / checkout / gdy merge wymaga CSRF.
- Odczyty (account cart GET, account order GET, panel) nie wymagają CSRF; mutacje wymagają session CSRF.

### Sesje i refresh

- Odczyt: `POST /api/v1/internal/account-sessions/inspect` → `inspectAndExtendAccountSession`.
- Ważny JWT (`readAccessTokenExpiry` / `jose` `decodeJwt` + `exp`) → `extendAccountSessionIdleExpiry` (idle 30 min). Absolute 12 h **nie** jest przedłużane.
- Wygasły `exp` → `refreshAccountSession`: `consumeRefreshRateLimit` → `beginAccountSessionRefresh` (pending + nowy UUID `refresh_generation`, commit przed siecią) → `refreshSupabaseSession` (8 s) → `saveRefreshedSession` (warunkowy `UPDATE`, bez `INSERT`).
- Pending młodszy niż 15 s → równoległe żądania: `session_pending` / 503; po limicie odświeżeń: `rate_limited` / 429.
- Brak retry starego refresh tokenu; spóźnione odpowiedzi nie nadpisują nowszej generacji.
- Access uznawany za ważny wyłącznie na podstawie poprawnego JWT i `exp` (obecna implementacja).

### Middleware panelu (`admin-session`)

1. Strony `/admin/*` z `definePageMeta({ middleware: 'admin-session' })`.
2. `runAdminSessionGate(useRequestFetch())` → Nuxt `GET /api/v1/auth/session` → `gateAccountSession` → `readAccountSession` / inspect.
3. Odpowiedź tylko stan (`{ code: 'ready' }` itd.) — bez tokenów.
4. 401 → `/login`; 429/503/transport → bez fałszywego wylogowania.
5. Cache inspect na jednym requestcie HTTP. Middleware = UX; **nie** RBAC.

### Logout

1. UI: „Wyloguj” w `AdminSidebar` → `submitAccountLogout` z aktualnym CSRF.
2. Nuxt `POST /api/v1/auth/logout` → Express `POST /api/v1/internal/account-sessions/logout`.
3. Express: weryfikacja CSRF, atomowe `DELETE ... RETURNING`, best-effort revoke Supabase (lokalny sukces niezależny od revoke).
4. Polityka cookie Nuxt: 200 i 5xx/transport czyszczą cookie; **403 nie czyści**.
5. Sukces UI → `navigateTo('/login')`. 403/503 → komunikat, bez fałszywego sukcesu.

### BFF (konto w storefront + panel)

Wzorzec wspólny: Nuxt czyta cookie → `readAccountSession` / inspect → Bearer **tylko** do Express. Przeglądarka nie wysyła Bearer.

| Ścieżka | Nuxt | CSRF / Origin | Guest fallback |
| --- | --- | --- | --- |
| `POST /api/v1/cart/merge` | tak | session CSRF + Origin | n/d (wymaga sesji) |
| Account cart GET | tak | nie | tylko `no_account_session` |
| Account cart mutacje | tak | session CSRF + Origin + session hash | tylko `no_account_session` |
| Account checkout POST | tak | session CSRF + Origin + session hash + Idempotency-Key + checkout binding | tylko gdy pin i świeży GET są `guest` |
| Account order GET | tak | nie | tylko `no_account_session` |
| Admin orders | tak | GET bez CSRF | n/d |

### Status etapów 15C.4F–15C.4V (zamknięte wcześniej)

| Etap | Status |
| --- | --- |
| 15C.4F–15C.4T | jak wcześniej; funkcjonalność i docs w `4541e20` |
| 15C.4U — post-commit verification | READ-ONLY; HEAD wtedy `4541e20` |
| 15C.4V — handoff po `4541e20` | docs; zastąpiony niniejszą aktualizacją 15C.5C.7 |

### Status etapów 15C.5C — account checkout binding

| Etap | Status |
| --- | --- |
| 15C.5C.1 — audyt fundamentu HMAC / sessionHash | READ-ONLY; **READY FOR IMPLEMENTATION** |
| 15C.5C.2 — emisja `meta.checkoutBinding` (cart GET BFF) | zaimplementowane; w `e989246` |
| 15C.5C.3 — weryfikacja bindingu (checkout POST BFF) | zaimplementowane; w `e989246` |
| 15C.5C.4 — przekazanie bindingu przez klienta | zaimplementowane; w `e989246` |
| 15C.5C.4R — audyt lifecycle | READ-ONLY; **BUG CONFIRMED** (nadpisanie pinu przy submit) |
| 15C.5C.5 — pin i porównanie pinned/current | zaimplementowane; w `e989246` |
| 15C.5C.6 — audyt końcowy | READ-ONLY; **SAFE FOR MVP**; testy binding **85 pass / 0 fail** |
| 15C.5C.7 — zamknięcie dokumentacyjne | ten etap (docs only) |

**Account checkout binding: SAFE FOR MVP / CLOSED.** Nie planować dalszej implementacji bindingu bez osobnej decyzji.

**Zabezpieczenia (skrót):** HMAC binding z `sessionHash` + `NUXT_BFF_INTERNAL_SECRET`; pin w closure `useCheckout`; porównanie pinned/current przed attempt / Idempotency-Key / POST; ponowna weryfikacja w BFF przed Express; Origin, CSRF, Bearer i ownership Express bez zmian roli.

**Zaimplementowane (storefront konta):** login → merge (+ notice) → account cart → account checkout (z bindingiem) → account order GET; dwa sloty CSRF; guest fallback tylko `no_account_session` (oraz guest checkout tylko przy zgodnym pinie guest).

**Przetestowane jednostkowo / Vitest:** CSRF memory, merge BFF/client, merge notice handoff, login-page, shop-home notice, account cart/checkout/order clients i BFF, checkout binding helper + pin lifecycle; panel CSRF/logout/middleware.

**Niezweryfikowane E2E / integracyjnie:** pełny przebieg login → merge → cart → checkout → order; Express order GET z prawdziwą bazą w CI (poza istniejącymi skipami).

**Odłożone (wymagają osobnej decyzji):** frontendowe RBAC; race logout×refresh na PostgreSQL; E2E runner; multi-tab race tej samej sesji; guest checkout binding.

### Ograniczenia (nadal otwarte)

- Middleware `admin-session` nie potwierdza roli admin i nie zastępuje `requireAdmin`.
- Frontendowe RBAC — deferred.
- Soft-fail merge UX — **zaimplementowany** (notice na `/`); nie jest już „cichy”.
- Account checkout binding A→B / account↔guest — **zamknięty** (15C.5C); nie mylić z multi-tab race tej samej sesji (poza MVP bindingu).
- Brak E2E pełnego przepływu konta — deferred.
- Brak pełnej integracji order GET z DB w CI — deferred.
- Race logout × refresh na prawdziwym PostgreSQL, osobny `inspect` po race oraz E2E panelu — deferred (mock store jest).
- Multi-tab: rotacja CSRF w jednej karcie unieważnia sekret w innych; brak synchronizacji między kartami; binding nie synchronizuje kart.
- Best-effort revoke: nieudane unieważnienie Auth nie cofa lokalnego skasowania wiersza.
- Produkcyjny proxy / `BFF_TRUSTED_PEERS` musi być jawnie ustawiony; pusta lista blokuje wewnętrzne wywołania.

## C. Ważne decyzje architektoniczne

Zaakceptowane wcześniej — nie tworzyć nowych w tym etapie:

1. **Supabase Auth** jest źródłem tożsamości; hasła nie leżą w naszej bazie.
2. **Tokeny poza przeglądarką** — access/refresh w `account_sessions`, zaszyfrowane; cookie niesie tylko identyfikator.
3. **Sesja konta ≠ sesja gościa** — gość: `shop_guest_session`; konto: `mshop_session` / `__Host-mshop_session`.
4. **Przelewy24** — pierwszy i jedyny operator online w MVP; Stripe nie wchodzi.
5. **`stock_quantity = NULL`** oznacza nieznany stan i blokuje checkout (`STOCK_UNKNOWN`).
6. **Rezerwacje i płatności** — online: rezerwacja 15 min od checkoutu; webhook + `verify` jest źródłem prawdy o płatności; powrót przeglądarki nie potwierdza; gotówkę potwierdza admin (`mark-paid`); anulowanie nieopłaconej gotówki: `cancel`.
7. **Blokady sprzedaży** przy niepotwierdzonym statusie podatkowym (`unknown`) i niepotwierdzonej polityce VAT (`VAT_POLICY_NOT_CONFIRMED`).
8. **Brak samodzielnego nadawania uprawnień administratora** — rola tylko w `user_roles`, sprawdzana przez Express.

Nierozstrzygnięte (nie oznaczać jako rozwiązane): status podatkowy sprzedawcy, klasyfikacja VAT produktów, `per_line` vs `per_rate` jako polityka księgowa, dokumenty sprzedaży, kasa fiskalna, retencja, hosting produkcyjny, rotacja kluczy, ograniczone konto DB.

## D. Konfiguracja i uruchamianie

1. `pnpm install` w katalogu głównym.
2. Lokalny PostgreSQL Supabase: `127.0.0.1:54322`. Migracje: `pnpm exec supabase migration up`. **Nie** używać `db reset` / `db push` bez jawnej zgody.
3. API **nie** ładuje `.env` samo — proces musi dostać zmienne (patrz `.env.example`).
4. `pnpm dev` — Nuxt `:3000`, Express `:3001`.
5. Testy: `pnpm test` (workspace), `pnpm --filter @shop/api test`, `pnpm --filter @shop/web test`, `pnpm --filter @shop/web test:nuxt`.
6. Lint / build: `pnpm lint`, `pnpm format:check`, `pnpm build`.

Wymagane do logowania, refresh, rotacji CSRF, gate sesji i logoutu (wartości lokalne, nie w repo):

- `DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_ANON_KEY` (login, refresh Auth, revoke przy logout)
- `SESSION_TOKEN_KEY`, `RATE_LIMIT_HMAC_KEY` (32 bajty base64)
- `BFF_INTERNAL_SECRET`, `BFF_TRUSTED_PEERS` (lokalnie `127.0.0.1,::1`)
- `NUXT_BFF_INTERNAL_SECRET` (ten sam sekret po stronie Nuxt)
- `WEB_ORIGIN` / origin CSRF

Nie ujawniaj ani nie commituj prawdziwych sekretów.

Ostatnie lokalne liczby (Stage 10, 28 listopada 2026): Web Node **139 pass**; Nuxt Vitest (middleware + powiązane) **38 pass**. Wcześniej Stage 8: API **362 pass / 65 skipped**. Szczegóły: `docs/TESTING.md`.

## E. Bezpieczeństwo i produkcja — blokery

- Jawna konfiguracja proxy i **`BFF_TRUSTED_PEERS`** (pusta = odrzucenie BFF).
- Rotacja i sejf dla `SESSION_TOKEN_KEY`, `RATE_LIMIT_HMAC_KEY`, `BFF_INTERNAL_SECRET`.
- Backup / restore i monitoring — nieopisane w repo.
- Ograniczone uprawnienia użytkownika DB zamiast uprzywilejowanego `pg`.
- Nierozstrzygnięte kwestie podatkowe i dokumenty sprzedaży.
- Produkcyjny checkout online wyłączony; stany P24 nierozstrzygnięte wymagają `docs/P24_RECONCILIATION.md`.
- Brak E2E (panel i pełny przepływ konta storefront); race logout × refresh bez PostgreSQL / bez osobnego `inspect` po race; middleware panelu nie zastępuje `requireAdmin`.
- CSP nie jest egzekwowane (`nuxt.config.js` bez CSP).

## F. Jak wznowić pracę po przerwie

### Dokumenty (kolejność)

1. Ten plik (`PROJECT_HANDOFF.md`)
2. `docs/AUTH-SESSION.md`
3. `docs/ROADMAP.md` (sekcja „Następny punkt wznowienia”)
4. `docs/API.md`, `docs/TESTING.md`
5. W razie potrzeby: `ARCHITECTURE.md`, `DATABASE.md`, `AGENTS.md`, `README.md`

### Kod do przejrzenia przed zmianami sesji / storefront konta

- `apps/api/src/account-session/` — zwłaszcza `inspect-and-extend-account-session.js`, `refresh-account-session.js`, `logout-account-session.js`, `rotate-account-session-csrf.js`, `verify-account-session-csrf.js`, `repository.js`
- `apps/api/src/auth/supabase-refresh.js`, `supabase-password-auth.js`, `supabase-logout.js`
- `apps/api/src/cart/routes.js`, `apps/api/src/checkout/routes.js`
- `apps/web/app/pages/login.vue`, `checkout.vue`, `orders/[id].vue`, `apps/web/app/layouts/admin.vue`, `apps/web/app/components/admin/AdminSidebar.vue`
- `apps/web/app/middleware/admin-session.js`, `apps/web/app/modules/account-login/` (`bff.js`, `ensure-session-csrf.js`, `csrf-memory.js`, `session-gate.js`)
- `apps/web/app/modules/cart/` (`merge-after-login.js`, `merge-notice-handoff.js`, `account-cart-client.js`), `checkout/account-checkout-client.js`, `checkout/checkout-binding.js`, `orders/account-order-client.js`
- `apps/web/app/composables/use-cart.js`, `use-checkout.js`, `use-order.js`
- `apps/web/server/utils/read-account-session.js`, `account-session-gate.js`, `account-logout.js`, `account-session-csrf.js`, `cart-merge-bff.js`, `cart-account-bff.js`, `cart-account-mutation-bff.js`, `checkout-account-bff.js`, `checkout-binding.js`, `order-account-bff.js`, `admin-orders-bff.js`
- `apps/web/server/api/v1/auth/session.get.js`, `cart/merge.post.js`, `cart/index.get.js`, `checkout.post.js`, `orders/[id].get.js`
- Testy: `apps/api/test/refresh-account-session.test.js`, `logout-account-session.test.js`, `rotate-account-session-csrf.test.js`, `apps/web/test/account-session-gate.test.js`, `session-gate-route.test.js`, `cart-merge-*.test.js`, `merge-notice-handoff.test.js`, `account-cart-client.test.js`, `account-checkout-*.test.js`, `checkout-binding.test.js`, `client-checkout-binding.test.js`, `checkout.test.js`, `account-order-*.test.js`, `apps/web/test/nuxt/login-page.test.js`, `shop-home-page.test.js`, `admin-*-*.test.js`

### Punkt wznowienia (po 15C.5C.7)

**Account checkout binding jest zamknięty (SAFE FOR MVP).** Nie rozpoczynaj kolejnego etapu bindingu ani refaktoryzacji tej ścieżki bez osobnej decyzji.

**Następny krok:** wybór kolejnego obszaru prac po wznowieniu projektu (handoff RO + uzgodnienie z użytkownikiem). Kolejny obszar **nie został jeszcze wybrany**.

Nie rozpoczynaj race logout × refresh na PostgreSQL, E2E, frontendowego RBAC, guest binding ani szerszego rozwoju MVP bez osobnego uzgodnienia. Storefront account flow (cart / merge / checkout + binding / order + notice) na poziomie MVP jest zamknięty (`4541e20` + `e989246`).

### Czego nie zmieniać bez ponownego audytu / zgody

- `requireAuth` / `requireAdmin` i model Bearer.
- Model pending / `refresh_generation` / absolute 12 h.
- Polityka cookie logout (403 vs 5xx) i rotacja CSRF bez przedłużania idle.
- Guest fallback wyłącznie przy `no_account_session` na ścieżkach account cart / checkout / order; guest checkout tylko przy zgodnym pinie guest.
- Semantyka checkout binding / pin kontekstu (HMAC, fail closed, brak guest binding) bez nowego zakresu.
- Blokady `SELLER_TAX_STATUS_UNKNOWN`, `VAT_POLICY_NOT_CONFIRMED`, `STOCK_UNKNOWN`.
- Produkcyjny P24, `shop_profile.seller_tax_status`, migracje bez zakresu.
- Nie obchodzić rate limitów ani BFF peer/secret.

### Decyzje wymagające użytkownika

- Jaki obszar prac wybrać po zamknięciu account checkout binding (15C.5C).
- Czy i kiedy race na PostgreSQL / `inspect` po race oraz E2E (panel i/lub login → merge → cart → checkout → order).
- Czy i kiedy frontendowe RBAC (poza obecnym middleware UX).
- Hosting, proxy, `BFF_TRUSTED_PEERS`, produkcyjne sekrety.
- Potwierdzenie księgowe VAT i dokumentów sprzedaży.
- Włączenie produkcyjnego checkoutu online (osobna zgoda).

## Zasady współpracy (skrót)

- Komunikacja po polsku; małe etapy po akceptacji.
- JavaScript only; bez nowych zależności bez uzasadnienia.
- Commit tylko na wyraźną prośbę.
- Nie rozszerzać zakresu bez zgody.
- Pełne zasady: `AGENTS.md`.

## Migracje Phase 2 (kolejność)

1. `20261117140000_identity_and_shop_profile.sql`
2. `20261117150000_catalog_categories_and_products.sql`
3. `20261117160000_carts_and_cart_items.sql`
4. `20261117170000_orders_and_status_history.sql`
5. `20261117180000_payments_and_payment_events.sql`
6. `20261117190000_idempotency_keys.sql`
7. `20261118100000_shop_profile_seller_identity.sql`
8. `20261118100100_order_seller_snapshot.sql`
9. `20261118100200_standard_vat_rates.sql`
10. `20261118100300_inventory_reservations.sql`
11. `20261119120000_payment_initialization.sql`
12. `20261120120000_order_guest_session.sql`
13. `20261120140000_account_sessions.sql`
14. `20261120160000_revoke_session_table_api_grants.sql`

Szczegóły: `docs/DATABASE.md`. Nie dodawaj migracji bez zakresu i akceptacji.
