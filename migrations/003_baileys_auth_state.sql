-- Migration 003: Persist Baileys WhatsApp session state in PostgreSQL
-- Allows 24/7 cloud hosting on ephemeral containers (Railway, Render, Fly.io, etc.)
-- without losing the WhatsApp link on restarts or redeploys.

CREATE TABLE IF NOT EXISTS baileys_auth_state (
  session_id TEXT NOT NULL DEFAULT 'default',
  key_id TEXT NOT NULL,
  value TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (session_id, key_id)
);

CREATE INDEX IF NOT EXISTS idx_baileys_auth_session ON baileys_auth_state (session_id);
