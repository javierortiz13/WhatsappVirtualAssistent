-- 0039 (cobro por Pago Móvil, pedido de la agencia del 04/12, commit 2):
-- 1) La captura del comprobante que manda el cliente se guarda como adjunto del pago (mismo bucket,
--    por negocio) para verla en /admin. ON DELETE SET NULL: `erase_tenant` borra los adjuntos
--    antes que los pagos.
-- 2) Si el cliente reporta el pago móvil al día siguiente de pedir los datos, el monto se vuelve a
--    calcular con la tasa de hoy; el monto que se le dio el día anterior queda en alt_amount y en
--    /admin se acepta cualquiera de los dos (±2 %).
-- Solo columnas nuevas y vacías: no cambia ningún pago existente.

ALTER TABLE app.payment
  ADD COLUMN receipt_attachment_id uuid REFERENCES app.attachment(id) ON DELETE SET NULL,
  ADD COLUMN alt_amount numeric(18,2);
