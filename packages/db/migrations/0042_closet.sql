-- 0042 (agencia 09/12, casita v4): Su closet. Solo tablas nuevas y vacías: nada retroactivo.
-- Los cobros van en app.points_event (rule 'closet_redeem', puntos negativos): los «huesitos» son
-- ganados − canjeados, así que al lanzar cada cuenta tiene tantos huesitos como puntos.
--
-- - closet_item: lo que el negocio compró (o tomó de temporada). Uno por artículo, para siempre.
--   Los gratis por nivel no se guardan: salen del nivel.
-- - closet_worn: lo que Rocco tiene puesto, uno por tipo (cuello, cabeza, cara, casita, fondo).
-- - streak_shield: los protectores de racha. `token` evita cobrar dos veces el mismo toque;
--   `used_on` es el día que protegió (uno por día).
--
-- Todo por negocio con RLS; borra en cascada con el negocio.

CREATE TABLE IF NOT EXISTS app.closet_item (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES app.tenant(id) ON DELETE CASCADE,
  item_id     text NOT NULL CHECK (item_id ~ '^[a-z0-9-]{2,40}$'),
  source      text NOT NULL CHECK (source IN ('buy', 'season')),
  price       integer NOT NULL DEFAULT 0 CHECK (price >= 0),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS closet_item_tenant_item ON app.closet_item (tenant_id, item_id);
ALTER TABLE app.closet_item ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON app.closet_item;
CREATE POLICY tenant_isolation ON app.closet_item
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());
GRANT SELECT, INSERT ON app.closet_item TO caja_app;

CREATE TABLE IF NOT EXISTS app.closet_worn (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES app.tenant(id) ON DELETE CASCADE,
  slot        text NOT NULL CHECK (slot IN ('cuello', 'cabeza', 'cara', 'casita', 'fondo')),
  item_id     text NOT NULL CHECK (item_id ~ '^[a-z0-9-]{2,40}$'),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS closet_worn_tenant_slot ON app.closet_worn (tenant_id, slot);
ALTER TABLE app.closet_worn ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON app.closet_worn;
CREATE POLICY tenant_isolation ON app.closet_worn
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON app.closet_worn TO caja_app;

CREATE TABLE IF NOT EXISTS app.streak_shield (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES app.tenant(id) ON DELETE CASCADE,
  token       text NOT NULL CHECK (token ~ '^[A-Za-z0-9_-]{8,64}$'),
  used_on     date,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS streak_shield_tenant_token ON app.streak_shield (tenant_id, token);
CREATE UNIQUE INDEX IF NOT EXISTS streak_shield_tenant_used ON app.streak_shield (tenant_id, used_on);
ALTER TABLE app.streak_shield ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON app.streak_shield;
CREATE POLICY tenant_isolation ON app.streak_shield
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());
GRANT SELECT, INSERT, UPDATE ON app.streak_shield TO caja_app;
