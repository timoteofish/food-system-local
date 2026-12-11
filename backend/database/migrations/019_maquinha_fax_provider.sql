-- Add "fax" (maquinha fax) as a local card-terminal provider.
ALTER TABLE "payment_terminals" RENAME TO "payment_terminals_old";

CREATE TABLE "payment_terminals" (
  "id" TEXT NOT NULL,
  "business_id" TEXT NOT NULL,
  "provider" TEXT NOT NULL CHECK ("provider" IN ('stone','pagbank','getnet','cielo','rede','sicredi','sicoob','generic','fax')),
  "display_name" TEXT NOT NULL,
  "endpoint_url" TEXT NOT NULL,
  "active" INTEGER NOT NULL DEFAULT 1,
  "created_at" TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  CONSTRAINT "fk_payment_terminal_business" FOREIGN KEY ("business_id") REFERENCES "businesses" ("id") ON DELETE CASCADE
);

INSERT INTO "payment_terminals" ("id","business_id","provider","display_name","endpoint_url","active","created_at","updated_at")
  SELECT "id","business_id","provider","display_name","endpoint_url","active","created_at","updated_at" FROM "payment_terminals_old";

DROP TABLE "payment_terminals_old";

CREATE INDEX IF NOT EXISTS `idx_payment_terminals_business` ON `payment_terminals` (`business_id`,`active`);
