import { SupabaseStorage } from "@caja/core";
import { and, eq, isNull, schema, withTenant } from "@caja/db";
import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin";
import { db } from "@/lib/db";
import { env } from "@/lib/env";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * La captura del comprobante que el cliente mandó por WhatsApp para un pago (04/12), solo para el
 * administrador: URL firmada de 10 minutos y redirección, como /adjuntos. El pago se busca bajo
 * RLS del negocio (`?t=`), y el adjunto tiene que ser el de ese pago y de ese negocio.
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
  const url = await store.signedUrl(row.key, 600);
  return NextResponse.redirect(url, { status: 302, headers: { "cache-control": "no-store" } });
}
