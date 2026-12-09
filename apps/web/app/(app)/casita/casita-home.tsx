import { formatMoney } from "@caja/core/domain";
import Image from "next/image";
import Link from "next/link";
import {
  bebederoFor,
  bubbleFor,
  ddmm,
  fondoFor,
  platoFor,
  rateText,
  sceneLabel,
  streakText,
  waPrefixLink,
} from "@/lib/casita";
import type { CasitaData } from "@/lib/casita-data";
import { markNoSpendAction } from "./actions";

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
 * La casita de Rocco v1 (A-0060, textos C1–C10). Rocco estático (esperando), el fondo según la hora
 * de Caracas, el plato según los registros de hoy, el bebedero lleno con «Hoy no gasté» y la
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
  const bubble = bubbleFor({
    now,
    name: data.name,
    today: data.today,
    noSpendToday: data.noSpendToday,
  });
  const anotar = waPrefixLink(waNumber, "Anotar: ");
  const cobre = waPrefixLink(waNumber, "Cobré: ");
  const label = sceneLabel({
    state: bubble.state,
    today: data.today,
    streak: data.streak,
    rate: data.rate,
  });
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
          </>
        ) : null}
      </div>

      <div className="casita-scene">
        <div className="casita-art" role="img" aria-label={label}>
          <Image
            className="casita-bg"
            src={img(`fondos/${fondoFor(now)}`)}
            alt=""
            width={780}
            height={1040}
            priority
            unoptimized
          />
          {data.rate ? (
            <div className="casita-board" aria-hidden="true">
              <span className="l1">Tasa BCV · {ddmm(data.rate.date)}</span>
              <span className="l2">{rateText(data.rate.value)}</span>
            </div>
          ) : null}
          <Image
            className="casita-rocco"
            src={img("rocco/1-esperando")}
            alt=""
            width={480}
            height={607}
            priority
            unoptimized
          />
          <Image
            className="casita-plato"
            src={img(`piezas/${platoFor(data.records)}`)}
            alt=""
            width={374}
            height={247}
            loading="lazy"
            unoptimized
          />
          <Image
            className="casita-bebedero"
            src={img(`piezas/${bebederoFor(data.noSpendToday)}`)}
            alt=""
            width={427}
            height={227}
            loading="lazy"
            unoptimized
          />
        </div>
        <p className="casita-bubble">{bubble.text}</p>
      </div>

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
