-- EC PAYS: tüm finans kayıtlarını sil, USDT/kripto varlıklarını kaldır. Yalnızca TRY kalır.
-- UYARI: Geri alınamaz. ÖNCE yedek alın:
--   pg_dump "$DATABASE_URL" > yedek-$(date +%F).sql
-- Sonra:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/purge-records-try-only.sql
BEGIN;

-- 1) Kripto cüzdanları (TRC20 / ERC20)
DELETE FROM wallet_addresses WHERE UPPER(COALESCE(network,'')) IN ('TRC20','ERC20','USDT');

-- 2) USDT ekip hesapları ve bağlı ekip kayıtları
DELETE FROM team_cash_adjustments WHERE team_account_id IN (SELECT id FROM team_accounts WHERE UPPER(COALESCE(currency,''))='USDT');
DELETE FROM team_capacity_adjustments WHERE team_account_id IN (SELECT id FROM team_accounts WHERE UPPER(COALESCE(currency,''))='USDT');
DELETE FROM team_accounts WHERE UPPER(COALESCE(currency,''))='USDT';

-- 3) Tüm finans kayıtları
DELETE FROM ledger_entries;
DELETE FROM partner_payment_sessions;
DELETE FROM deposit_intents;
DELETE FROM transactions;
DELETE FROM team_cash_adjustments;
DELETE FROM team_capacity_adjustments;
DELETE FROM synthetic_finance_runs;

COMMIT;
