"use client";
import { createContext, useContext, useRef, type ReactNode, type RefObject } from "react";

/* Popups open in the top layer, where they stand. The clear layer under an open one (PopupShield)
   needs a node of its own: TahoeProvider renders an empty one at the end of its region. */
export const PortalContext = createContext<RefObject<HTMLDivElement | null> | undefined>(undefined);

/** Where that layer mounts. Undefined outside a TahoeProvider: it then goes in <body>. */
export function usePortalContainer() {
  return useContext(PortalContext);
}

/* A region with its own theme (data-theme="dark" on a panel inside a light page) wraps its content
   in TahoeRegion. Size, shape and icons keep coming from the TahoeProvider above. */
export function TahoeRegion({ children }: { children: ReactNode }) {
  const portal = useRef<HTMLDivElement>(null);
  return (
    <PortalContext value={portal}>
      {children}
      <div ref={portal} data-slot="portal-root" />
    </PortalContext>
  );
}
