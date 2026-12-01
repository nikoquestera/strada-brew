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
