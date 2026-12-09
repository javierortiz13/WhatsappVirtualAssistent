import { formatMoney } from "@caja/core/domain";
import Image from "next/image";
import Link from "next/link";
import {
  bebederoFor,
  ddmm,
  fondoFor,
  platoFor,
  rateText,
  sceneLabelRest,
  streakText,
  waPrefixLink,
} from "@/lib/casita";
import type { CasitaData } from "@/lib/casita-data";
import { doubleTapLines, lupaText } from "@/lib/rocco";
import { markNoSpendAction } from "./actions";
import { RoccoScene } from "./rocco-scene";

const img = (path: string) => `/casita/${path}.webp`;

/** Un botón que abre WhatsApp con el texto ya puesto; sin número del bot, no sale. */
function WaButton({
  href,
  className,
  children,
}: {
  href: string | null;
  className: string;
  children: React.ReactNode;
}) {
  if (!href) return null;
  return (
    <a className={className} href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}

/**
 * La casita de Rocco (A-0060, textos C1–C10): el fondo según la hora de Caracas, Rocco en su estado
 * (v2, `roccoFor`), el plato según los registros de hoy, el bebedero lleno con «Hoy no gasté» y la
 * pizarra con la tasa BCV y su fecha. Rocco y el fondo cargan primero; lo demás, después.
 */
export function CasitaHome({
  data,
  now,
  waNumber,
}: {
  data: CasitaData;
  now: Date;
  waNumber: string | null;
}) {
  const anotar = waPrefixLink(waNumber, "Anotar: ");
  const cobre = waPrefixLink(waNumber, "Cobré: ");
  return (
    <div className="casita">
      <div className="casita-top">
        <span className="casita-pill">
          <Image src={img("piezas/fueguito")} alt="" width={17} height={20} unoptimized />
          {streakText(data.streak)}
        </span>
        {data.points ? (
          <>
            <span className="casita-pill">{data.points.total} pts</span>
            <span className="casita-pill level">{data.points.levelName}</span>
            <a className="casita-pill" href="/closet">
              {data.points.huesitos} huesitos
            </a>
          </>
        ) : null}
      </div>

      <RoccoScene
        fondo={fondoFor(now)}
        state={data.rocco.state}
        text={data.rocco.text}
        labelRest={sceneLabelRest({ today: data.today, streak: data.streak, rate: data.rate })}
        plato={platoFor(data.records)}
        bebedero={bebederoFor(data.noSpendToday)}
        board={
          data.rate
            ? {
                date: ddmm(data.rate.date),
                rate: rateText(data.rate.value),
                lupa: lupaText(data.rate),
              }
            : null
        }
        tapLines={doubleTapLines(data.records)}
      />

      <WaButton href={anotar} className="casita-feed">
        <Image
          src={img("piezas/croqueta")}
          alt=""
          width={30}
          height={27}
          loading="lazy"
          unoptimized
        />
        Darle de comer
      </WaButton>
      <div className="casita-actions">
        <WaButton href={cobre} className="casita-btn">
          <span aria-hidden="true" className="casita-emoji">
            💵
          </span>
          Cobré
        </WaButton>
        {data.noSpendToday ? (
          <WaButton href={anotar} className="casita-btn">
            Anotar algo más
          </WaButton>
        ) : data.canNoSpend ? (
          <form action={markNoSpendAction} className="casita-btn-form">
            <button type="submit" className="casita-btn">
              <Image
                src={img("piezas/bebedero-lleno")}
                alt=""
                width={28}
                height={15}
                loading="lazy"
                unoptimized
              />
              Hoy no gasté
            </button>
          </form>
        ) : null}
      </div>

      <Link href="/mi-plata" className="casita-chips">
        <span className="casita-chip">
          Hoy salió
          <strong className="casita-chip-n">
            −{formatMoney(data.today.expenses.total, "USD")}
          </strong>
        </span>
        <span className="casita-chip">
          Hoy entró
          <strong className="casita-chip-n mint">
            +{formatMoney(data.today.incomes.total, "USD")}
          </strong>
        </span>
      </Link>
    </div>
  );
}
