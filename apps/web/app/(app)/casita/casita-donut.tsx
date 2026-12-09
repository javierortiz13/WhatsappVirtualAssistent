import { Decimal, formatMoney } from "@caja/core/domain";
import { type DonutSlice, donutGradient } from "@/lib/casita";

/**
 * La dona de S2 y S3: un anillo con el total al centro. Cada porción va también en la lista de
 * abajo con su nombre y monto, así que el color nunca es lo único que la identifica.
 */
export function CasitaDonut({ slices, label }: { slices: DonutSlice[]; label: string }) {
  const total = slices.reduce((s, x) => s.plus(x.usd), new Decimal(0));
  const desc = slices.map((s) => `${s.name} ${s.pct} %`).join(", ");
  return (
    <figure className="casita-donut-wrap">
      <div
        className="casita-donut"
        role="img"
        aria-label={`${label}: ${desc}`}
        style={{ background: donutGradient(slices) }}
      >
        <span className="casita-donut-hole">
          <strong className="num">{formatMoney(total, "USD")}</strong>
        </span>
      </div>
      <figcaption className="casita-compare">{label}</figcaption>
    </figure>
  );
}

/** El punto de color de una porción, junto a su nombre. */
export function SliceDot({ color }: { color: string }) {
  return <span className="casita-dot" style={{ background: color }} aria-hidden="true" />;
}
