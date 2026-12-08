-- 0041 (agencia 08/12, A-0059): cuándo se abrió el panel por primera vez como app instalada
-- (modo standalone, con sesión). Una sola vez por negocio: da los +20 puntos de `app_installed`
-- (`oneTimeDates`). Solo una columna nueva y vacía: nada retroactivo.
ALTER TABLE app.tenant ADD COLUMN IF NOT EXISTS app_installed_at timestamptz;
