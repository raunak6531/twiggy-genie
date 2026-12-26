-- Migration 004: User-controlled preference memory opt-out and reset cutoff on users.
-- Non-destructive additive migration: zero new tables, preserves all existing rows and order history.

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS preference_memory_enabled BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS preference_memory_reset_at TIMESTAMPTZ;
