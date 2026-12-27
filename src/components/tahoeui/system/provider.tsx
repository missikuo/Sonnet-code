"use client";
import { useRef, type ComponentProps } from "react";
import { FluidProvider } from "../lib/fluid-provider";
import { TooltipProvider } from "../ui/tooltip";
import { PortalContext, TahoeRegion } from "./portal";

/* One wrapper for the whole system. FluidProvider sets motion (reduced motion respected), shape,
   size and the icon set; TooltipProvider runs one clock for every tooltip, so neighbours along a
   toolbar open at once; the empty node at the end holds the layer under an open popup. */
export function TahoeProvider({ children, ...fluid }: ComponentProps<typeof FluidProvider>) {
  const portal = useRef<HTMLDivElement>(null);
  return (
    <FluidProvider {...fluid}>
      <TooltipProvider>
        <PortalContext value={portal}>
          {children}
          <div ref={portal} data-slot="portal-root" />
        </PortalContext>
      </TooltipProvider>
    </FluidProvider>
  );
}

export { TahoeRegion };
