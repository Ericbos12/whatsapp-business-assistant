-- Migration 001: Initial PostgreSQL schema for AI-Powered WhatsApp Business Assistant
-- Includes customers, conversations, messages, leads, handover requests,
-- webhook deduplication, knowledge base, and assistant settings.

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- Track applied migrations
CREATE TABLE IF NOT EXISTS schema_migrations (
  id SERIAL PRIMARY KEY,
  filename TEXT UNIQUE NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Customer profiles (strictly isolated per WhatsApp phone number / wa_id)
CREATE TABLE IF NOT EXISTS customers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  wa_id TEXT UNIQUE NOT NULL,
  phone TEXT NOT NULL,
  name TEXT,
  email TEXT,
  company TEXT,
  preferred_contact TEXT,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_customers_wa_id ON customers (wa_id);
CREATE INDEX IF NOT EXISTS idx_customers_last_seen ON customers (last_seen_at DESC);

-- Conversations (one active conversation thread per customer)
CREATE TABLE IF NOT EXISTS conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id UUID NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'needs_human', 'closed')),
  automation_paused BOOLEAN NOT NULL DEFAULT FALSE,
  welcome_sent_at TIMESTAMPTZ,
  handover_requested BOOLEAN NOT NULL DEFAULT FALSE,
  handover_reason TEXT,
  handover_notified BOOLEAN NOT NULL DEFAULT FALSE,
  handover_notified_at TIMESTAMPTZ,
  summary TEXT,
  last_message_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_conversations_customer_id ON conversations (customer_id);
CREATE INDEX IF NOT EXISTS idx_conversations_status ON conversations (status);
CREATE INDEX IF NOT EXISTS idx_conversations_last_message ON conversations (last_message_at DESC);

-- Persistent message history
CREATE TABLE IF NOT EXISTS messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  wa_message_id TEXT UNIQUE,
  direction TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound')),
  sender_type TEXT NOT NULL CHECK (sender_type IN ('customer', 'assistant', 'human_admin', 'system')),
  message_type TEXT NOT NULL DEFAULT 'text',
  content TEXT NOT NULL,
  media_id TEXT,
  media_mime_type TEXT,
  media_filename TEXT,
  transcript TEXT,
  delivery_status TEXT DEFAULT 'received',
  raw_payload JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_messages_conversation_created ON messages (conversation_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_messages_wa_message_id ON messages (wa_message_id);

-- Webhook idempotency table (prevents duplicate webhook processing)
CREATE TABLE IF NOT EXISTS processed_webhooks (
  wa_message_id TEXT PRIMARY KEY,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_processed_webhooks_time ON processed_webhooks (processed_at);

-- Structured business leads & project discovery requirements
CREATE TABLE IF NOT EXISTS leads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id UUID NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  service_category TEXT,
  project_type TEXT,
  purpose TEXT,
  has_domain BOOLEAN,
  existing_software TEXT,
  business_problem TEXT,
  features JSONB NOT NULL DEFAULT '[]'::jsonb,
  timeline TEXT,
  budget TEXT,
  summary TEXT,
  developer_contact_approved BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'discovering', 'qualified', 'handover_requested', 'contacted', 'closed')),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (conversation_id)
);

CREATE INDEX IF NOT EXISTS idx_leads_status ON leads (status);
CREATE INDEX IF NOT EXISTS idx_leads_updated_at ON leads (updated_at DESC);

-- Human handover & developer notification audit log
CREATE TABLE IF NOT EXISTS handover_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  customer_id UUID NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  reason TEXT NOT NULL,
  notification_channel TEXT,
  notification_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
  notification_error TEXT,
  resolved BOOLEAN NOT NULL DEFAULT FALSE,
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_handover_events_unresolved ON handover_events (resolved, created_at DESC);

-- Approved business knowledge base (editable via Admin UI / API)
CREATE TABLE IF NOT EXISTS knowledge_base (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT UNIQUE NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('service', 'pricing', 'faq', 'policy', 'business_info')),
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Global assistant settings (e.g., global pause, pricing guidance)
CREATE TABLE IF NOT EXISTS assistant_settings (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
