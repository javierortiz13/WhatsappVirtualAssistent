import type { ReactNode } from "react";

/** Piezas de presentación de /admin (rediseño 08/11): sin datos ni efectos. */

export function Head({
  title,
  sub,
  right,
}: {
  title: string;
  sub?: ReactNode | undefined;
  right?: ReactNode | undefined;
}) {
  return (
    <div className="rk-head">
      <div>
        <h1>{title}</h1>
        {sub ? <p className="rk-sub">{sub}</p> : null}
      </div>
      {right}
    </div>
  );
}

export function Kpi({
  label,
  value,
  sub,
  hero = false,
  tone,
}: {
  label: string;
  value: ReactNode;
  sub?: ReactNode | undefined;
  hero?: boolean;
  tone?: "warn" | "down" | "up" | undefined;
}) {
  return (
    <div className={`rk-kpi${hero ? " hero" : ""}`}>
      <span className="rk-kpi-lab">{label}</span>
      <span className={`rk-kpi-val num${tone ? ` rk-${tone}` : ""}`}>{value}</span>
      {sub ? <span className="rk-kpi-sub">{sub}</span> : null}
    </div>
  );
}

/** Etiqueta a la izquierda, valor a la derecha. `null` en el valor = encabezado de grupo. */
export function Facts({ rows }: { rows: [ReactNode, ReactNode][] }) {
  return (
    <dl className="rk-kv">
      {rows.map(([k, v], i) =>
        v === null ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: lista fija.
          <dt className="rk-kv-group" key={i}>
            {k}
          </dt>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: lista fija.
          <div key={i} style={{ display: "contents" }}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ),
      )}
    </dl>
  );
}

export function Card({
  title,
  right,
  children,
  id,
}: {
  title?: ReactNode;
  right?: ReactNode;
  children: ReactNode;
  id?: string;
}) {
  return (
    <section className="rk-card" id={id}>
      {title || right ? (
        <div className="rk-card-head">
          {title ? <h2 className="rk-h2">{title}</h2> : <span />}
          {right}
        </div>
      ) : null}
      {children}
    </section>
  );
}

export function Badge({ children, tone }: { children: ReactNode; tone?: string | undefined }) {
  return <span className={`rk-b${tone ? ` ${tone}` : ""}`}>{children}</span>;
}

/** Barras: el embudo, los niveles. `note` va debajo de la barra. */
export function Bars({
  rows,
}: {
  rows: { label: string; value: number; max: number; note?: ReactNode; tone?: string }[];
}) {
  return (
    <div className="rk-bars">
      {rows.map((r) => (
        <div className="rk-bar-row" key={r.label}>
          <span className="rk-bar-l">{r.label}</span>
          <span className="rk-bar-v">{r.value}</span>
          <span className="rk-bar" aria-hidden="true">
            <i
              className={r.tone}
              style={{ width: `${r.max ? Math.min(100, (100 * r.value) / r.max) : 0}%` }}
            />
          </span>
          {r.note ? <span className="rk-bar-n">{r.note}</span> : null}
        </div>
      ))}
    </div>
  );
}

/** ✓ / ? / ✕ de una lista de requisitos. */
export function Checks({ rows }: { rows: { state: "y" | "n" | "q"; text: ReactNode }[] }) {
  return (
    <ul className="rk-checks">
      {rows.map((r, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: lista fija.
        <li key={i}>
          <span className={`rk-ck ${r.state}`} aria-hidden="true">
            {r.state === "y" ? "✓" : r.state === "n" ? "✕" : "?"}
          </span>
          <span>
            <span className="sr-only">
              {r.state === "y" ? "Listo: " : r.state === "n" ? "Falta: " : "Revísalo: "}
            </span>
            {r.text}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Banner de ?ok= / ?error= arriba de cada sección. */
export function Banner({ ok, error }: { ok?: string | null; error?: string | null }) {
  if (ok)
    return (
      <div className="rk-alert ok" role="status">
        <span aria-hidden="true">✓</span>
        <span>{ok}</span>
      </div>
    );
  if (error)
    return (
      <div className="rk-alert red" role="alert">
        <span aria-hidden="true">!</span>
        <span>{error}</span>
      </div>
    );
  return null;
}
