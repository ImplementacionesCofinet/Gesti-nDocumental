\set ON_ERROR_STOP on
CREATE TABLE invoice_records (id text PRIMARY KEY, workflow_state jsonb NOT NULL);
INSERT INTO invoice_records VALUES
  ('changed', '{"returnReasonCategory":"Mala asignación","returnEvents":[{"category":"Mala asignación","detail":"original"},{"category":"Área no corresponde","detail":"existing"}],"other":"before"}'),
  ('untouched', '{"returnEvents":[{"category":"Otra"}]}'),
  ('nonarray', '{"returnReasonCategory":"Mala asignación","returnEvents":"unexpected"}');

\ir ../drizzle/postgres/0010_rename_return_category.sql

DO $$
BEGIN
  IF (SELECT workflow_state FROM invoice_records WHERE id = 'changed') <>
     '{"returnReasonCategory":"Área no corresponde","returnEvents":[{"category":"Área no corresponde","detail":"original"},{"category":"Área no corresponde","detail":"existing"}],"other":"before"}'::jsonb
    OR (SELECT workflow_state FROM invoice_records WHERE id = 'nonarray') <>
       '{"returnReasonCategory":"Área no corresponde","returnEvents":"unexpected"}'::jsonb
    OR (SELECT count(*) FROM migration_0010_return_category_backup) <> 2
  THEN RAISE EXCEPTION 'Migración incorrecta'; END IF;
END $$;

UPDATE invoice_records
SET workflow_state = jsonb_set(
  jsonb_set(workflow_state, '{other}', '"after"'),
  '{returnEvents}', workflow_state->'returnEvents' || '[{"category":"Área no corresponde","detail":"new"}]'::jsonb
)
WHERE id = 'changed';

\ir ../drizzle/rollback/0010_rename_return_category.sql

DO $$
BEGIN
  IF (SELECT workflow_state FROM invoice_records WHERE id = 'changed') <>
     '{"returnReasonCategory":"Mala asignación","returnEvents":[{"category":"Mala asignación","detail":"original"},{"category":"Área no corresponde","detail":"existing"},{"category":"Área no corresponde","detail":"new"}],"other":"after"}'::jsonb
    OR (SELECT workflow_state FROM invoice_records WHERE id = 'untouched') <>
       '{"returnEvents":[{"category":"Otra"}]}'::jsonb
    OR (SELECT workflow_state FROM invoice_records WHERE id = 'nonarray') <>
       '{"returnReasonCategory":"Mala asignación","returnEvents":"unexpected"}'::jsonb
  THEN RAISE EXCEPTION 'Reversión incorrecta'; END IF;
END $$;
