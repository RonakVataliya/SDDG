-- 0018 Use case descriptions (Analysis stage): basic, alternate and exception flows per use case. A use case is known
-- by its name in the project's latest Use Case diagram. use_case and flow_text are encrypted (core/db.SECRET).
-- Also in schema.sql; here so a database made from an older schema.sql gets it. Safe to run again.
CREATE TABLE IF NOT EXISTS use_case_flows (
  id text PRIMARY KEY,
  project_id text NOT NULL REFERENCES projects ON DELETE CASCADE,
  use_case text NOT NULL,
  kind text NOT NULL, flow_text text NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY);
CREATE INDEX IF NOT EXISTS use_case_flows_project_idx ON use_case_flows (project_id, seq);
ALTER TABLE use_case_flows ENABLE ROW LEVEL SECURITY;
