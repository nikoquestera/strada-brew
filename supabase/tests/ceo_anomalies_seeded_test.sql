-- Seeded anomaly test. Everything runs inside one DO block that ends with RAISE EXCEPTION,
-- so the whole transaction rolls back: no test data is ever left in the database.
-- Expected first run: V1 5, V2 1, V3 1, D1 1, R1 1, B1 2, B2 1, S1 1, S2 2, M1 1, X1 1. Second run: all 0.
DO $$
DECLARE
  d date := date '2024-01-29';  -- Monday, before any real synced data
  day date; i int; r record;
  first_run text := ''; second_run text := ''; total2 int := 0;
  pay_cash jsonb := '{"payments":[{"code":"CASH","amount":100000}],"discounts":[]}';
  pay_qris jsonb := '{"payments":[{"code":"QRIS","amount":100000}],"discounts":[]}';
BEGIN
  INSERT INTO stores (name, is_active, sort_order, code, pos, entity, include_in_ceo, hours)
  VALUES ('TESTX', false, 999, 'TESTX', 'quinos', 'KTN', true,
    '{"mon":[["07:00","22:00"]],"tue":[["07:00","22:00"]],"wed":[["07:00","22:00"]],"thu":[["07:00","22:00"]],"fri":[["07:00","22:00"]],"sat":[["07:00","22:00"]],"sun":[["07:00","22:00"]]}');

  -- 28 normal days: 40 bills/day (A and B alternate), 20% cash, 1 void per cashier with a reason
  FOR day IN SELECT generate_series(d - 28, d - 1, interval '1 day')::date LOOP
    FOR i IN 0..39 LOOP
      INSERT INTO pos_bills (pos, store_code, bill_id, business_date, open_at, close_at, cashier_code, gross, discount, net, payment_summary, is_void)
      VALUES ('quinos', 'TESTX', 'H' || day || '-' || i, day,
        (day + time '07:00' + i * interval '20 min') AT TIME ZONE 'Asia/Jakarta',
        (day + time '07:10' + i * interval '20 min') AT TIME ZONE 'Asia/Jakarta',
        CASE WHEN i % 2 = 0 THEN 'A' ELSE 'B' END, 100000, 0, 100000,
        CASE WHEN i % 5 = 0 THEN pay_cash ELSE pay_qris END, false);
    END LOOP;
    INSERT INTO pos_voids (pos, store_code, business_date, cashier_code, bill_id, amount, reason, source_key)
    VALUES ('quinos','TESTX',day,'A','HV'||day||'A',100000,'stok habis','hA'||day), ('quinos','TESTX',day,'B','HV'||day||'B',100000,'stok habis','hB'||day);
  END LOOP;

  -- menu: item X sold 10/day until 7 days before d, then nothing; item Y steady (so the store has recent data)
  FOR day IN SELECT generate_series(d - 34, d, interval '1 day')::date LOOP
    IF day <= d - 7 THEN
      INSERT INTO pos_menu_daily (pos, store_code, business_date, item_code, item_name, qty, gross, discount, net)
      VALUES ('quinos','TESTX',day,'X','Item X',10,450000,0,450000);
    END IF;
    INSERT INTO pos_menu_daily (pos, store_code, business_date, item_code, item_name, qty, gross, discount, net)
    VALUES ('quinos','TESTX',day,'Y','Item Y',5,200000,0,200000);
  END LOOP;

  -- bad day d
  FOR i IN 0..11 LOOP  -- cashier A, 07:00–10:50, all cash  → B2; then nothing until 14:00 → S2
    INSERT INTO pos_bills (pos, store_code, bill_id, business_date, open_at, close_at, cashier_code, gross, discount, net, payment_summary, is_void)
    VALUES ('quinos','TESTX','D-A'||i, d, (d + time '07:00' + i * interval '20 min') AT TIME ZONE 'Asia/Jakarta',
      (d + time '07:10' + i * interval '20 min') AT TIME ZONE 'Asia/Jakarta', 'A', 100000, 0, 100000, pay_cash, false);
  END LOOP;
  FOR i IN 0..2 LOOP   -- cashier B, 14:00–14:50, then nothing until close → S2
    INSERT INTO pos_bills (pos, store_code, bill_id, business_date, open_at, close_at, cashier_code, gross, discount, net, payment_summary, is_void)
    VALUES ('quinos','TESTX','D-B'||i, d, (d + time '14:00' + i * interval '20 min') AT TIME ZONE 'Asia/Jakarta',
      (d + time '14:10' + i * interval '20 min') AT TIME ZONE 'Asia/Jakarta', 'B', 100000, 0, 100000, pay_qris, false);
  END LOOP;
  INSERT INTO pos_bills (pos, store_code, bill_id, business_date, open_at, close_at, cashier_code, gross, discount, net, payment_summary, is_void) VALUES
    ('quinos','TESTX','D-DISC', d, (d + time '08:01') AT TIME ZONE 'Asia/Jakarta', (d + time '08:05') AT TIME ZONE 'Asia/Jakarta', 'A', 100000, 60000, 40000,
       '{"payments":[{"code":"CASH","amount":40000}],"discounts":[{"code":"DISC 60%","amount":60000}]}', false),            -- D1
    ('quinos','TESTX','D-STAFF', d, (d + time '08:11') AT TIME ZONE 'Asia/Jakarta', (d + time '08:15') AT TIME ZONE 'Asia/Jakarta', 'A', 100000, 30000, 70000,
       '{"payments":[{"code":"CASH","amount":70000}],"discounts":[{"code":"DISC 30% STAFF","amount":30000}]}', false),       -- exempt: must NOT fire D1
    ('quinos','TESTX','D-NEG', d, (d + time '14:31') AT TIME ZONE 'Asia/Jakarta', (d + time '14:35') AT TIME ZONE 'Asia/Jakarta', 'B', -50000, 0, -50000, pay_qris, false), -- R1
    ('quinos','TESTX','D-LONG', d, (d + time '04:10') AT TIME ZONE 'Asia/Jakarta', (d + time '10:50') AT TIME ZONE 'Asia/Jakarta', 'A', 100000, 0, 100000, pay_cash, false), -- B1 open 400 min (floor 360)
    ('quinos','TESTX','D-LATE', d, (d + time '23:20') AT TIME ZONE 'Asia/Jakarta', (d + time '23:30') AT TIME ZONE 'Asia/Jakarta', 'B', 100000, 0, 100000, pay_qris, false); -- B1 after close
  FOR i IN 0..4 LOOP   -- 5 voids after payment by A, no reason → V1 ×5, V2, V3
    INSERT INTO pos_bills (pos, store_code, bill_id, business_date, close_at, cashier_code, gross, discount, net, payment_summary, is_void)
    VALUES ('quinos','TESTX','D-VOID'||i, d, (d + time '09:00') AT TIME ZONE 'Asia/Jakarta', 'A', 100000, 0, 100000, pay_cash, true);
    INSERT INTO pos_voids (pos, store_code, business_date, cashier_code, bill_id, amount, reason, stage, source_key)
    VALUES ('quinos','TESTX',d,'A','D-VOID'||i,100000,NULL,'after_payment','dv'||i);
  END LOOP;
  INSERT INTO sync_runs (source, store_code, started_at, status, error)
  VALUES ('quinos', 'TESTX', (d + time '10:00') AT TIME ZONE 'Asia/Jakarta', 'error', 'seeded test failure');  -- X1

  PERFORM ceo_rebuild_daily(d - 34, d);
  FOR r IN SELECT * FROM ceo_detect_anomalies(d, d) LOOP first_run := first_run || r.rule_code || '=' || r.inserted || ' '; END LOOP;
  FOR r IN SELECT * FROM ceo_detect_anomalies(d, d) LOOP second_run := second_run || r.rule_code || '=' || r.inserted || ' '; total2 := total2 + r.inserted; END LOOP;

  RAISE EXCEPTION 'SEEDED TEST (rolled back) | run1: % | run2: % | run2 total: % | queue rows for TESTX: %',
    first_run, second_run, total2,
    (SELECT string_agg(rule_code || ':' || title, ' ;; ' ORDER BY rule_code) FROM review_queue WHERE store_code = 'TESTX' OR detail ->> 'error' = 'seeded test failure');
END $$;
