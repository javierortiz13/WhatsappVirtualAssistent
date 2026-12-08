"use client";

import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { backFor, type CasitaTab, tabFor } from "@/lib/casita";

const TABS: { tab: CasitaTab; href: string; label: string; icon: string }[] = [
  { tab: "casita", href: "/inicio", label: "Casita", icon: "tab-casita" },
  { tab: "plata", href: "/mi-plata", label: "Mi plata", icon: "tab-mi-plata" },
  { tab: "closet", href: "/closet", label: "Su closet", icon: "tab-closet" },
  { tab: "ajustes", href: "/ajustes", label: "Ajustes", icon: "tab-ajustes" },
];

/**
 * La casita de Rocco v1 (A-0060): el marco del dueño. Sin menú lateral: la barra de pestañas abajo
 * (texto visible y `aria-current` en la activa) y, en las sub-pantallas, el regreso (M6
 * `‹ Mi plata`). Las páginas de siempre se ven adentro, sin cambios.
 */
export function CasitaShell({ children }: { children: ReactNode }) {
  const path = usePathname();
  const active = tabFor(path);
  const back = backFor(path);
  return (
    <div className="casita-shell">
      <main className="content casita-content">
        {back ? (
          <Link className="casita-back" href={back.href}>
            <span aria-hidden="true">‹ </span>
            {back.label}
          </Link>
        ) : null}
        {children}
      </main>
      <nav className="casita-tabs" aria-label="Pestañas">
        {TABS.map((t) => (
          <Link
            key={t.tab}
            href={t.href}
            className="casita-tab"
            aria-current={active === t.tab ? "page" : undefined}
          >
            <Image
              src={`/casita/piezas/${t.icon}.webp`}
              alt=""
              width={28}
              height={28}
              unoptimized
              aria-hidden="true"
            />
            <span>{t.label}</span>
          </Link>
        ))}
      </nav>
    </div>
  );
}
