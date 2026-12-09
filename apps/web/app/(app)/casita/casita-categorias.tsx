import {
  BUDGET_WARN_PCT,
  type BudgetStatus,
  expensesByCategory,
  type listCategories,
} from "@caja/core";
import { Decimal, formatMoney, monthNameEs } from "@caja/core/domain";
import { withTenant } from "@caja/db";
import type { ReactNode } from "react";
import { budgetLine, budgetNote, donutSlices, periodBounds } from "@/lib/casita";
import { db } from "@/lib/db";
import {
  createCategoryAction,
  renameCategoryAction,
  setBudgetAction,
  setCategoryActiveAction,
} from "../ajustes/categorias/actions";
import { CasitaDonut, SliceDot } from "./casita-donut";

/**
 * Gastos por categoría (S3, A-0060): la dona del mes, «Tus categorías» con su tope y lo que queda,
 * y la hoja «Editar» (nombre, tope mensual o quincenal, desactivar). Usa las mismas acciones del
 * panel.
 */
export async function CasitaCategorias({
  tenantId,
  today,
  list,
  budgets,
  notice,
  children,
}: {
  tenantId: string;
  today: string;
  list: Awaited<ReturnType<typeof listCategories>>;
  budgets: BudgetStatus[];
  notice: { ok: boolean; text: string } | null;
  children?: ReactNode;
}) {
  const month = periodBounds(today, "mes");
  const spent = await withTenant(db(), tenantId, (tx) =>
    expensesByCategory(tx, tenantId, month.from as never, today as never),
  );
  const slices = donutSlices(
    spent.map((c) => ({ key: c.id ?? "ninguna", name: c.name, usd: new Decimal(c.usd) })),
  );
  const color = new Map(slices.map((s) => [s.key, s.color]));
  const spentOf = new Map(spent.map((c) => [c.id ?? "ninguna", new Decimal(c.usd)]));
  const budgetOf = new Map(budgets.map((b) => [b.categoryId, b]));
  const active = list.filter((c) => c.isActive);
  const inactive = list.filter((c) => !c.isActive);
  const ym = today.slice(0, 7);
  const monthName = monthNameEs(month.from as never).toLowerCase();
  return (
    <div className="casita-page">
      <h1 className="casita-h1">Gastos por categoría</h1>
      {notice ? <div className={`notice ${notice.ok ? "ok" : "err"}`}>{notice.text}</div> : null}
      {slices.length ? (
        <section className="casita-summary">
          <CasitaDonut slices={slices} label={`Gastos de ${monthName} por categoría`} />
        </section>
      ) : null}
      <div className="casita-section-head">
        <h2>Tus categorías</h2>
        <span className="casita-section-note">Toca una categoría para ver sus gastos</span>
      </div>
      <div className="casita-cats">
        {active.map((c) => {
          const b = budgetOf.get(c.id) ?? null;
          const note = b ? budgetNote(b, BUDGET_WARN_PCT) : null;
          const used = spentOf.get(c.id) ?? new Decimal(0);
          return (
            <div className="casita-group casita-cat" key={c.id}>
              <a
                className="casita-row"
                href={`/movimientos?mes=${ym}&tipo=expense&categoria=${c.id}`}
              >
                <SliceDot color={color.get(c.id) ?? "var(--border)"} />
                <span className="what">
                  <strong>{c.name}</strong>
                  <span className="casita-row-sub casita-row-line">
                    {budgetLine(b ? { amountUsd: b.amountUsd, period: b.period } : null)}
                  </span>
                  {note ? (
                    <span className={`casita-row-sub casita-row-line${note.warn ? " amber" : ""}`}>
                      {note.text}
                    </span>
                  ) : null}
                </span>
                <strong className="num">{formatMoney(b ? b.spentUsd : used, "USD")}</strong>
              </a>
              {b ? (
                <div className="usage casita-usage" aria-hidden="true">
                  <span
                    style={{ width: `${Math.min(100, b.pct)}%` }}
                    className={note?.warn ? (b.remainingUsd.lte(0) ? "over" : "warn") : ""}
                  />
                </div>
              ) : null}
              <div className="casita-cat-actions">
                {b ? null : (
                  <details className="casita-sheet">
                    <summary className="casita-section-link">+ Ponerle un tope</summary>
                    <BudgetForm id={c.id} name={c.name} b={null} />
                  </details>
                )}
                <details className="casita-sheet">
                  <summary className="casita-section-link">Editar</summary>
                  <p className="casita-compare">Nombre, tope (mensual o quincenal) y desactivar.</p>
                  <form action={renameCategoryAction} className="casita-form">
                    <input type="hidden" name="id" value={c.id} />
                    <label className="field">
                      <span>Nombre</span>
                      <input
                        className="input"
                        name="name"
                        defaultValue={c.name}
                        maxLength={40}
                        required
                      />
                    </label>
                    <button className="casita-btn" type="submit">
                      Guardar nombre
                    </button>
                  </form>
                  <BudgetForm id={c.id} name={c.name} b={b} />
                  <form action={setCategoryActiveAction}>
                    <input type="hidden" name="id" value={c.id} />
                    <input type="hidden" name="active" value="0" />
                    <button className="casita-row danger" type="submit">
                      Desactivar {c.name}
                    </button>
                  </form>
                </details>
              </div>
            </div>
          );
        })}
      </div>
      <details className="casita-sheet">
        <summary className="casita-btn">+ Nueva categoría</summary>
        <form action={createCategoryAction} className="casita-form">
          <label className="field">
            <span>Nombre</span>
            <input
              className="input"
              name="name"
              maxLength={40}
              placeholder="Ej. Publicidad"
              required
            />
          </label>
          <button className="casita-btn" type="submit">
            Agregar
          </button>
        </form>
      </details>
      {inactive.length ? (
        <div className="casita-group">
          <h2>Desactivadas</h2>
          {inactive.map((c) => (
            <form action={setCategoryActiveAction} key={c.id}>
              <input type="hidden" name="id" value={c.id} />
              <input type="hidden" name="active" value="1" />
              <button className="casita-row" type="submit">
                <span className="what">{c.name}</span>
                <span className="casita-row-end">Reactivar</span>
              </button>
            </form>
          ))}
        </div>
      ) : null}
      {children}
    </div>
  );
}

function BudgetForm({ id, name, b }: { id: string; name: string; b: BudgetStatus | null }) {
  return (
    <form action={setBudgetAction} className="casita-form">
      <input type="hidden" name="id" value={id} />
      <label className="field">
        <span>Tope en dólares</span>
        <input
          className="input"
          name="amount"
          inputMode="decimal"
          defaultValue={b ? b.amountUsd.toFixed(2).replace(".", ",") : ""}
          placeholder="Ej. 200"
          aria-label={`Tope de ${name} en dólares`}
        />
      </label>
      <label className="field">
        <span>Cada</span>
        <select className="input" name="period" defaultValue={b?.period ?? "monthly"}>
          <option value="monthly">Mes</option>
          <option value="biweekly">Quincena</option>
        </select>
      </label>
      <button className="casita-btn" type="submit">
        Guardar tope
      </button>
      {b ? <p className="casita-compare">Déjalo vacío para quitar el tope.</p> : null}
    </form>
  );
}
