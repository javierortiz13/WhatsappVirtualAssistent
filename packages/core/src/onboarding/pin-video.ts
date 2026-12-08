import { and, type Db, eq, schema, sql, withTenant } from "@caja/db";
import { errorText, type Logger, maskPhone, silentLogger } from "../log";
import { PIN_VIDEO_CAPTION } from "../render/es-VE";
import { MetaApiError, type MetaClient } from "../whatsapp/client";
import { signupFlowSettings } from "./chat-signup";

/**
 * F01 «Fíjame» (A-0057): una sola vez por negocio, justo después del último mensaje del registro
 * (el clásico y el rápido), el video para fijar el chat arriba, como mensaje `video` con su texto.
 * Si falla la subida o el envío, la imagen como `image` con el mismo texto. Solo al dueño. No da
 * puntos. Con el interruptor `pinVideo` (signup_flow).
 *
 * Los archivos se suben a Meta (`POST /{phone-number-id}/media`) y su media id se guarda en
 * `app_setting` (`pin_video_media`). Meta los guarda 30 días: pasados 29, se vuelven a subir.
 * Cada negocio deja una fila en `audit_log` (`pin_video`, con `result`: sent, fallback_png o
 * failed): así no se repite y se cuenta en /admin. Nunca van al log números sin enmascarar.
 */

export type PinVideoKind = "video" | "png";
export type PinVideoResult = "sent" | "fallback_png" | "failed";

/** Los dos archivos: el worker los lee del repo (`apps/worker/assets`). */
export type PinVideoAssets = {
  load: (kind: PinVideoKind) => Promise<Uint8Array>;
};

export const PIN_VIDEO_FILES: Record<PinVideoKind, { name: string; mime: string }> = {
  video: { name: "rocco-f01-fijame.mp4", mime: "video/mp4" },
  png: { name: "rocco-f01-fijame.png", mime: "image/png" },
};

const MEDIA_KEY = "pin_video_media";
/** Meta guarda un medio 30 días: se vuelve a subir un día antes. */
export const PIN_VIDEO_MEDIA_MAX_AGE_MS = 29 * 86_400_000;
export const PIN_VIDEO_ACTION = "pin_video";

type MediaCache = Partial<Record<PinVideoKind, { id: string; at: string }>>;

async function readCache(db: Db): Promise<MediaCache> {
  const [r] = await db
    .select({ value: schema.appSetting.value })
    .from(schema.appSetting)
    .where(eq(schema.appSetting.key, MEDIA_KEY));
  return (r?.value ?? {}) as MediaCache;
}

async function saveCache(db: Db, kind: PinVideoKind, id: string, now: Date): Promise<void> {
  const value = { ...(await readCache(db)), [kind]: { id, at: now.toISOString() } };
  await db
    .insert(schema.appSetting)
    .values({ key: MEDIA_KEY, value, updatedAt: now, updatedBy: "pin_video" })
    .onConflictDoUpdate({
      target: schema.appSetting.key,
      set: { value, updatedAt: now, updatedBy: "pin_video" },
    });
}

/** El media id vigente (o uno nuevo si no hay o venció). `fresh`: subirlo sí o sí. */
async function mediaId(
  db: Db,
  meta: MetaClient,
  assets: PinVideoAssets,
  kind: PinVideoKind,
  now: Date,
  fresh = false,
): Promise<string> {
  const cached = (await readCache(db))[kind];
  if (
    !fresh &&
    cached &&
    now.getTime() - new Date(cached.at).getTime() < PIN_VIDEO_MEDIA_MAX_AGE_MS
  )
    return cached.id;
  const f = PIN_VIDEO_FILES[kind];
  const id = await meta.uploadMedia(await assets.load(kind), f.mime, f.name);
  await saveCache(db, kind, id, now);
  return id;
}

/** Sube (si hace falta) y manda; si el id guardado ya no vale, lo sube de nuevo una vez. */
async function sendKind(
  db: Db,
  meta: MetaClient,
  assets: PinVideoAssets,
  kind: PinVideoKind,
  to: string,
  now: Date,
): Promise<void> {
  const send = (id: string) =>
    kind === "video"
      ? meta.sendVideo(to, id, PIN_VIDEO_CAPTION)
      : meta.sendImage(to, id, PIN_VIDEO_CAPTION);
  const id = await mediaId(db, meta, assets, kind, now);
  try {
    await send(id);
  } catch (err) {
    // Un id guardado que Meta ya no reconoce (vencido antes de tiempo): una vez más, recién subido.
    if (!(err instanceof MetaApiError) || err.status >= 500 || err.status === 429) throw err;
    await send(await mediaId(db, meta, assets, kind, now, true));
  }
}

/** ¿Este negocio ya recibió el video (o su intento)? */
export async function pinVideoDone(db: Db, tenantId: string): Promise<boolean> {
  return withTenant(db, tenantId, async (tx) => {
    const [hit] = await tx
      .select({ id: schema.auditLog.id })
      .from(schema.auditLog)
      .where(
        and(eq(schema.auditLog.tenantId, tenantId), eq(schema.auditLog.action, PIN_VIDEO_ACTION)),
      )
      .limit(1);
    return Boolean(hit);
  });
}

/**
 * Manda F01 a quien acaba de terminar el registro. null si no toca (interruptor apagado, sin
 * archivos, no es el dueño o el negocio ya lo recibió).
 */
export async function sendPinVideo(
  db: Db,
  meta: MetaClient,
  assets: PinVideoAssets | null | undefined,
  created: { tenantId: string; phoneId: string },
  to: string,
  now: Date,
  log: Logger = silentLogger,
): Promise<PinVideoResult | null> {
  if (!assets) return null;
  if (!(await signupFlowSettings(db)).pinVideo) return null;
  const owner = await withTenant(db, created.tenantId, async (tx) => {
    const [p] = await tx
      .select({ role: schema.phoneNumber.role })
      .from(schema.phoneNumber)
      .where(eq(schema.phoneNumber.id, created.phoneId));
    return p?.role === "owner";
  });
  if (!owner) return null;
  if (await pinVideoDone(db, created.tenantId)) return null;
  let result: PinVideoResult;
  try {
    await sendKind(db, meta, assets, "video", to, now);
    result = "sent";
  } catch (err) {
    log.warn({ err: errorText(err), to: maskPhone(to) }, "F01: el video no salió, va la imagen");
    try {
      await sendKind(db, meta, assets, "png", to, now);
      result = "fallback_png";
    } catch (err2) {
      log.warn({ err: errorText(err2), to: maskPhone(to) }, "F01: la imagen tampoco salió");
      result = "failed";
    }
  }
  await withTenant(db, created.tenantId, (tx) =>
    tx.insert(schema.auditLog).values({
      tenantId: created.tenantId,
      actorType: "system",
      actorId: null,
      action: PIN_VIDEO_ACTION,
      entity: "tenant",
      entityId: created.tenantId,
      after: { result },
      channel: "whatsapp",
      createdAt: now,
    }),
  );
  return result;
}

/** /admin: cuántos negocios recibieron F01, por resultado (todas las cuentas). Solo conteos. */
export async function pinVideoCounts(
  db: Db,
  tenantIds: string[],
): Promise<Record<PinVideoResult, number>> {
  const out: Record<PinVideoResult, number> = { sent: 0, fallback_png: 0, failed: 0 };
  for (const tenantId of tenantIds) {
    const found = await withTenant(db, tenantId, (tx) =>
      tx
        .select({ r: sql<string>`${schema.auditLog.after}->>'result'` })
        .from(schema.auditLog)
        .where(
          and(eq(schema.auditLog.tenantId, tenantId), eq(schema.auditLog.action, PIN_VIDEO_ACTION)),
        ),
    );
    for (const f of found) if (f.r in out) out[f.r as PinVideoResult] += 1;
  }
  return out;
}
