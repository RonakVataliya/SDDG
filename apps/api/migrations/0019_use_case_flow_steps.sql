-- 0019 Use case descriptions in the lecture form: an alternate or exception flow branches from a numbered step of
-- the basic flow (at_step; null: at any step). Preconditions and postconditions are rows of their own kinds.
-- Also in schema.sql. Safe to run again.
ALTER TABLE use_case_flows ADD COLUMN IF NOT EXISTS at_step int;
