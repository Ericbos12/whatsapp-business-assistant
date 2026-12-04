-- Migration 009: Store each bot's plain-English One-Box training text (`brain_text`)
ALTER TABLE tenants
  ADD COLUMN IF NOT EXISTS brain_text TEXT;
