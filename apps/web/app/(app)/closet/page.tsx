import { randomUUID } from "node:crypto";
import {
  businessDateOf,
  CLOSET_CATALOG,
  CLOSET_DEFAULT_WORN,
  CLOSET_TIERS,
  type ClosetItem,
  type ClosetState,
  closetState,
  habitSettings,
  LEVEL_MIN,
  LEVEL_NAMES,
  type Level,
  pointsView,
  SHIELD_MAX,
  SHIELD_PRICE,
  syncPoints,
} from "@caja/core";
import { withTenant } from "@caja/db";
import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { redirect } from "next/navigation";
import { casitaMode } from "@/lib/casita-mode";
import { CLOSET_MSG, itemStatus, shieldLine } from "@/lib/closet";
import { db } from "@/lib/db";
import { requireTenant } from "@/lib/session";
import { buyItemAction, buyShieldAction, takeOffAction, wearItemAction } from "./actions";

export const metadata: Metadata = { title: "Su closet" };
export const dynamic = "force-dynamic";

/**
 * Su closet (A-0060). K1: la tarjeta de nivel (puntos de por vida). v4: los huesitos (ganados −
 * canjeados), el protector de racha (K4) y el catálogo: gratis por nivel, de temporada y por precio,
 * con «Se abre en el nivel …» en gris y «Puesta» en lo que tiene puesto. Todo con `xp`. K5: los
 * mosaicos a «Mis logros» y las invitaciones. Textos: borradores de Contenido.
 */
export default async function Closet({
  searchParams,
}: {
  searchParams: Promise<{ ok?: string; error?: string }>;
}) {
  const session = await requireTenant();
  if (!(await casitaMode(session))) redirect("/inicio");
  const { tenant } = session;
  const sp = await searchParams;
  const flags = await habitSettings(db());
  const now = new Date();
  const data = flags.xp
    ? await withTenant(db(), tenant.id, async (tx) => {
        await syncPoints(tx, tenant.id, now, { flags });
        return {
          v: await pointsView(tx, tenant.id, now),
          c: await closetState(tx, tenant.id, now),
        };
      })
    : null;
  const v = data?.v ?? null;
  const notice = sp.ok ? CLOSET_MSG[sp.ok] : sp.error ? CLOSET_MSG[sp.error] : undefined;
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
      {notice ? <div className={`notice ${notice.ok ? "ok" : "err"}`}>{notice.text}</div> : null}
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
      {data ? <ClosetBody c={data.c} month={Number(businessDateOf(now).slice(5, 7))} /> : null}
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

/** Los huesitos, el protector (K4) y el catálogo. */
function ClosetBody({ c, month }: { c: ClosetState; month: number }) {
  const free = CLOSET_CATALOG.filter((i) => i.kind === "level");
  const season = CLOSET_CATALOG.filter((i) => i.kind === "season");
  const canShield = c.shields < SHIELD_MAX && c.huesitos >= SHIELD_PRICE;
  return (
    <>
      <section className="casita-summary">
        <div className="casita-sum-row total">
          <span>Tus huesitos</span>
          <strong className="casita-sum-n total">{c.huesitos}</strong>
        </div>
        <p className="casita-compare">
          Se gastan aquí, en el closet. Tus puntos y tu nivel no bajan.
        </p>
      </section>

      <section className="casita-summary casita-shield">
        <div className="casita-sum-row">
          <strong>Protector de racha</strong>
          <span className="casita-compare">{SHIELD_PRICE} huesitos</span>
        </div>
        <p className="casita-compare">
          Si un día no anotas nada ni tocas «Hoy no gasté», se usa solo y tu racha sigue.
        </p>
        <p className="casita-compare">{shieldLine(c.shields, SHIELD_MAX)}</p>
        <form action={buyShieldAction}>
          <input type="hidden" name="token" value={randomUUID().replaceAll("-", "")} />
          <button className="casita-btn" type="submit" disabled={!canShield}>
            {c.shields >= SHIELD_MAX
              ? "Ya tienes 2"
              : c.huesitos < SHIELD_PRICE
                ? `Te faltan ${SHIELD_PRICE - c.huesitos} huesitos`
                : "Comprar protector"}
          </button>
        </form>
      </section>

      {season.some((i) => month === i.month || c.owned.has(i.id)) ? (
        <ClosetGroup title="De temporada" items={season} c={c} month={month} />
      ) : null}
      <ClosetGroup title="Gratis por nivel" items={free} c={c} month={month} />
      {CLOSET_TIERS.map((t) => (
        <ClosetGroup
          key={t.key}
          title={`${t.name} · ${t.price} huesitos`}
          items={CLOSET_CATALOG.filter(
            (i) => i.kind === "buy" && i.price === t.price && i.level === t.level,
          )}
          c={c}
          month={month}
        />
      ))}
    </>
  );
}

function ClosetGroup({
  title,
  items,
  c,
  month,
}: {
  title: string;
  items: ClosetItem[];
  c: ClosetState;
  month: number;
}) {
  return (
    <section className="casita-closet-group">
      <h2 className="casita-day-h">{title}</h2>
      <div className="casita-closet-grid">
        {items.map((i) => (
          <ClosetCard key={i.id} item={i} c={c} month={month} />
        ))}
      </div>
    </section>
  );
}

function ClosetCard({ item, c, month }: { item: ClosetItem; c: ClosetState; month: number }) {
  const st = itemStatus(item, c, month);
  const gray = st.kind === "locked" || st.kind === "season_closed";
  return (
    <div className={`casita-closet-item${gray ? " locked" : ""}`}>
      <Image
        src={item.art}
        alt=""
        width={72}
        height={72}
        unoptimized
        className="casita-closet-art"
      />
      <strong className="casita-closet-name">{item.name}</strong>
      {st.kind === "worn" ? (
        <span className="casita-closet-state">
          <span className="casita-tag">Puesta</span>
          {item.id !== CLOSET_DEFAULT_WORN[item.slot] ? (
            <form action={takeOffAction}>
              <input type="hidden" name="slot" value={item.slot} />
              <button className="casita-section-link" type="submit">
                Quitar
              </button>
            </form>
          ) : null}
        </span>
      ) : st.kind === "owned" ? (
        <form action={wearItemAction}>
          <input type="hidden" name="item" value={item.id} />
          <button className="casita-btn small" type="submit">
            Ponérselo
          </button>
        </form>
      ) : st.kind === "buy" ? (
        <form action={buyItemAction}>
          <input type="hidden" name="item" value={item.id} />
          <button className="casita-btn small" type="submit">
            Comprar · {item.price}
          </button>
        </form>
      ) : st.kind === "season" ? (
        <form action={buyItemAction}>
          <input type="hidden" name="item" value={item.id} />
          <button className="casita-btn small" type="submit">
            Tomarlo gratis
          </button>
        </form>
      ) : st.kind === "short" ? (
        <span className="casita-closet-state casita-compare">
          {item.price} · te faltan {st.missing}
        </span>
      ) : st.kind === "locked" ? (
        <span className="casita-closet-state casita-compare">
          Se abre en el nivel {LEVEL_NAMES[st.level as Level]}
        </span>
      ) : (
        <span className="casita-closet-state casita-compare">Solo en su temporada</span>
      )}
    </div>
  );
}
