import {
  habitSettings,
  LEVEL_MIN,
  LEVEL_NAMES,
  type Level,
  pointsView,
  syncPoints,
} from "@caja/core";
import { withTenant } from "@caja/db";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { casitaMode } from "@/lib/casita-mode";
import { db } from "@/lib/db";
import { requireTenant } from "@/lib/session";

export const metadata: Metadata = { title: "Su closet" };
export const dynamic = "force-dynamic";

/**
 * Su closet (A-0060) en v1: solo la tarjeta de nivel (K1, sin precios ni canjes) con `xp`, y los
 * mosaicos K5 hacia «Mis logros» y las invitaciones que ya existen.
 */
export default async function Closet() {
  const session = await requireTenant();
  if (!(await casitaMode(session))) redirect("/inicio");
  const { tenant } = session;
  const flags = await habitSettings(db());
  const now = new Date();
  const v = flags.xp
    ? await withTenant(db(), tenant.id, async (tx) => {
        await syncPoints(tx, tenant.id, now, { flags });
        return pointsView(tx, tenant.id, now);
      })
    : null;
  const pct =
    v?.next != null
      ? Math.max(
          0,
          Math.min(
            100,
            Math.round(
              ((v.total - LEVEL_MIN[v.level]) / (LEVEL_MIN[v.next] - LEVEL_MIN[v.level])) * 100,
            ),
          ),
        )
      : 100;
  return (
    <div className="casita-page">
      <h1 className="casita-h1">Su closet</h1>
      {v ? (
        <Link href="/logros" className="casita-level">
          <span className="casita-level-head">
            <strong className="gold">Nivel {LEVEL_NAMES[v.level as Level]}</strong>
            <strong>{v.total} pts</strong>
          </span>
          <span className="casita-bar" aria-hidden="true">
            <span className="casita-bar-fill" style={{ width: `${pct}%` }} />
          </span>
          <span className="casita-level-foot">
            {v.next ? `Te faltan ${v.missing} para ${LEVEL_NAMES[v.next as Level]} · ` : ""}
            Cómo sumar puntos ›
          </span>
        </Link>
      ) : null}
      <div className="casita-tiles">
        {flags.referrals ? (
          <Link href="/logros#invita" className="casita-tile">
            <strong className="casita-tile-t">Invitar a alguien</strong>
            <span className="casita-tile-s">y a quién invitaste</span>
          </Link>
        ) : null}
        <Link href={flags.xp ? "/logros#niveles" : "/puntos"} className="casita-tile">
          <strong className="casita-tile-t">Niveles y reglas</strong>
        </Link>
      </div>
    </div>
  );
}
