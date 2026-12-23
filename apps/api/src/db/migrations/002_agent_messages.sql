-- Migration 002: Additive conversation metadata & message history for Gemini Genie agent.
-- Non-destructive: never modifies or recreates existing user, catalog, cart, or order data.

ALTER TABLE agent_conversations
  ADD COLUMN IF NOT EXISTS title TEXT,
  ADD COLUMN IF NOT EXISTS active_constraints JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS last_interaction_id TEXT,
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + interval '24 hours');

CREATE TABLE IF NOT EXISTS agent_messages (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id  UUID NOT NULL REFERENCES agent_conversations(id) ON DELETE CASCADE,
  user_id          UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role             TEXT NOT NULL CHECK (role IN ('user', 'model', 'function_call', 'function_result')),
  content          TEXT,
  tool_name        TEXT,
  tool_call_id     TEXT,
  payload          JSONB,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_agent_messages_conv_created
  ON agent_messages (conversation_id, created_at ASC, id ASC);

CREATE INDEX IF NOT EXISTS idx_agent_messages_user_created
  ON agent_messages (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_agent_conversations_expires
  ON agent_conversations (expires_at);
