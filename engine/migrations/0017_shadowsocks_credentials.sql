-- Shadowsocks AEAD requires a per-subscription shared key for SIP004 decryption.
-- Access to this column is restricted to the authenticated Core Worker.
ALTER TABLE client_credentials ADD COLUMN shadowsocks_password TEXT;
