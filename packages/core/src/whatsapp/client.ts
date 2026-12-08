/**
 * Cliente mínimo de la WhatsApp Cloud API (Graph API) con `fetch`. El SDK oficial de Node está
 * archivado desde 2023. Valida los límites de la API antes de enviar para fallar en tests y no
 * en producción. No reintenta: eso lo decide el worker según `MetaApiError.retryable`.
 */
export const LIMITS = {
  textBody: 4096,
  interactiveBody: 1024,
  buttons: 3,
  buttonTitle: 20,
  listButton: 20,
  listSections: 10,
  listRows: 10,
  sectionTitle: 24,
  rowTitle: 24,
  rowDescription: 72,
} as const;

export type Button = { id: string; title: string };
export type ListRow = { id: string; title: string; description?: string };
export type ListSection = { title?: string; rows: ListRow[] };

export type MediaInfo = {
  id: string;
  url: string;
  mimeType: string;
  sha256: string | null;
  fileSize: number | null;
};

export class MetaApiError extends Error {
  readonly status: number;
  readonly code: number | null;
  readonly retryable: boolean;
  readonly details: unknown;
  constructor(message: string, status: number, code: number | null, details: unknown) {
    super(message);
    this.name = "MetaApiError";
    this.status = status;
    this.code = code;
    this.details = details;
    // 429 y 5xx se reintentan; 4xx (número bloqueó, ventana cerrada, payload inválido) no.
    this.retryable = status === 429 || status >= 500;
  }
}

export class LimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LimitError";
  }
}

export type MetaClientOptions = {
  accessToken: string;
  phoneNumberId: string;
  graphVersion?: string;
  fetchImpl?: typeof fetch;
  baseUrl?: string;
  timeoutMs?: number;
  /**
   * Meta rechazó la clave de acceso (401 o código 190: vencida, revocada o sin permiso). Sin clave
   * no sale ninguna respuesta, así que el worker avisa a Sentry (30/11: venció y nadie se enteró
   * en dos días). Solo el código: nunca la clave, el número ni el mensaje.
   */
  onAuthError?: (e: { status: number; code: number | null }) => void;
};

/**
 * `messageStatus`: lo que Meta devuelve junto al id (`accepted`, o `held_for_quality_assessment`
 * cuando está «paceando» una plantilla de marketing nueva). null si no vino.
 */
type SendResult = { waMessageId: string; messageStatus?: string | null };

export type TemplateInfo = {
  status?: string;
  category?: string;
  quality_score?: { score?: string };
};

export class MetaClient {
  readonly #token: string;
  readonly #phoneNumberId: string;
  readonly #base: string;
  readonly #fetch: typeof fetch;
  readonly #timeoutMs: number;
  readonly #onAuthError: MetaClientOptions["onAuthError"];

  constructor(opts: MetaClientOptions) {
    this.#token = opts.accessToken;
    this.#phoneNumberId = opts.phoneNumberId;
    const version = opts.graphVersion ?? "v24.0";
    this.#base = `${opts.baseUrl ?? "https://graph.facebook.com"}/${version}`;
    this.#fetch = opts.fetchImpl ?? fetch;
    this.#timeoutMs = opts.timeoutMs ?? 15_000;
    this.#onAuthError = opts.onAuthError;
  }

  /** 401 o código 190: la clave no sirve. El aviso nunca rompe el envío ni cambia el error. */
  #authCheck(status: number, code: number | null): void {
    if (status !== 401 && code !== 190) return;
    try {
      this.#onAuthError?.({ status, code });
    } catch {
      // El aviso es secundario: el error de Meta sigue su camino.
    }
  }

  get phoneNumberId(): string {
    return this.#phoneNumberId;
  }

  async sendText(
    to: string,
    body: string,
    opts: { previewUrl?: boolean; replyTo?: string } = {},
  ): Promise<SendResult> {
    assertLen("texto", body, LIMITS.textBody);
    return this.#sendMessage(to, {
      type: "text",
      text: { body, preview_url: opts.previewUrl ?? false },
      ...(opts.replyTo ? { context: { message_id: opts.replyTo } } : {}),
    });
  }

  /**
   * Plantilla aprobada en WhatsApp Manager: la única forma de escribir fuera de la ventana de 24 h
   * (0017, avisos de borrado por impago). `params` llena {{1}}, {{2}}… del cuerpo.
   */
  /**
   * Plantilla aprobada. `quickReplyPayloads` (US-SR-07): el payload de cada botón de respuesta
   * rápida, en orden, para que el toque llegue con un id propio (`signup:resume`…).
   */
  async sendTemplate(
    to: string,
    name: string,
    languageCode: string,
    params: string[],
    opts: { quickReplyPayloads?: string[] } = {},
  ): Promise<SendResult> {
    const components: Record<string, unknown>[] = [];
    if (params.length)
      components.push({
        type: "body",
        parameters: params.map((text) => ({ type: "text", text })),
      });
    (opts.quickReplyPayloads ?? []).forEach((payload, i) => {
      components.push({
        type: "button",
        sub_type: "quick_reply",
        index: String(i),
        parameters: [{ type: "payload", payload }],
      });
    });
    return this.#sendMessage(to, {
      type: "template",
      template: {
        name,
        language: { code: languageCode },
        ...(components.length ? { components } : {}),
      },
    });
  }

  /** Campos del número de la plataforma (calidad, límite de mensajes). Lanza si Meta no deja. */
  async phoneNumberFields(fields: string): Promise<Record<string, unknown>> {
    return (await this.#get(
      `/${this.#phoneNumberId}?fields=${encodeURIComponent(fields)}`,
    )) as Record<string, unknown>;
  }

  /** Estado, categoría y calidad de una plantilla de la cuenta (WABA). null si no existe. */
  async templateInfo(wabaId: string, name: string): Promise<TemplateInfo | null> {
    const r = (await this.#get(
      `/${wabaId}/message_templates?name=${encodeURIComponent(name)}&fields=name,status,category,quality_score`,
    )) as { data?: (TemplateInfo & { name?: string })[] };
    return (r.data ?? []).find((t) => t.name === name) ?? null;
  }

  async sendButtons(
    to: string,
    body: string,
    buttons: Button[],
    opts: { footer?: string } = {},
  ): Promise<SendResult> {
    assertLen("cuerpo", body, LIMITS.interactiveBody);
    if (buttons.length < 1 || buttons.length > LIMITS.buttons) {
      throw new LimitError(`entre 1 y ${LIMITS.buttons} botones; recibidos ${buttons.length}`);
    }
    for (const b of buttons) {
      assertLen(`título de botón "${b.title}"`, b.title, LIMITS.buttonTitle);
      assertLen("id de botón", b.id, 256);
    }
    return this.#sendMessage(to, {
      type: "interactive",
      interactive: {
        type: "button",
        body: { text: body },
        ...(opts.footer ? { footer: { text: opts.footer } } : {}),
        action: {
          buttons: buttons.map((b) => ({ type: "reply", reply: { id: b.id, title: b.title } })),
        },
      },
    });
  }

  async sendList(
    to: string,
    body: string,
    buttonLabel: string,
    sections: ListSection[],
    opts: { header?: string; footer?: string } = {},
  ): Promise<SendResult> {
    assertLen("cuerpo", body, LIMITS.interactiveBody);
    assertLen("etiqueta de lista", buttonLabel, LIMITS.listButton);
    if (sections.length < 1 || sections.length > LIMITS.listSections) {
      throw new LimitError(`entre 1 y ${LIMITS.listSections} secciones`);
    }
    const totalRows = sections.reduce((n, s) => n + s.rows.length, 0);
    if (totalRows < 1 || totalRows > LIMITS.listRows) {
      throw new LimitError(`entre 1 y ${LIMITS.listRows} filas en total; recibidas ${totalRows}`);
    }
    for (const s of sections) {
      if (s.title) assertLen("título de sección", s.title, LIMITS.sectionTitle);
      for (const r of s.rows) {
        assertLen(`título de fila "${r.title}"`, r.title, LIMITS.rowTitle);
        if (r.description) assertLen("descripción de fila", r.description, LIMITS.rowDescription);
        assertLen("id de fila", r.id, 200);
      }
    }
    return this.#sendMessage(to, {
      type: "interactive",
      interactive: {
        type: "list",
        ...(opts.header ? { header: { type: "text", text: opts.header } } : {}),
        body: { text: body },
        ...(opts.footer ? { footer: { text: opts.footer } } : {}),
        action: {
          button: buttonLabel,
          sections: sections.map((s) => ({
            ...(s.title ? { title: s.title } : {}),
            rows: s.rows.map((r) => ({
              id: r.id,
              title: r.title,
              ...(r.description ? { description: r.description } : {}),
            })),
          })),
        },
      },
    });
  }

  /**
   * Sube un archivo a Meta (`POST /{phone-number-id}/media`, multipart) y devuelve su media id.
   * Meta lo guarda 30 días: quien llama lo vuelve a subir cuando vence (F01, A-0057).
   */
  async uploadMedia(bytes: Uint8Array, mimeType: string, filename: string): Promise<string> {
    const form = new FormData();
    form.append("messaging_product", "whatsapp");
    form.append("type", mimeType);
    form.append("file", new Blob([new Uint8Array(bytes)], { type: mimeType }), filename);
    const res = await this.#fetch(`${this.#base}/${this.#phoneNumberId}/media`, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.#token}` },
      body: form,
      signal: AbortSignal.timeout(this.#timeoutMs * 2),
    });
    const text = await res.text();
    let json: { id?: string; error?: { message?: string; code?: number } } | null = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (!res.ok || !json?.id) {
      this.#authCheck(res.status, json?.error?.code ?? null);
      throw new MetaApiError(
        json?.error?.message ?? `subida de medio falló: ${res.status}`,
        res.ok ? 502 : res.status,
        json?.error?.code ?? null,
        json,
      );
    }
    return json.id;
  }

  /** Video ya subido (media id), con su texto debajo. */
  async sendVideo(to: string, mediaId: string, caption: string): Promise<SendResult> {
    assertLen("caption", caption, LIMITS.interactiveBody);
    return this.#sendMessage(to, { type: "video", video: { id: mediaId, caption } });
  }

  /** Imagen ya subida (media id), con su texto debajo. */
  async sendImage(to: string, mediaId: string, caption: string): Promise<SendResult> {
    assertLen("caption", caption, LIMITS.interactiveBody);
    return this.#sendMessage(to, { type: "image", image: { id: mediaId, caption } });
  }

  /** Reacción con un emoji sobre un mensaje del usuario. Gratis, no cuenta como mensaje de servicio. */
  async sendReaction(to: string, waMessageId: string, emoji: string): Promise<SendResult> {
    return this.#sendMessage(to, {
      type: "reaction",
      reaction: { message_id: waMessageId, emoji },
    });
  }

  /** Marca como leído y muestra "escribiendo…" hasta que respondamos o pasen 25 s. Solo si vamos a responder. */
  async markReadWithTyping(waMessageId: string): Promise<void> {
    await this.#post(`/${this.#phoneNumberId}/messages`, {
      messaging_product: "whatsapp",
      status: "read",
      message_id: waMessageId,
      typing_indicator: { type: "text" },
    });
  }

  async markRead(waMessageId: string): Promise<void> {
    await this.#post(`/${this.#phoneNumberId}/messages`, {
      messaging_product: "whatsapp",
      status: "read",
      message_id: waMessageId,
    });
  }

  /** La URL devuelta vence a los 5 minutos y requiere el token para descargarla. */
  async getMediaInfo(mediaId: string): Promise<MediaInfo> {
    const r = (await this.#get(`/${mediaId}`)) as {
      id?: string;
      url: string;
      mime_type: string;
      sha256?: string;
      file_size?: number;
    };
    return {
      id: r.id ?? mediaId,
      url: r.url,
      mimeType: r.mime_type,
      sha256: r.sha256 ?? null,
      fileSize: r.file_size ?? null,
    };
  }

  async downloadMedia(
    url: string,
    maxBytes: number,
  ): Promise<{ bytes: Uint8Array; mimeType: string | null }> {
    const res = await this.#fetch(url, {
      headers: { Authorization: `Bearer ${this.#token}` },
      signal: AbortSignal.timeout(this.#timeoutMs * 2),
    });
    if (!res.ok) {
      this.#authCheck(res.status, null);
      throw new MetaApiError(`descarga de medio falló: ${res.status}`, res.status, null, null);
    }
    const len = Number(res.headers.get("content-length") ?? "0");
    if (len > maxBytes)
      throw new LimitError(`medio de ${len} bytes supera el máximo de ${maxBytes}`);
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.byteLength > maxBytes)
      throw new LimitError(`medio de ${buf.byteLength} bytes supera el máximo de ${maxBytes}`);
    return { bytes: buf, mimeType: res.headers.get("content-type") };
  }

  async #sendMessage(to: string, message: Record<string, unknown>): Promise<SendResult> {
    const r = (await this.#post(`/${this.#phoneNumberId}/messages`, {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to,
      ...message,
    })) as { messages?: { id: string; message_status?: string }[] };
    const id = r.messages?.[0]?.id;
    if (!id) throw new MetaApiError("respuesta sin id de mensaje", 502, null, r);
    return { waMessageId: id, messageStatus: r.messages?.[0]?.message_status ?? null };
  }

  async #post(path: string, body: unknown): Promise<unknown> {
    return this.#request("POST", path, body);
  }

  async #get(path: string): Promise<unknown> {
    return this.#request("GET", path, undefined);
  }

  async #request(method: "GET" | "POST", path: string, body: unknown): Promise<unknown> {
    const res = await this.#fetch(`${this.#base}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.#token}`,
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(this.#timeoutMs),
    });
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = { raw: text };
    }
    if (!res.ok) {
      const err = (json as { error?: { message?: string; code?: number } } | null)?.error;
      this.#authCheck(res.status, err?.code ?? null);
      throw new MetaApiError(
        err?.message ?? `Meta respondió ${res.status}`,
        res.status,
        err?.code ?? null,
        json,
      );
    }
    return json;
  }
}

function assertLen(what: string, value: string, max: number): void {
  if (value.length === 0) throw new LimitError(`${what} vacío`);
  if (value.length > max)
    throw new LimitError(`${what} supera ${max} caracteres (${value.length})`);
}
