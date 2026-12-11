CREATE TABLE "factura_eventos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"factura_id" text NOT NULL,
	"tipo_evento" text NOT NULL,
	"estado_origen" text,
	"bandeja_origen" text,
	"estado_destino" text,
	"bandeja_destino" text,
	"area" text,
	"usuario_id" text,
	"rol" text,
	"fecha_hora" timestamp with time zone DEFAULT now() NOT NULL,
	"motivo_comentario" text,
	"origen" text DEFAULT 'aplicativo' NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "factura_eventos_origen_check"
	  CHECK ("origen" IN ('aplicativo', 'migracion_excel', 'admin', 'backfill'))
);
--> statement-breakpoint
ALTER TABLE "factura_eventos" ADD CONSTRAINT "factura_eventos_factura_id_invoice_records_id_fk"
  FOREIGN KEY ("factura_id") REFERENCES "public"."invoice_records"("id")
  ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "idx_factura_eventos_factura_fecha"
  ON "factura_eventos" USING btree ("factura_id", "fecha_hora");
--> statement-breakpoint
CREATE UNIQUE INDEX "uq_factura_eventos_backfill_radicacion"
  ON "factura_eventos" USING btree ("factura_id")
  WHERE "factura_eventos"."tipo_evento" = 'radicacion'
    AND "factura_eventos"."origen" = 'backfill';
--> statement-breakpoint
CREATE INDEX "idx_factura_eventos_tipo_fecha"
  ON "factura_eventos" USING btree ("tipo_evento", "fecha_hora");
--> statement-breakpoint
CREATE FUNCTION impedir_modificacion_factura_eventos()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF current_setting('app.mantenimiento_eventos', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'Los eventos de factura son append-only';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "factura_eventos_append_only"
BEFORE UPDATE OR DELETE ON "factura_eventos"
FOR EACH ROW
EXECUTE FUNCTION impedir_modificacion_factura_eventos();
