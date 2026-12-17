ALTER TABLE client_credentials ADD COLUMN trojan_hash TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_client_credentials_trojan_hash ON client_credentials(trojan_hash) WHERE trojan_hash IS NOT NULL;
