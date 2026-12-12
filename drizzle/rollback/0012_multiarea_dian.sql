BEGIN;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM app_users WHERE area IS NULL) THEN
    RAISE EXCEPTION 'No se puede revertir: app_users.area contiene valores NULL. Revise y concilie esas cuentas antes de continuar.';
  END IF;
  IF EXISTS (SELECT 1 FROM app_user_areas GROUP BY user_email HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'No se puede revertir: hay usuarios con varias áreas. Preserve y concilie esas asignaciones antes de continuar.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM app_users u LEFT JOIN app_user_areas a ON a.user_email = u.email
    WHERE coalesce(a.area, '') <> btrim(coalesce(u.area, ''))
  ) THEN
    RAISE EXCEPTION 'No se puede revertir: hay áreas nuevas distintas de la columna heredada. Preserve y concilie las asignaciones antes de continuar.';
  END IF;
END $$;

ALTER TABLE app_users ALTER COLUMN area SET NOT NULL;
DROP TABLE app_user_areas;
DROP TABLE dian_report_confirmations;

COMMIT;
