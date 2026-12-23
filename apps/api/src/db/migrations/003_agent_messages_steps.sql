-- Migration 003: Structured stateless Interactions API step persistence for agent_messages.
-- Non-destructive additive migration: preserves all existing rows and commerce/MCP tables.

ALTER TABLE agent_messages
  DROP CONSTRAINT IF EXISTS agent_messages_role_check;

ALTER TABLE agent_messages
  ADD CONSTRAINT agent_messages_role_check
  CHECK (role IN ('user', 'model', 'thought', 'function_call', 'function_result'));

ALTER TABLE agent_messages
  ADD COLUMN IF NOT EXISTS seq BIGSERIAL,
  ADD COLUMN IF NOT EXISTS turn_number INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS step_index INTEGER,
  ADD COLUMN IF NOT EXISTS step_type TEXT CHECK (
    step_type IS NULL
    OR step_type IN ('user_input', 'model_output', 'thought', 'function_call', 'function_result')
  );

CREATE INDEX IF NOT EXISTS idx_agent_messages_conv_seq
  ON agent_messages (conversation_id, seq ASC);

CREATE INDEX IF NOT EXISTS idx_agent_messages_conv_turn_seq
  ON agent_messages (conversation_id, turn_number ASC, seq ASC);
