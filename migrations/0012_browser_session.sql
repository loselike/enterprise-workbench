BEGIN;

CREATE TABLE pilot_browser_session (
    token_hash bytea PRIMARY KEY CHECK (octet_length(token_hash) = 32),
    account_code text NOT NULL REFERENCES pilot_directory_person(code) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL
);

CREATE INDEX pilot_browser_session_account_idx ON pilot_browser_session (account_code);
CREATE INDEX pilot_browser_session_expiry_idx ON pilot_browser_session (expires_at);

COMMIT;
