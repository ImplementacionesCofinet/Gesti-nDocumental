CREATE TABLE "app_users" (
	"email" text PRIMARY KEY NOT NULL,
	"roles" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"area" text DEFAULT '' NOT NULL,
	"cost_center" text DEFAULT '' NOT NULL,
	"created_at" text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"updated_at" text DEFAULT CURRENT_TIMESTAMP NOT NULL
);

INSERT INTO "app_users" ("email", "roles", "active") VALUES
	('automatizaciones.cofinet@cofinet.com.au', '["Administrador"]'::jsonb, true),
	('juan.garcia@cofinet.com.au', '["Contabilidad", "Legalizaciones"]'::jsonb, true)
ON CONFLICT ("email") DO NOTHING;
