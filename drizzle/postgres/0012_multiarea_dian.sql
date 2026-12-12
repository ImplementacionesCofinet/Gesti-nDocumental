BEGIN;

CREATE TABLE app_user_areas (
  user_email text NOT NULL,
  area text NOT NULL,
  CONSTRAINT app_user_areas_user_email_area_pk PRIMARY KEY (user_email, area),
  CONSTRAINT app_user_areas_area_check CHECK (area = btrim(area) AND area <> ''),
  CONSTRAINT app_user_areas_user_email_app_users_email_fk
    FOREIGN KEY (user_email) REFERENCES app_users(email) ON DELETE CASCADE
);

CREATE UNIQUE INDEX uq_app_user_areas_normalized
  ON app_user_areas (user_email, lower(area));
CREATE INDEX idx_app_user_areas_area ON app_user_areas (lower(area));

INSERT INTO app_user_areas (user_email, area)
SELECT email, btrim(area) FROM app_users WHERE btrim(area) <> '';

ALTER TABLE app_users ALTER COLUMN area DROP NOT NULL;
ALTER TABLE app_users ALTER COLUMN area SET DEFAULT '';

CREATE TABLE dian_report_confirmations (
  invoice_id text PRIMARY KEY,
  confirmed_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT dian_report_confirmations_invoice_id_invoice_records_id_fk
    FOREIGN KEY (invoice_id) REFERENCES invoice_records(id) ON DELETE RESTRICT
);

INSERT INTO dian_report_confirmations (invoice_id, confirmed_at)
SELECT factura_id, min(fecha_hora)
FROM factura_eventos WHERE tipo_evento = 'reporte_dian_cargado'
GROUP BY factura_id;

COMMIT;
