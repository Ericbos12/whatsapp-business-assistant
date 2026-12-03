-- Migration 007: Multi-tenant client bot architecture
-- Allows hosting multiple isolated WhatsApp business bots (each with its own Baileys session,
-- knowledge base, welcome/screening config, handover alerts, leads, conversations, and scoped Admin API key).

CREATE TABLE IF NOT EXISTS tenants (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  owner_name TEXT NOT NULL DEFAULT 'Business Owner',
  bot_role TEXT NOT NULL DEFAULT 'business customer support and enquiry assistant',
  pairing_phone TEXT,
  handover_phone TEXT,
  notification_webhook_url TEXT,
  notification_email TEXT,
  welcome_message TEXT,
  system_instructions TEXT,
  purpose_screening_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  automation_paused BOOLEAN NOT NULL DEFAULT FALSE,
  admin_api_key TEXT UNIQUE NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Seed the built-in default tenant (Eric's primary bot) if missing
INSERT INTO tenants (
  id, name, owner_name, bot_role, purpose_screening_enabled, admin_api_key, is_active
)
VALUES (
  'default',
  'Software Engineering & AI Solutions',
  'Eric',
  'software engineer and IT solutions developer',
  TRUE,
  'tenant_default_' || encode(gen_random_bytes(16), 'hex'),
  TRUE
)
ON CONFLICT (id) DO NOTHING;

-- Add tenant_id to customers and scope wa_id uniqueness per tenant
ALTER TABLE customers
  ADD COLUMN IF NOT EXISTS tenant_id TEXT NOT NULL DEFAULT 'default' REFERENCES tenants(id) ON DELETE CASCADE;

ALTER TABLE customers DROP CONSTRAINT IF EXISTS customers_wa_id_key;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'customers_tenant_wa_id_key'
  ) THEN
    ALTER TABLE customers ADD CONSTRAINT customers_tenant_wa_id_key UNIQUE (tenant_id, wa_id);
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_customers_tenant_id ON customers (tenant_id);

-- Add tenant_id to conversations
ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS tenant_id TEXT NOT NULL DEFAULT 'default' REFERENCES tenants(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS idx_conversations_tenant_id ON conversations (tenant_id, last_message_at DESC);

-- Add tenant_id to leads
ALTER TABLE leads
  ADD COLUMN IF NOT EXISTS tenant_id TEXT NOT NULL DEFAULT 'default' REFERENCES tenants(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS idx_leads_tenant_id ON leads (tenant_id, updated_at DESC);

-- Add tenant_id to handover_events
ALTER TABLE handover_events
  ADD COLUMN IF NOT EXISTS tenant_id TEXT NOT NULL DEFAULT 'default' REFERENCES tenants(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS idx_handover_events_tenant_id ON handover_events (tenant_id, resolved, created_at DESC);

-- Add tenant_id to knowledge_base and scope slug uniqueness per tenant
ALTER TABLE knowledge_base
  ADD COLUMN IF NOT EXISTS tenant_id TEXT NOT NULL DEFAULT 'default' REFERENCES tenants(id) ON DELETE CASCADE;

ALTER TABLE knowledge_base DROP CONSTRAINT IF EXISTS knowledge_base_slug_key;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'knowledge_base_tenant_slug_key'
  ) THEN
    ALTER TABLE knowledge_base ADD CONSTRAINT knowledge_base_tenant_slug_key UNIQUE (tenant_id, slug);
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_knowledge_base_tenant_id ON knowledge_base (tenant_id);

-- Scope webhook/message deduplication per tenant
ALTER TABLE processed_webhooks
  ADD COLUMN IF NOT EXISTS tenant_id TEXT NOT NULL DEFAULT 'default' REFERENCES tenants(id) ON DELETE CASCADE;

ALTER TABLE processed_webhooks DROP CONSTRAINT IF EXISTS processed_webhooks_pkey;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'processed_webhooks_pkey'
  ) THEN
    ALTER TABLE processed_webhooks ADD CONSTRAINT processed_webhooks_pkey PRIMARY KEY (tenant_id, wa_message_id);
  END IF;
END $$;
