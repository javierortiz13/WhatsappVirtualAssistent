import Link from "next/link";
import type { ReactNode } from "react";

export type CasitaAjustesProps = {
  /** «Mi plan»: el mismo texto de hoy (prueba, vencimiento), con su color. */
  plan: { text: string; className: string };
  pendingPhones: number;
  /** «Avisos y mensajes del día»: con `prefs`, como hoy. */
  prefs: boolean;
  assistantUrl: string | null;
  isAdmin: boolean;
};

function Row({
  href,
  children,
  extra,
  danger,
}: {
  href: string;
  children: ReactNode;
  extra?: ReactNode;
  danger?: boolean;
}) {
  const external = href.startsWith("https://");
  const body = (
    <>
      <span className="what">{children}</span>
      <span className="casita-row-end">
        {extra}
        {danger ? null : <span aria-hidden="true">›</span>}
      </span>
    </>
  );
  return external ? (
    <a className="casita-row" href={href} target="_blank" rel="noreferrer">
      {body}
    </a>
  ) : (
    <Link className={`casita-row${danger ? " danger" : ""}`} href={href}>
      {body}
    </Link>
  );
}

/**
 * Ajustes de la casita (A-0060, A1). Cada fila lleva a lo que ya existe; pagos, prueba,
 * privacidad y borrar la cuenta, con sus pantallas y textos de hoy. «Sonidos de Rocco» no sale
 * en v1.
 */
export function CasitaAjustes(p: CasitaAjustesProps) {
  return (
    <div className="casita-page">
      <h1 className="casita-h1">Ajustes</h1>
      <section className="casita-group" aria-labelledby="aj-cuenta">
        <h2 id="aj-cuenta">Tu cuenta</h2>
        <Row
          href="/ajustes/plan"
          extra={<span className={`casita-row-sub ${p.plan.className}`}>{p.plan.text}</span>}
        >
          Mi plan
        </Row>
        <Row href="/ajustes/perfil">Perfil</Row>
        <Row href="/ajustes/negocio">Negocio</Row>
        <Row
          href="/ajustes/numeros"
          extra={p.pendingPhones > 0 ? <span className="badge warn">{p.pendingPhones}</span> : null}
        >
          Números de WhatsApp
        </Row>
      </section>
      <section className="casita-group" aria-labelledby="aj-rocco">
        <h2 id="aj-rocco">Rocco</h2>
        {p.prefs ? <Row href="/ajustes/avisos">Avisos y mensajes del día</Row> : null}
        <Row href="/instalar">Ponerme en tu pantalla de inicio</Row>
        {p.assistantUrl ? <Row href={p.assistantUrl}>Abrir el chat con Rocco</Row> : null}
      </section>
      <section className="casita-group">
        <Row href="/privacidad">Privacidad y datos</Row>
        <form action="/auth/logout" method="post">
          <button className="casita-row" type="submit">
            <span className="what">Cerrar sesión</span>
          </button>
        </form>
        <Row href="/ajustes/negocio#eliminar" danger>
          Borrar mi cuenta
        </Row>
      </section>
      {p.isAdmin ? (
        <section className="casita-group">
          <Row href="/admin">Consola de administración</Row>
        </section>
      ) : null}
    </div>
  );
}
