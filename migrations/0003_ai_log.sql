-- What customers ask the AI part finder and what the label reader saw (no photos stored).
CREATE TABLE ai_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  kind        TEXT NOT NULL,            -- diagnose | label
  input       TEXT,
  output      TEXT,
  matched     INTEGER NOT NULL DEFAULT 0,
  client_hash TEXT,                     -- hashed IP + day, only for rate limiting
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_ai_log_client ON ai_log(client_hash, created_at);
