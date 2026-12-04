import { SupabaseStorage } from "@caja/core";
import { and, eq, isNull, schema, withTenant } from "@caja/db";
import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin";
import { db } from "@/lib/db";
import { env } from "@/lib/env";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Vida de la URL firmada (agencia, 04/12: 10 minutos o menos). Solo se abre al redirigir. */
const RECEIPT_URL_SECONDS = 60;

/**
 * La captura del comprobante que el cliente mandó por WhatsApp para un pago (04/12), solo para el
 * administrador. Primero se comprueba que es el administrador (sin sesión o con otro correo, nada:
 * ni siquiera se busca el pago); después el pago se busca bajo RLS del negocio (`?t=`) y el adjunto
 * tiene que ser el de ese pago y de ese negocio. Entonces, y solo entonces, una URL firmada de 60 s
 * y la redirección. El enlace de /admin apunta aquí, nunca al bucket.
 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  await requireAdmin();
  const { id } = await ctx.params;
  const tenantId = new URL(req.url).searchParams.get("t") ?? "";
  if (!UUID.test(id) || !UUID.test(tenantId))
    return new NextResponse("No encontrado", { status: 404 });
  const e = env();
  if (!e.SUPABASE_SERVICE_ROLE_KEY)
    return new NextResponse("Las fotos no están configuradas en este servidor.", { status: 503 });
  const [row] = await withTenant(db(), tenantId, (tx) =>
    tx
      .select({ key: schema.attachment.storageKey })
      .from(schema.payment)
      .innerJoin(schema.attachment, eq(schema.attachment.id, schema.payment.receiptAttachmentId))
      .where(
        and(
          eq(schema.payment.id, id),
          eq(schema.payment.tenantId, tenantId),
          eq(schema.attachment.tenantId, tenantId),
          isNull(schema.attachment.deletedAt),
        ),
      ),
  );
  if (!row) return new NextResponse("No encontrado", { status: 404 });
  const store = new SupabaseStorage({
    url: e.NEXT_PUBLIC_SUPABASE_URL,
    serviceKey: e.SUPABASE_SERVICE_ROLE_KEY,
    bucket: e.STORAGE_BUCKET,
  });
  const url = await store.signedUrl(row.key, RECEIPT_URL_SECONDS);
  return NextResponse.redirect(url, {
    status: 302,
    headers: { "cache-control": "no-store", "referrer-policy": "no-referrer" },
  });
}
