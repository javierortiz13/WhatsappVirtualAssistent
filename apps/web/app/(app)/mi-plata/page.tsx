import { habitSettings } from "@caja/core";
import { formatMoney } from "@caja/core/domain";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import {
  comparisonLine,
  type Periodo,
  parsePeriodo,
  periodBounds,
  previousMonthToDate,
} from "@/lib/casita";
import { casitaMode } from "@/lib/casita-mode";
import { db } from "@/lib/db";
import { movementsBetween, todayInCaracas, totalsBetween } from "@/lib/queries";
import { requireTenant } from "@/lib/session";
import { MovementRowView } from "../movements-list";

export const metadata: Metadata = { title: "Mi plata" };
export const dynamic = "force-dynamic";

const SWITCH: { p: Periodo; label: string }[] = [
  { p: "hoy", label: "Hoy" },
  { p: "semana", label: "Semana" },
  { p: "mes", label: "Mes" },
];

/**
 * Mi plata (A-0060, M1–M6): el centro de todo. Lo que entró, salió y queda en Hoy, Semana o Mes;
 * las tarjetas a las páginas que ya existen y los últimos movimientos. Solo con la casita.
 */
export default async function MiPlata({
  searchParams,
}: {
  searchParams: Promise<{ periodo?: string }>;
}) {
  const session = await requireTenant();
  if (!(await casitaMode(session))) redirect("/inicio");
  const { tenant } = session;
  const periodo = parsePeriodo((await searchParams).periodo);
  const today = todayInCaracas();
  const range = periodBounds(today, periodo);
  const prev = previousMonthToDate(today);
  const monthNow = periodBounds(today, "mes");
  const [totals, flags, recent, before, sinceFirst] = await Promise.all([
    totalsBetween(tenant.id, range.from as never, range.to as never),
    habitSettings(db()),
    movementsBetween(tenant.id, "2000-01-01" as never, today, 5),
    periodo === "mes" ? totalsBetween(tenant.id, prev.from as never, prev.to as never) : null,
    periodo === "mes" ? totalsBetween(tenant.id, monthNow.from as never, today) : null,
  ]);
  const left = totals.incomeUsd.minus(totals.expensesUsd);
  const compare =
    before && sinceFirst
      ? comparisonLine({
          now: sinceFirst.expensesUsd,
          before: before.expensesUsd,
          beforeCount: before.expenseCount,
          monthName: prev.name,
        })
      : null;
  const tiles = [
    { href: "/movimientos", title: "Movimientos", sub: "Ver, corregir, borrar" },
    {
      href: "/movimientos?tipo=income",
      title: "Ingresos y ventas",
      sub: "De dónde entra tu plata",
      mint: true,
    },
    { href: "/ajustes/categorias", title: "Gastos por categoría", sub: "y presupuestos" },
    { href: "/ajustes/cuentas", title: "Cuentas", sub: "Cuánto hay en cada una" },
    { href: "/cierres", title: "Cierres", sub: "Día, semana o rango" },
    ...(flags.reminders
      ? [{ href: "/recordatorios", title: "Recordatorios", sub: "Pagos que vienen" }]
      : []),
    { href: "/ajustes/cambios", title: "Cambios USDT", sub: "Si cobras en USDT" },
    { href: "/ajustes/exportar", title: "Exportar a Excel", sub: "Un archivo por rango" },
  ];
  return (
    <div className="casita-page">
      <h1 className="casita-h1">Mi plata</h1>
      <nav className="casita-switch" aria-label="Periodo">
        {SWITCH.map((s) => (
          <Link
            key={s.p}
            href={s.p === "mes" ? "/mi-plata" : `/mi-plata?periodo=${s.p}`}
            className="casita-switch-opt"
            aria-current={periodo === s.p ? "page" : undefined}
          >
            {s.label}
          </Link>
        ))}
      </nav>
      <section className="casita-summary">
        <div className="casita-sum-row">
          <span>Entró</span>
          <strong className="casita-sum-n mint">+{formatMoney(totals.incomeUsd, "USD")}</strong>
        </div>
        <div className="casita-sum-row">
          <span>Salió</span>
          <strong className="casita-sum-n">−{formatMoney(totals.expensesUsd, "USD")}</strong>
        </div>
        <hr />
        <div className="casita-sum-row total">
          <span>{periodo === "hoy" ? "Neto del día" : "Te queda"}</span>
          <strong className="casita-sum-n total">{formatMoney(left, "USD")}</strong>
        </div>
        {compare ? <p className="casita-compare">{compare}</p> : null}
      </section>
      <div className="casita-tiles">
        {tiles.map((t) => (
          <Link key={t.href} href={t.href} className="casita-tile">
            <strong className={`casita-tile-t${t.mint ? " mint" : ""}`}>{t.title}</strong>
            <span className="casita-tile-s">{t.sub}</span>
          </Link>
        ))}
      </div>
      <div className="casita-section-head">
        <h2>Últimos movimientos</h2>
        <Link className="casita-section-link" href="/movimientos">
          Ver todos
        </Link>
      </div>
      {recent.length ? (
        <div className="card tight">
          {recent.map((m) => (
            <MovementRowView key={m.id} m={m} />
          ))}
        </div>
      ) : null}
    </div>
  );
}
