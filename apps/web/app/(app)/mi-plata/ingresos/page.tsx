import { incomeByCategory } from "@caja/core";
import { Decimal, formatMoney, monthNameEs } from "@caja/core/domain";
import { withTenant } from "@caja/db";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { donutSlices, emptyIncome, waPrefixLink } from "@/lib/casita";
import { casitaMode } from "@/lib/casita-mode";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { monthOf, movementsBetween, shiftMonth, todayInCaracas } from "@/lib/queries";
import { isPersonalTenant, requireTenant } from "@/lib/session";
import { CasitaDonut, SliceDot } from "../../casita/casita-donut";
import { IconChevronLeft, IconChevronRight } from "../../icons";
import { MovementRowView } from "../../movements-list";

export const metadata: Metadata = { title: "Ingresos y ventas" };
export const dynamic = "force-dynamic";

/**
 * Ingresos y ventas (S2, A-0060): de dónde entró la plata del mes, por fuente, con su dona; tocar
 * una fuente lista sus ingresos en Movimientos. Solo con la casita.
 */
export default async function Ingresos({
  searchParams,
}: {
  searchParams: Promise<{ mes?: string }>;
}) {
  const session = await requireTenant();
  if (!(await casitaMode(session))) redirect("/inicio");
  const { tenant } = session;
  const sp = await searchParams;
  const today = todayInCaracas();
  const ym = /^\d{4}-(0[1-9]|1[0-2])$/.test(sp.mes ?? "") ? (sp.mes as string) : today.slice(0, 7);
  const month = monthOf(ym);
  const [sources, recent, personal] = await Promise.all([
    withTenant(db(), tenant.id, (tx) => incomeByCategory(tx, tenant.id, month.from, month.to)),
    movementsBetween(tenant.id, month.from, month.to, 5, { type: "income" }),
    isPersonalTenant(tenant.id),
  ]);
  const slices = donutSlices(
    sources.map((c) => ({ key: c.id ?? "ninguna", name: c.name, usd: new Decimal(c.usd) })),
  );
  const monthName = monthNameEs(month.from).toLowerCase();
  const color = new Map(slices.map((s) => [s.key, s.color]));
  const pct = new Map(slices.map((s) => [s.key, s.pct]));
  const cobre = waPrefixLink(env().PLATFORM_WA_NUMBER ?? null, "Cobré: ");
  const href = (m: string) =>
    m === today.slice(0, 7) ? "/mi-plata/ingresos" : `/mi-plata/ingresos?mes=${m}`;
  return (
    <div className="casita-page">
      <h1 className="casita-h1">Ingresos y ventas</h1>
      <nav className="casita-month" aria-label="Mes">
        <a className="iconbtn" href={href(shiftMonth(ym, -1))} aria-label="Mes anterior">
          <IconChevronLeft />
        </a>
        <strong className="casita-month-t">
          {monthNameEs(month.from)} {ym.slice(0, 4)}
        </strong>
        {ym < today.slice(0, 7) ? (
          <a className="iconbtn" href={href(shiftMonth(ym, 1))} aria-label="Mes siguiente">
            <IconChevronRight />
          </a>
        ) : (
          <span className="iconbtn" aria-hidden="true" />
        )}
      </nav>
      {slices.length ? (
        <>
          <section className="casita-summary">
            <CasitaDonut slices={slices} label={`Ingresos de ${monthName} por fuente`} />
          </section>
          <div className="casita-section-head">
            <h2>De dónde entró</h2>
            <span className="casita-section-note">Toca para ver cada una</span>
          </div>
          <div className="casita-group">
            {sources.map((c) => (
              <a
                className="casita-row"
                key={c.id ?? "ninguna"}
                href={`/movimientos?mes=${ym}&tipo=income&categoria=${c.id ?? "ninguna"}`}
              >
                <SliceDot color={color.get(c.id ?? "ninguna") ?? "#8a94a3"} />
                <span className="what">
                  <strong>{c.name}</strong>
                  <span className="casita-row-sub casita-row-line">
                    {c.count === 1 ? "1 ingreso" : `${c.count} ingresos`}
                    {pct.has(c.id ?? "ninguna") ? ` · ${pct.get(c.id ?? "ninguna")} %` : ""}
                  </span>
                </span>
                <strong className="num mint">+{formatMoney(c.usd, "USD")}</strong>
              </a>
            ))}
          </div>
        </>
      ) : (
        <p className="casita-compare">{emptyIncome(monthName, personal)}</p>
      )}
      {recent.length ? (
        <>
          <div className="casita-section-head">
            <h2>Últimos ingresos</h2>
          </div>
          <div className="card tight">
            {recent.map((m) => (
              <MovementRowView key={m.id} m={m} />
            ))}
          </div>
        </>
      ) : null}
      {cobre ? (
        <a className="casita-btn" href={cobre} target="_blank" rel="noopener">
          Anotar un ingreso
        </a>
      ) : null}
    </div>
  );
}
