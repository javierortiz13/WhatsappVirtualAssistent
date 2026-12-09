"use client";

import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import { ROCCO_IMAGES, type RoccoState, STATE_LABEL, WAKE_TEXT } from "@/lib/rocco";

const img = (path: string) => `/casita/${path}.webp`;
/** Lo que dura un toque (con lupa, despierto o una frase) antes de volver al estado del día. */
const TAP_MS = 5000;
/** Dos toques en este tiempo son un doble toque. */
const DOUBLE_MS = 400;

export type RoccoSceneProps = {
  fondo: string;
  state: RoccoState;
  text: string;
  /** C10 sin el `Rocco {estado}.` del principio (lo pone la escena según lo que se ve). */
  labelRest: string;
  plato: string;
  bebedero: string;
  board: { date: string; rate: string; lupa: string } | null;
  /** Las frases del doble toque (solo las que son verdad hoy). */
  tapLines: string[];
};

/**
 * La escena de la casita (v2): el fondo, la pizarra, Rocco en su estado, el plato y el bebedero.
 * Tocar la pizarra: Rocco con lupa y la tasa. Doble toque en Rocco (menos dormido): una frase al
 * azar. Rocco dormido, tocado: se despierta un momento. La burbuja se anuncia (aria-live).
 */
export function RoccoScene(p: RoccoSceneProps) {
  const [tap, setTap] = useState<{ state: RoccoState; text: string } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lastClick = useRef(0);
  useEffect(() => () => clearTimeout(timer.current), []);

  const show = (state: RoccoState, text: string) => {
    clearTimeout(timer.current);
    setTap({ state, text });
    timer.current = setTimeout(() => setTap(null), TAP_MS);
  };
  const state = tap?.state ?? p.state;
  const text = tap?.text ?? p.text;
  const rocco = ROCCO_IMAGES[state];

  const onRocco = () => {
    if (p.state === "dormido") return show("esperando", WAKE_TEXT);
    const t = Date.now();
    if (t - lastClick.current < DOUBLE_MS && p.tapLines.length) {
      lastClick.current = 0;
      const line = p.tapLines[Math.floor(Math.random() * p.tapLines.length)] ?? p.tapLines[0];
      if (line) show(p.state, line);
      return;
    }
    lastClick.current = t;
  };

  return (
    <div className="casita-scene">
      <div
        className="casita-art"
        role="img"
        aria-label={`Rocco ${STATE_LABEL[state]}. ${p.labelRest}`}
      >
        <Image
          className="casita-bg"
          src={img(`fondos/${p.fondo}`)}
          alt=""
          width={780}
          height={1040}
          priority
          unoptimized
        />
        {p.board ? (
          <div className="casita-board" aria-hidden="true">
            <span className="l1">Tasa BCV · {p.board.date}</span>
            <span className="l2">{p.board.rate}</span>
          </div>
        ) : null}
        <Image
          className={`casita-rocco st-${state}`}
          src={img(`rocco/${rocco.file}`)}
          alt=""
          width={rocco.w}
          height={rocco.h}
          priority
          unoptimized
        />
        <Image
          className="casita-plato"
          src={img(`piezas/${p.plato}`)}
          alt=""
          width={374}
          height={247}
          loading="lazy"
          unoptimized
        />
        <Image
          className="casita-bebedero"
          src={img(`piezas/${p.bebedero}`)}
          alt=""
          width={427}
          height={227}
          loading="lazy"
          unoptimized
        />
      </div>
      {p.board ? (
        <button
          type="button"
          className="casita-hit casita-hit-board"
          aria-label="Ver la tasa BCV"
          onClick={() => p.board && show("con_lupa", p.board.lupa)}
        />
      ) : null}
      <button
        type="button"
        className="casita-hit casita-hit-rocco"
        aria-label={p.state === "dormido" ? "Despertar a Rocco" : "Tocar dos veces a Rocco"}
        onClick={onRocco}
      />
      <p className="casita-bubble" aria-live="polite">
        {text}
      </p>
    </div>
  );
}
