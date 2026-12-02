-- Migration 005: Add purpose_status column to conversations for business vs. personal screening

ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS purpose_status TEXT;
