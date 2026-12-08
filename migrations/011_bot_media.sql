-- Migration 011: Persistent per-tenant uploaded product photos (JPEG / PNG) and Demo Trigger-Only mode
CREATE TABLE IF NOT EXISTS bot_media (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id TEXT NOT NULL DEFAULT 'default' REFERENCES tenants(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png')),
  size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
  data_base64 TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_bot_media_tenant_created
  ON bot_media (tenant_id, created_at DESC);

ALTER TABLE tenants
  ADD COLUMN IF NOT EXISTS demo_trigger_only BOOLEAN NOT NULL DEFAULT FALSE;
