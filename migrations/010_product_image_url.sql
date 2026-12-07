-- Migration 010: Optional product photo URL for WhatsApp image sending
ALTER TABLE products
  ADD COLUMN IF NOT EXISTS image_url TEXT;
