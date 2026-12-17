-- Safepays v20 PostgreSQL schema
-- Set DATABASE_URL before starting. Production refuses file-based storage.
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY DEFAULT ('USR-' || upper(replace(gen_random_uuid()::text,'-',''))), first_name TEXT NOT NULL, last_name TEXT NOT NULL,
  email TEXT UNIQUE NOT NULL, username TEXT UNIQUE, phone TEXT UNIQUE, password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user', balance NUMERIC(20,8) NOT NULL DEFAULT 0,
  referral_earnings NUMERIC(20,8) NOT NULL DEFAULT 0,
  referral_code TEXT UNIQUE NOT NULL DEFAULT ('SAFE-' || upper(replace(gen_random_uuid()::text,'-',''))),
  referred_by TEXT, two_factor_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  phone_verified BOOLEAN NOT NULL DEFAULT FALSE, email_verified BOOLEAN NOT NULL DEFAULT FALSE,
  is_test_account BOOLEAN NOT NULL DEFAULT FALSE, is_synthetic BOOLEAN NOT NULL DEFAULT FALSE, test_run_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE users ALTER COLUMN id SET DEFAULT ('USR-' || upper(replace(gen_random_uuid()::text,'-','')));
ALTER TABLE users ALTER COLUMN username DROP NOT NULL;
ALTER TABLE users ALTER COLUMN phone DROP NOT NULL;
ALTER TABLE users ALTER COLUMN referral_code SET DEFAULT ('SAFE-' || upper(replace(gen_random_uuid()::text,'-','')));
CREATE OR REPLACE FUNCTION safepays_fill_referral_code()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.referral_code IS NULL OR BTRIM(NEW.referral_code) = '' THEN
    NEW.referral_code := 'SAFE-' || upper(replace(gen_random_uuid()::text,'-',''));
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_users_referral_code ON users;
CREATE TRIGGER trg_users_referral_code
BEFORE INSERT ON users
FOR EACH ROW EXECUTE FUNCTION safepays_fill_referral_code();
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_synthetic BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS test_run_id TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_test_account BOOLEAN NOT NULL DEFAULT FALSE;
CREATE TABLE IF NOT EXISTS transactions (
  id TEXT PRIMARY KEY DEFAULT ('TX-' || upper(replace(gen_random_uuid()::text,'-',''))), user_id TEXT NOT NULL REFERENCES users(id), type TEXT NOT NULL,
  amount NUMERIC(20,8) NOT NULL, currency TEXT NOT NULL DEFAULT 'USDT', network TEXT,
  status TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), tx_hash TEXT,
  is_synthetic BOOLEAN NOT NULL DEFAULT FALSE, test_run_id TEXT
);
ALTER TABLE transactions ALTER COLUMN id SET DEFAULT ('TX-' || upper(replace(gen_random_uuid()::text,'-','')));
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS address TEXT;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS wallet_id TEXT;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS request_key TEXT;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS locked_by TEXT;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS locked_at TIMESTAMPTZ;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS decision_by TEXT;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS decision_at TIMESTAMPTZ;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS requested_amount NUMERIC(20,8);
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS received_amount NUMERIC(20,8);
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS is_synthetic BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS test_run_id TEXT;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS team_account_id TEXT;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS support_routing_id TEXT;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS claimed_by_team_id TEXT;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS claimed_at TIMESTAMPTZ;
CREATE UNIQUE INDEX IF NOT EXISTS idx_transactions_request_key ON transactions(request_key) WHERE request_key IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_transactions_tx_hash_unique ON transactions(LOWER(tx_hash)) WHERE tx_hash IS NOT NULL AND tx_hash <> '';
CREATE INDEX IF NOT EXISTS idx_transactions_user_created ON transactions(user_id, created_at DESC);


CREATE TABLE IF NOT EXISTS ledger_entries (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), transaction_id TEXT,
  direction TEXT NOT NULL, amount NUMERIC(20,8) NOT NULL, currency TEXT NOT NULL DEFAULT 'USDT',
  balance_before NUMERIC(20,8) NOT NULL, balance_after NUMERIC(20,8) NOT NULL,
  reason TEXT NOT NULL, metadata JSONB, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE ledger_entries ADD COLUMN IF NOT EXISTS is_synthetic BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE ledger_entries ADD COLUMN IF NOT EXISTS test_run_id TEXT;
CREATE INDEX IF NOT EXISTS idx_ledger_user_created ON ledger_entries(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ledger_tx ON ledger_entries(transaction_id);
CREATE INDEX IF NOT EXISTS idx_transactions_test_run ON transactions(test_run_id,created_at) WHERE is_synthetic=TRUE;
CREATE INDEX IF NOT EXISTS idx_ledger_test_run ON ledger_entries(test_run_id,created_at) WHERE is_synthetic=TRUE;
CREATE TABLE IF NOT EXISTS synthetic_finance_runs (
  id TEXT PRIMARY KEY, target_user_id TEXT NOT NULL UNIQUE REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL, start_date DATE NOT NULL, end_date DATE NOT NULL,
  member_count INTEGER NOT NULL, transaction_count INTEGER NOT NULL, commission_rate NUMERIC(8,6) NOT NULL,
  team_account_id TEXT
);
ALTER TABLE synthetic_finance_runs ADD COLUMN IF NOT EXISTS team_account_id TEXT;
CREATE TABLE IF NOT EXISTS team_accounts (
  id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, display_name TEXT NOT NULL DEFAULT '', password_hash TEXT NOT NULL, totp_secret TEXT,
  two_factor_enabled BOOLEAN NOT NULL DEFAULT FALSE, active BOOLEAN NOT NULL DEFAULT TRUE,
  permissions JSONB NOT NULL DEFAULT '{"dashboard":true,"transactions":true,"reports":true,"wallets":true,"support":true}'::jsonb,
  wallet_limit INTEGER NOT NULL DEFAULT 0, collateral_total NUMERIC(20,8) NOT NULL DEFAULT 0,
  collateral_balance NUMERIC(20,8) NOT NULL DEFAULT 0, allow_self_disable BOOLEAN NOT NULL DEFAULT FALSE,
  commission_percent NUMERIC(5,2) NOT NULL DEFAULT 3,
  collateral_auto_pause BOOLEAN NOT NULL DEFAULT FALSE, collateral_pause_percent NUMERIC(5,2) NOT NULL DEFAULT 80,
  collateral_paused BOOLEAN NOT NULL DEFAULT FALSE,
  deposits_paused BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS staff_sessions (
  token_hash TEXT PRIMARY KEY, portal TEXT NOT NULL CHECK (portal IN ('admin','owner')),
  subject_id TEXT NOT NULL, email TEXT NOT NULL, role TEXT NOT NULL,
  permissions JSONB NOT NULL DEFAULT '{}'::jsonb,
  expires_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_staff_sessions_expiry ON staff_sessions(expires_at);
CREATE TABLE IF NOT EXISTS auth_login_throttles (
  throttle_key TEXT PRIMARY KEY, window_started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  failures INTEGER NOT NULL DEFAULT 0, blocked_until TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS staff_totp_replay (
  scope_key TEXT PRIMARY KEY, counter BIGINT NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- v30 transaction control fields
ALTER TABLE users ADD COLUMN IF NOT EXISTS username TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_lower ON users (LOWER(username));
CREATE TABLE IF NOT EXISTS site_content (
  id TEXT PRIMARY KEY, content JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS wallet_addresses (
  id TEXT PRIMARY KEY, network TEXT NOT NULL CHECK (network IN ('TRC20','ERC20')), address TEXT NOT NULL,
  label TEXT NOT NULL, active BOOLEAN NOT NULL DEFAULT TRUE, team_id TEXT, created_by TEXT NOT NULL,
  approval_pending BOOLEAN NOT NULL DEFAULT FALSE CHECK (NOT approval_pending OR NOT active),
  revision INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  use_count INTEGER NOT NULL DEFAULT 0, last_used_at TIMESTAMPTZ, UNIQUE (network,address)
);
CREATE TABLE IF NOT EXISTS deposit_intents (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), wallet_id TEXT NOT NULL REFERENCES wallet_addresses(id),
  amount NUMERIC(20,8) NOT NULL, network TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL, used_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS support_tickets (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), subject TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open', assigned_support_id TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS support_messages (
  id TEXT PRIMARY KEY, ticket_id TEXT NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  sender_role TEXT NOT NULL CHECK (sender_role IN ('user','admin')), sender_id TEXT NOT NULL,
  message TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_support_ticket_user_updated ON support_tickets(user_id,updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_support_messages_ticket_created ON support_messages(ticket_id,created_at);
CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY, action TEXT NOT NULL, actor TEXT NOT NULL,
  meta JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at DESC);


-- Owner-recorded repayments actually received into central cash for zero-collateral team capacity.
CREATE TABLE IF NOT EXISTS team_capacity_adjustments (
  id TEXT PRIMARY KEY,
  team_account_id TEXT NOT NULL REFERENCES team_accounts(id),
  amount NUMERIC(20,8) NOT NULL CHECK (amount > 0),
  reason TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_team_capacity_adjustments_team_created ON team_capacity_adjustments(team_account_id, created_at DESC);

CREATE TABLE IF NOT EXISTS team_cash_adjustments (
  id TEXT PRIMARY KEY,
  team_account_id TEXT NOT NULL REFERENCES team_accounts(id),
  amount NUMERIC(20,8) NOT NULL CHECK (amount <> 0),
  commission_amount NUMERIC(20,8) NOT NULL DEFAULT 0 CHECK (commission_amount >= 0),
  commission_percent NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (commission_percent >= 0 AND commission_percent <= 100),
  currency TEXT NOT NULL CHECK (currency IN ('USDT','TRY')),
  reason TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_team_cash_adjustments_team_created ON team_cash_adjustments(team_account_id, created_at DESC);
