# CEO Dashboard — changelog

## Step 1 · Schema (applied to production DB 2026-12-01)
- 5 migrations `supabase/migrations/20261201_ceo_0[1-5]_*.sql`, applied one by one with `supabase db query --linked -f` (each in a transaction).
- **Do NOT run `supabase db push`**: the remote migration history is empty, so it would re-run every old migration (incl. the `brew_users` role seed).
- Finance safety: `stores.is_active` untouched; CEO views use `stores.include_in_ceo` (SMS = false). SEMARANG added with `is_active=false`.
  Verified finance's active-store list identical before/after; daily_revenue / abnormal_transactions / brew_users counts unchanged.
- `abnormal_transactions` not migrated; will be unioned into the review queue by a view in step 4.

## Step 2 · sync-quinos (in progress)
- `sync/quinos.ts`: env-only credentials, incremental with 2-day lookback, `--backfill`, `--dry-run`, `--dump-raw`.
- Detail endpoint is `getTransactionDetailReport/{date}/{store}/` (the from/to form returns `[]`).
- Net sales = subtotal − discount. Verified to the rupiah vs Quinos summary: BSD 2026-11-30 Rp 5.248.250, MKG 2026-11-29 Rp 1.222.000.
- First real write: BSD 2026-11-30 → 38 bills / 258 lines / 71 menu rows; re-run produced no duplicates.
- Open: item category (needs item master), line-level voids (needs Quinos cancel/void report), backfill from 2025-01-01 not yet run.

## Step 3 · sync-solis (dry-run verified, not yet written to DB)
- `sync/solis.ts`: plain HTTP form login (no Playwright), cheerio table parsing, payment list + cancel/void in 7-day windows
  (fails if ≥ 4,990 rows), menusales per day. Never calls `report_export` (it emails reports).
- Daily net sales = menusales Total (subtotal + additional − item disc − bill disc). SEMARANG 2026-11-30 = Rp 19.641.500.
- Payment list: on split-payment bills `Amount` repeats the whole bill; per-payment share is `Total`. Reconcile on footer Total.
  Footer `Amount` is Rp 328.000 lower than the sum of distinct bill amounts for 1–7 Nov 2026 — unexplained, not used.
- pos_bills.net is null for Solis (no per-bill net in the reports).
- Dev dependency added: cheerio.

## Step 4 · Views, anomaly job, review queue, daily brief (applied 2026-12-01)
- Migrations 06–08: `ceo_bill_facts`, `ceo_sales_daily`, `ceo_cashier_daily`, `ceo_menu_daily`, `review_queue_all`
  (CEO queue + finance `abnormal_transactions`, read-only union — finance table untouched), `ceo_detect_anomalies()`,
  daily summary tables `ceo_store_day` / `ceo_cashier_day` rebuilt per range by `ceo_rebuild_daily()`
  (full-history views timed out over the API; materialized views can't refresh a range).
- Rules live: V1 V2 V3 D1 R1 B1 B2 S1 S2 M1 X1. Not yet: V4, D2 (no line-void / open-price data), F1 (step 6), Q1/N1 (step 9).
- Seeded test `supabase/tests/ceo_anomalies_seeded_test.sql`: runs in one transaction that always rolls back.
  Every rule fires as expected on run 1; run 2 inserts 0.
- Real data, Oct 2026 (BSD + SEMARANG): run 1 → 153 items, run 2 → 0. Noise floors added: B1 ≥ 6 h open (21% of BSD bills
  are open ≥ 2 h — normal dine-in), B2 ≥ 10 pts above outlet mean.
- Jobs: `sync/anomalies.ts` (7-day chunks), `sync/rebuild-daily.ts`, `sync/daily-brief.ts` (preview by default; `--send`
  needs RESEND_API_KEY + CEO_BRIEF_TO). Quinos/Solis syncs now rebuild the daily tables for the range they pulled.
- D1 policy (Niko, 2026-12-01): cap 20%; codes matching `%STAFF%` exempt (`exempt_code_patterns`). Oct 2026 D1: 83 → 0 (all were staff discounts). `DISC OWNER` (~30%) is NOT exempt and will fire.
  S1 is closed-days only; intraday pace check comes with the Hari Ini page.

## Step 5 · Pages (verified in browser with real data, 2026-12-01)
- `/dashboard/ceo` Hari Ini (review queue with Acknowledge / Resolve / Jadikan tugas, freshness strip, per-store tiles
  with bullet bar vs target or 4-week same-weekday average, pace vs same hour), `/performa` (sortable ranking, group trend
  vs comparison, store × hour heatmap), `/kasir` (cashier table with in-store 2σ outliers, void timeline, discount log),
  `/tugas` (kanban + quick add), `/bill/[pos]/[store]/[bill]` (receipt drill-down).
- Own shell `src/components/ceo/CeoShell.tsx` (DashboardShell untouched). Global filter bar state lives in the URL.
- Access: layout allows brew_users role `ceo` or `admin`; data is also RLS-protected (`is_ceo_viewer()`).
  Login: one added line routes role CEO → /dashboard/ceo; other roles unchanged.
- Migration 09: `ceo_hourly()`, `ceo_pace()` (security invoker). Dependency: recharts.
- `next build` passes. Signed-out visit to /dashboard/ceo/* redirects to /login.
- Not yet: no ceo/admin user exists, so pages haven't been viewed with data; "Tugas saya" on other modules' home
  not added (would touch other modules).
- Browser check (niko@stradacoffee.com, admin): Hari Ini / Performa / Kasir / Tugas / receipt load with real data;
  figures match the DB (30 Nov BSD Rp 5.248.250, SEMARANG Rp 19.641.500; Oct BSD −5,5% and SEMARANG −4,3% vs Sep).
  Queue → "Jadikan tugas" → Tugas → receipt tested end to end, then undone. 375 px: no horizontal overflow.
- Fixes from the check: M1 ignores Rp 0 modifier lines; queue sorted high-first with true total; stores with no data
  show "—" (not Rp 0) and fold into one line on Hari Ini; page title "BREW · Command Center".

## Data load · backlog · step 6 deferred (1 Dec 2026)
- Quinos backfill 2025-01-01..2026-11-30 complete; every store-day matches the Quinos summary to the rupiah.
  One DNS error stopped SMB at 2025-09-12; resumed and matched. Daily tables rebuilt; detection run over all history.
- Review backlog: 6,984 open items with business_date before 1 Nov 2026 set to `dismissed`
  (resolution_note `auto-archive: backlog >30 hari`, reversible). 584 recent items remain open.
- Time zone: all date logic uses WIB (UTC+7) from the absolute clock; POS times stored with +07:00. Independent of laptop TZ.
- Step 6 (Accurate) deferred: the only live token is Finance's (Selena). Accurate rotates refresh tokens, so a second
  consumer refreshing it would invalidate Finance's copy and Finance's code then deletes the row. Needs a separate
  OAuth grant for the sync (e.g. Niko connects once) before any Accurate work.

## Step 7 · Menu & Produk (1 Dec 2026)
- Page `/dashboard/ceo/menu`: menu engineering per group (Minuman/Makanan/Kue) — Star/Plowhorse/Puzzle/Dog with
  Kasavana–Smith cuts (popularity ≥ 70% of equal share; average price vs weighted average as a stand-in for margin
  until recipe cost exists); movers vs previous equal period; attach rate (drink bills that also have food / cake);
  items not sold in the last 14 days (sold in the 90 days before).
- Migration 11: `ceo_menu_groups` (item-code prefix → group for Quinos, category → group for Solis; editable table),
  `ceo_menu_group()`, `ceo_menu_items()`, index on `pos_menu_daily (store_code, business_date)`,
  `ceo_attach_day` + `ceo_rebuild_attach()` (pre-computed, called from `rebuildDaily`; one-off `sync/rebuild-attach.ts`).
- Items are merged on name across POS (Quinos and Solis codes differ); "Add …" items count as Add-on.
- Limits: Semarang has no attach rate (Solis gives no per-bill lines). MKG and SMB Gold Lounge show 0% food attach (no
  Makanan items sold there in Nov). Unmapped prefixes fall into "Lainnya".
- Browser check: Nov 2026 loads under the API timeout; no duplicate items; 375 px no horizontal overflow.

## Step 8 · Tanya Strada assistant (1 Dec 2026)
- Floating "Tanya Strada" button on every /dashboard/ceo page (`src/components/ceo/AssistantPanel.tsx`); the panel
  sends the page name and its URL filters (period, outlets) as context.
- `POST /api/ceo/assistant` → `src/lib/ceo/assistant/agent.ts`: Claude API tool loop (`@anthropic-ai/sdk`), model from
  `CEO_ASSISTANT_MODEL` (default `claude-sonnet-5-5`), effort medium, server-side refusal fallback (`fallbacks: "default"`),
  system prompt + tools cached. Gate: signed in + `is_ceo_viewer()`; all reads use the user's client (RLS).
- Tools (`src/lib/ceo/assistant/tools.ts`), read-only and whitelisted, no free-form SQL:
  `query_metrics` (ceo_sales_daily, ceo_cashier_daily, ceo_menu_daily, ceo_attach_day, review_queue_all; listed dims and
  measures only; sum/avg/min/max/count; group by dims, date, month, weekday; range caps per view), `get_bill`,
  `list_review_items`, `draft_task` (not saved — the panel shows "Simpan tugas", which calls the existing createTask action).
- Every answer lists its source (view + filters) with a "lihat data" link to the same filtered page. The prompt forbids
  estimates; missing data → "belum tersedia" (Accurate, reviews, mentions, SOP docs, SMS).
- Migration 12: `assistant_log` (question, answer, tool calls, tokens, duration, error, rating for review).
- Not built: `search_docs` (needs the Drive ingest + pgvector `docs_chunks`; no docs connected yet).
- Test set `tests/assistant/questions.json` (DRAFT — spec says Niko and Evani write the final 30; expected values from
  SQL on fixed past dates) + runner `npx tsx tests/assistant/run.ts`. Result: **30/30** (first run 29/30: q24 had a tied,
  meaningless expected value — SMB had 0 voids — and was replaced). Full run ≈ 200k input / 14k output tokens.
- Browser check: panel on Performa with BSD/Nov filter answered from the page context, showed source + link, and a task
  draft (not saved); the question was written to assistant_log.
- Deploy needs `ANTHROPIC_API_KEY` (and optionally `CEO_ASSISTANT_MODEL`) in Vercel.
- Seen while testing: Quinos outlets show 0 voids — the Quinos sync has no line-void report yet (known open item, V4).

## Step 9 · Reviews + mentions (1 Dec 2026)
- Migration 13: `reviews` (dedupe hash, Claude sentiment/themes/severity, reply draft, replied), `review_snapshots`
  (daily rating + count), `mentions` (URL-hash dedupe, relevance, sentiment, needs_response), rules RV1 / MN1,
  Google place_id per store in `stores.gbp_location_id` (SMB GOLD LOUNGE has none).
- `sync/mentions.ts`: Google News RSS + GDELT DOC API (no key) → Claude Haiku 5.5 relevance/sentiment
  (`sync/lib/classify.ts`, structured output). Relevant negative / needs-response → review_queue MN1.
  First run: 26 saved, 9 relevant (press about Strada / Evani), 0 flagged. GDELT throttles: 6 s between calls.
- `sync/reviews.ts`: Places Details (legacy), 5 newest reviews + rating per store, Claude classification and reply
  draft; ≤3★ or hygiene / food-safety / staff-conduct → review_queue RV1 (high if sensitive or ≤2★); overflow warning
  when all 5 are new. `ReviewProvider` interface for the layer-2 backfill (Outscraper/SerpApi) — not wired.
  **Not run against Google yet: `GOOGLE_PLACES_API_KEY` is not set** (script exits cleanly). Classifier tested on two
  sample reviews (hair in croissant + rude cashier → high/sensitive; 5★ → low).
- Page `/dashboard/ceo/reputasi` (Pelanggan & Reputasi): rating per store with Δ over the period, review counts,
  ≤3★, theme bars (negative share), mentions feed, unanswered reviews (lowest first) with editable Claude draft,
  "Salin balasan", "Buka di Google Maps", "Tandai sudah dibalas" (no GBP — replying happens in Maps).
- Hari Ini: the two placeholder cards now show new reviews (7 days) and latest mentions. Freshness strip: Mentions
  connected; Reviews connected once the Places key exists.
- Mobile nav: 6 items, one-word labels. Instagram Graph API not built (needs a Meta token for the business account).

## Scheduling + blank-page fix (1 Dec 2026)
- Pages looked blank on 1 Dec: default period "Bulan ini" = only today, and nothing had synced today. Default now opens
  on the previous month on the 1st–2nd. Today's data loaded (all stores match Quinos/Solis).
- Hourly sync on Niko's Mac (interim, no push): `scripts/ceo/sync-hourly.sh` via launchd
  `~/Library/LaunchAgents/com.strada.brew.ceo-sync.plist` (copy in `scripts/ceo/`). Every hour at :05, works
  07–24 WIB + 02 WIB; Quinos → Solis → anomalies, mentions every 3 h; lock file prevents overlap; log `_private/sync-cron.log`.
  Only runs while the Mac is awake (missed runs fire on wake). Tested via launchctl kickstart: exit 0.
  Remove: `launchctl bootout gui/$(id -u)/com.strada.brew.ceo-sync`.
- `.github/workflows/ceo-sync.yml` prepared (not pushed): same schedule in the cloud once on main + repo secrets.

## Customer complaints → tasks automatically (1 Dec 2026)
- Decision (Niko): every customer complaint must be fixed, so it becomes a task without a tap.
- Reviews: ≤3★, negative tone, med/high severity, or sensitive (hygiene / food safety / staff conduct) — including a
  4–5★ review that contains a complaint → `ceo_tasks` (source `review`), outlet set, due +1 day if high else +3 days,
  detail = the review text + "perbaiki, lalu balas di Reputasi". Positive reviews: no task, replied on Reputasi.
- Mentions: relevant and negative or needing a response → task (source `mention`).
- System anomalies (voids, discounts, etc.) stay one-tap "Jadikan tugas" from Hari Ini.
- Migration 14: `ceo_tasks.source` allows `review` / `mention`; unique (source, source_id) so re-runs never duplicate.
- Tested: rule on sample ratings; two calls → one task (high, due tomorrow); test row removed.
- People-raised issues from WA groups: still open (forward-to-BREW-number idea).
