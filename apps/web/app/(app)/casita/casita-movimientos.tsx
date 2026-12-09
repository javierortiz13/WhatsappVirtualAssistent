import { formatMoney, monthNameEs } from "@caja/core/domain";
import { dayHeader, emptyMovements, groupByDay, rowTags } from "@/lib/casita";
import {
  type CasitaMovementFilter,
  type CasitaMovementRow,
  casitaMovementsBetween,
  hasTeam,
  monthOf,
  shiftMonth,
} from "@/lib/queries";
import { IconChevronLeft, IconChevronRight } from "../icons";
import { Amount } from "../movements-list";

export type CasitaMovQuery = {
  mes?: string | undefined;
  tipo?: string | undefined;
  eliminados?: string | undefined;
  categoria?: string | undefined;
  q?: string | undefined;
  quien?: string | undefined;
};

/**
 * Movimientos (S1, A-0060): el mes por días con su neto, filtros Todo · Gastos · Ingresos (o
 * Ventas) · Más ▾, Buscar y Yo · Equipo. Tocar una fila abre el detalle de siempre, que corrige y
 * borra.
 */
export async function CasitaMovimientos({
  tenantId,
  personal,
  today,
  ym,
  categoryId,
  categoryName,
  sp,
  notice,
}: {
  tenantId: string;
  personal: boolean;
  today: string;
  ym: string;
  categoryId: string | null | undefined;
  categoryName: string | null;
  sp: CasitaMovQuery;
  notice: { ok: boolean; text: string } | null;
}) {
  const month = monthOf(ym);
  const deleted = sp.eliminados === "1";
  const type = sp.tipo === "expense" || sp.tipo === "income" ? sp.tipo : undefined;
  const who = sp.quien === "yo" || sp.quien === "equipo" ? sp.quien : undefined;
  const q = (sp.q ?? "").trim().slice(0, 60);
  const filter: CasitaMovementFilter = {
    ...(type ? { type } : {}),
    ...(categoryId !== undefined ? { categoryId } : {}),
    ...(deleted ? { deleted: true } : {}),
    ...(q ? { search: q } : {}),
    ...(who ? { who } : {}),
  };
  const [rows, team] = await Promise.all([
    casitaMovementsBetween(tenantId, month.from, month.to, filter),
    hasTeam(tenantId),
  ]);
  const days = groupByDay(rows);
  const incomeLabel = personal ? "Ingresos" : "Ventas";
  const link = (over: Partial<CasitaMovQuery>) => {
    const merged: CasitaMovQuery = { ...sp, mes: ym, ...over };
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(merged)) if (v) p.set(k, v);
    const s = p.toString();
    return s ? `/movimientos?${s}` : "/movimientos";
  };
  const base = { tipo: undefined, eliminados: undefined, categoria: undefined };
  const chips = [
    { label: "Todo", on: !type && !deleted, href: link(base) },
    {
      label: "Gastos",
      on: type === "expense" && !deleted,
      href: link({ ...base, tipo: "expense" }),
    },
    {
      label: incomeLabel,
      on: type === "income" && !deleted,
      href: link({ ...base, tipo: "income" }),
    },
  ];
  return (
    <div className="casita-page">
      <h1 className="casita-h1">Movimientos</h1>
      {notice ? <div className={`notice ${notice.ok ? "ok" : "err"}`}>{notice.text}</div> : null}
      <nav className="casita-month" aria-label="Mes">
        <a className="iconbtn" href={link({ mes: shiftMonth(ym, -1) })} aria-label="Mes anterior">
          <IconChevronLeft />
        </a>
        <strong className="casita-month-t">
          {monthNameEs(month.from)} {ym.slice(0, 4)}
        </strong>
        {ym < today.slice(0, 7) ? (
          <a className="iconbtn" href={link({ mes: shiftMonth(ym, 1) })} aria-label="Mes siguiente">
            <IconChevronRight />
          </a>
        ) : (
          <span className="iconbtn" aria-hidden="true" />
        )}
      </nav>
      <div className="casita-filters">
        {chips.map((c) => (
          <a
            key={c.label}
            className="casita-chip-f"
            href={c.href}
            aria-current={c.on ? "page" : undefined}
          >
            {c.label}
          </a>
        ))}
        <details className="casita-more">
          <summary className="casita-chip-f" aria-current={deleted ? "page" : undefined}>
            Más ▾
          </summary>
          <div className="casita-more-menu">
            <a className="casita-more-item" href={link({ ...base, eliminados: "1" })}>
              Eliminados
            </a>
            <a className="casita-more-item" href="/ajustes/categorias">
              Por categoría
            </a>
            <a className="casita-more-item" href={`/mi-plata/ingresos?mes=${ym}`}>
              Por fuente
            </a>
          </div>
        </details>
      </div>
      <form
        className="casita-search"
        method="get"
        action="/movimientos"
        aria-label="Buscar movimientos"
      >
        {Object.entries({
          mes: ym,
          tipo: sp.tipo,
          eliminados: sp.eliminados,
          categoria: sp.categoria,
          quien: who,
        }).map(([k, v]) => (v ? <input key={k} type="hidden" name={k} value={v} /> : null))}
        <input
          className="input casita-search-input"
          type="search"
          name="q"
          defaultValue={q}
          placeholder="Buscar"
          aria-label="Buscar"
          maxLength={60}
        />
      </form>
      {team ? (
        <nav className="casita-switch" aria-label="Quién lo anotó">
          <a
            className="casita-switch-opt"
            href={link({ quien: who === "yo" ? undefined : "yo" })}
            aria-current={who === "yo" ? "page" : undefined}
          >
            Yo
          </a>
          <a
            className="casita-switch-opt"
            href={link({ quien: who === "equipo" ? undefined : "equipo" })}
            aria-current={who === "equipo" ? "page" : undefined}
          >
            Equipo
          </a>
        </nav>
      ) : null}
      {categoryId !== undefined && categoryName ? (
        <p className="casita-compare">
          {categoryName} ·{" "}
          <a className="casita-section-link" href={link({ categoria: undefined })}>
            Ver todas
          </a>
        </p>
      ) : null}
      <p className="casita-compare">Toca un movimiento para verlo, corregirlo o borrarlo.</p>
      {days.length ? (
        days.map((d) => (
          <section key={d.date} className="casita-day">
            <h2 className="casita-day-h">{dayHeader(d.date, today, d.net)}</h2>
            <div className="casita-group">
              {d.rows.map((m) => (
                <CasitaMovRow key={m.id} m={m} />
              ))}
            </div>
          </section>
        ))
      ) : (
        <p className="casita-compare">
          {emptyMovements({
            q,
            ym,
            today,
            monthName: monthNameEs(month.from).toLowerCase(),
          })}
        </p>
      )}
    </div>
  );
}

function CasitaMovRow({ m }: { m: CasitaMovementRow }) {
  const expense = m.type === "expense";
  const tags = rowTags(m);
  return (
    <a className="casita-row" href={`/movimientos/${m.id}`}>
      <span className="what">
        <strong>{m.description ?? (expense ? "Gasto" : "Ingreso")}</strong>
        <span className="casita-row-sub casita-row-line">
          {expense ? (m.categoryName ?? "Otros") : (m.categoryName ?? "Ingreso")}
          {m.deletedAt ? " · eliminado" : ""}
          {m.currency === "USD" ? "" : ` · ${formatMoney(m.amountUsd, "USD")}`}
        </span>
        {tags.length ? (
          <span className="casita-tags">
            {tags.map((t) => (
              <span key={t} className="casita-tag">
                {t}
              </span>
            ))}
          </span>
        ) : null}
      </span>
      <Amount row={m} />
    </a>
  );
}
