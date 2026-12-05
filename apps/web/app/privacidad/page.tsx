import type { Metadata } from "next";
import { PRIVACY_CONTACT } from "@/lib/contact";
import "../legal.css";

export const metadata: Metadata = { title: "Política de privacidad" };

/** Política de privacidad pública. Meta la exige para publicar la app; refleja la Fase 2 del diseño. */
export default function Privacidad() {
  return (
    <main className="legal">
      <h1>Política de privacidad</h1>
      <p className="updated">Rocco · última actualización: 4 de diciembre de 2026</p>

      <p>
        Rocco (antes «Asistente de Caja») es un servicio para personas y dueños de negocios pequeños
        que registra gastos, ventas, cuentas y cierres a través de WhatsApp y de un panel web. Esta
        política explica qué datos tratamos, para qué, por cuánto tiempo y cómo puedes ejercer tus
        derechos.
      </p>

      <h2>Responsable</h2>
      <p>
        JP Software Dev (Javier Ortiz). Contacto:{" "}
        <a href={`mailto:${PRIVACY_CONTACT}`}>{PRIVACY_CONTACT}</a>.
      </p>

      <h2>Datos que tratamos</h2>
      <ul>
        <li>
          <strong>Identificación:</strong> tu número de WhatsApp, tu nombre de perfil de WhatsApp y
          el correo con el que entras al panel.
        </li>
        <li>
          <strong>Mensajes:</strong> el texto de los mensajes que le envías a Rocco, las notas de
          voz y las fotos de facturas que decides compartir, y las respuestas que te enviamos.
        </li>
        <li>
          <strong>Datos del negocio:</strong> nombre, tipo, categorías, movimientos de caja (montos,
          monedas, fechas, descripciones) y la tasa de cambio aplicada.
        </li>
        {/* P-1 (decisión del fundador 2A, 18/11). */}
        <li>
          <strong>Recordatorios y preferencias:</strong> lo que le pides a Rocco que te recuerde
          (qué, cuándo y, si lo dices, un monto o el nombre de otra persona), los días que nos dices
          que no tuviste gastos, si activaste o apagaste los avisos de Rocco, y tu racha, calculada
          con tus registros.
        </li>
        {/* PR-R1 (strings de puntos v1.2, con P4-B). */}
        <li>
          <strong>Puntos, niveles e invitaciones:</strong> tus puntos y de qué acción vino cada uno,
          tu nivel, los regalos que recibiste o tienes pendientes, tu código para invitar y, si
          invitas a alguien o llegaste con el código de alguien, quién invitó a quién y en qué paso
          va esa persona (si se registró, si ya anotó algo y si pagó su primer mes).
        </li>
        {/* Cobro por Pago Móvil (agencia, 04/12). */}
        <li>
          <strong>Pagos:</strong> la captura del comprobante cuando pagas tu plan por WhatsApp, para
          verificar el pago.
        </li>
        <li>
          <strong>Registro sin terminar:</strong> en qué paso te quedaste, cuándo escribiste por
          última vez, si Rocco te escribió para recordártelo y si pediste que no te escriba.
        </li>
        <li>
          <strong>Datos técnicos:</strong> identificadores de mensajes de WhatsApp, marcas de
          tiempo, registros de errores y métricas de uso sin contenido de los mensajes. Si abres un
          enlace de invitación, guardamos una cookie con solo el código de invitación durante 30
          días, para no perderlo mientras te registras.
        </li>
      </ul>

      <h2>Para qué los usamos</h2>
      <ul>
        <li>Interpretar tus mensajes y registrar movimientos de caja que tú confirmas.</li>
        <li>Mostrarte cierres, resúmenes y el historial en el panel.</li>
        <li>Enviarte respuestas y avisos por WhatsApp relacionados con tu caja.</li>
        <li>
          Enviarte los recordatorios que pides y, si le escribiste a Rocco en las últimas 24 horas,
          un mensaje en la noche, entre las 6 y las 8:30 pm: lo que anotaste ese día o, si no
          anotaste nada, un aviso para que no se te pase. Ese mensaje llega una vez al día como
          máximo y no llega los días que marcas «sin gastos». Si después de 3 avisos seguidos no
          anotas nada, los pausamos 14 días.
        </li>
        {/* P-2c v3 (ritmo diario v2, agencia 04/12, A-0055). */}
        <li>
          Mientras le escribas a Rocco, te puede escribir hasta 3 veces al día (mañana, almuerzo y
          noche). Si aceptas sus recordatorios, cuando dejes de escribirle te manda uno al día,
          máximo 3 días, y para. Lo bajas con «menos mensajes» y lo apagas con «no me recuerdes»,
          «no me escribas» o el botón de esos mensajes.
        </li>
        {/* P-3 (decisión del fundador 2A, 18/11). */}
        <li>
          Si en un recordatorio mencionas a otra persona, ese dato solo se usa para mostrártelo a
          ti. Rocco nunca le escribe a esa persona ni usa ese dato para nada más.
        </li>
        {/* PR-R2 y PR-R5 (con P4-B). */}
        <li>
          Calcular tus puntos y tu nivel con lo que anotas, darte los regalos del programa (mensajes
          extra, días de prueba, días en tu plan y descuentos en tu plan de Rocco) y, si invitas a
          alguien, darte lo que te toca. A quien te invitó solo le mostramos en qué paso vas, nunca
          tu nombre, tu número, tus montos ni tus movimientos. No mostramos tus puntos a otros
          usuarios.
        </li>
        <li>
          Para evitar abusos de las invitaciones, revisamos si el número de quien llega invitado ya
          está en Rocco (también el número que guardamos de un registro sin terminar) y comparamos
          el correo del panel y los datos de pago que reportas con los de quien invitó. Eso solo lo
          ve el equipo de Rocco para revisar la invitación. No recogemos datos de tu teléfono ni de
          tu dispositivo.
        </li>
        <li>
          Puedes apagar estos avisos cuando quieras. Con «no me recuerdes» apagas el mensaje de la
          noche y los avisos adelantados de tus recordatorios; con «no me escribas», todo lo que
          Rocco te manda por su cuenta, salvo los avisos sobre un pago tuyo o el borrado de tus
          datos. Antes de apagarlos, Rocco te pide confirmar, y mientras no contestes no te los
          manda. También puedes hacerlo en Ajustes, y volver a encenderlos con «actívame los avisos»
          o «ya puedes escribirme».
        </li>
        <li>
          Si empiezas a crear tu cuenta por WhatsApp y no la terminas, Rocco puede escribirte una
          sola vez para ayudarte a terminarla. Si le escribes «no me escribas» o tocas ese botón, no
          lo hace y no te vuelve a escribir por su cuenta.
        </li>
        <li>Mantener la seguridad, prevenir abusos y corregir fallas del servicio.</li>
      </ul>
      <p>No vendemos tus datos ni los usamos para publicidad.</p>

      <h2>Proveedores que procesan datos por nosotros</h2>
      <ul>
        <li>Meta Platforms (WhatsApp Business Platform) para enviar y recibir mensajes.</li>
        <li>Supabase (base de datos y almacenamiento cifrado) y Vercel y Railway (servidores).</li>
        <li>
          Anthropic para interpretar el texto de los mensajes; Deepgram para transcribir notas de
          voz. Estos proveedores no conservan tus datos para entrenar modelos.
        </li>
        <li>
          Resend para los correos de acceso al panel y para los avisos de pagos al fundador de Rocco
          (esos avisos no llevan datos de los clientes).
        </li>
        <li>
          Sentry para registrar fallas técnicas del servicio (qué falló, dónde y datos técnicos como
          el navegador), nunca el contenido de tus mensajes. Better Stack para vigilar que el
          servicio esté en línea; no recibe datos tuyos.
        </li>
      </ul>

      <h2>Conservación</h2>
      <ul>
        <li>
          El texto de los mensajes se borra a los 90 días. Las notas de voz se borran al
          transcribirse.
        </li>
        <li>Las fotos de facturas se conservan 12 meses y luego se borran.</li>
        <li>Las capturas de pago se conservan 12 meses y luego se borran.</li>
        <li>Los movimientos de caja se conservan mientras tu cuenta esté activa.</li>
        {/* P-4 (decisión del fundador 2A, 18/11). */}
        <li>
          Cada recordatorio se borra 90 días después de que Rocco te lo recuerda, lo marcas como
          hecho, vence o lo borras. Si tocas «Borrar», el recordatorio pierde su texto al instante;
          los mensajes del chat donde aparece (el tuyo y los de Rocco) se borran a los 90 días, como
          todos los mensajes. Tus preferencias de avisos y los días sin gastos se conservan mientras
          tengas la cuenta y se borran con ella.
        </li>
        {/* PR-R3 (con P4-B). */}
        <li>
          Tus puntos, tu nivel y tus regalos se conservan mientras tengas la cuenta y se borran con
          ella. Quién te invitó, o a quién invitaste, se guarda hasta 30 días después del último
          paso y nunca más de 12 meses desde que esa persona creó su cuenta; después borramos ese
          vínculo. Si una de las dos cuentas se elimina, el vínculo se borra con ella. Lo que ya
          recibiste por invitar queda en tu cuenta.
        </li>
        <li>
          Si empiezas a crear tu cuenta por WhatsApp y no la terminas, 90 días después de tu último
          mensaje borramos ese registro: tu número, tu nombre y tus respuestas. Si le pediste a
          Rocco que no te escriba, o si ya te escribió una vez para recordártelo, guardamos solo tu
          número y una nota de eso, con la fecha, para que no te vuelva a escribir por su cuenta.
        </li>
        <li>
          Si dejas de pagar, tus datos se conservan 90 días desde la suspensión (te avisamos antes)
          y luego pasan a la papelera.
        </li>
        <li>
          Al eliminar tu cuenta, queda 15 días en la papelera para que puedas recuperarla si fue un
          error; no usamos esos datos en ese plazo y al día 15 se borran todos para siempre.
        </li>
      </ul>

      <h2>Tus derechos</h2>
      <p>
        Puedes pedir acceso, corrección, exportación o eliminación de tus datos escribiendo a{" "}
        <a href={`mailto:${PRIVACY_CONTACT}`}>{PRIVACY_CONTACT}</a> o siguiendo las instrucciones en{" "}
        <a href="/eliminar-datos">/eliminar-datos</a>. Respondemos en un máximo de 15 días.
      </p>

      <h2>Seguridad</h2>
      <p>
        Los datos viajan cifrados, se guardan aislados por negocio y solo acceden a ellos las
        personas que tú autorizas con su número o correo. Ninguna acción que cambie tu caja se
        ejecuta sin tu confirmación.
      </p>

      <h2>Cambios</h2>
      <p>
        Si esta política cambia de forma relevante te avisaremos por WhatsApp o en el panel. La
        versión vigente está siempre en esta dirección.
      </p>
    </main>
  );
}
