"use client";
import { useReducedMotion } from "motion/react";
import { createContext, useContext, useLayoutEffect, useEffect, useRef, useState, type ReactNode } from "react";

/* One light per conversation: a dot beside the step that runs. At rest it is drawn by CSS where it stands,
   so it scrolls and lines up with the text by itself. LightTrack draws only the way between two steps. */

type Place = { x: number; y: number };
type Hold = (seat: HTMLElement) => () => void;

const TrackContext = createContext<Hold | undefined>(undefined);
const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** The dot. */
export function Light() {
  const ref = useRef<HTMLSpanElement>(null);
  const hold = useContext(TrackContext);
  useIsoLayoutEffect(() => {
    if (ref.current) return hold?.(ref.current);
  }, [hold]);
  return <span ref={ref} data-slot="light" aria-hidden className="tahoeui-light" />;
}

/** Everything inside shares one light. Its parent has to be positioned. */
export function LightTrack({ children }: { children: ReactNode }) {
  const outer = useContext(TrackContext);
  return outer ? children : <Track>{children}</Track>;
}

function Track({ children }: { children: ReactNode }) {
  const traveller = useRef<HTMLSpanElement>(null);
  const still = useReducedMotion() ?? false;
  const [track] = useState(createTrack);
  useIsoLayoutEffect(() => track.start(traveller.current, still), [track, still]);
  return (
    <TrackContext value={track.hold}>
      {children}
      <span ref={traveller} aria-hidden className="tahoeui-light-travel" />
    </TrackContext>
  );
}

/** Radians per second of the spring that carries the light, and its damping: there in a fifth of a second. */
const PULL = 17;
const DAMPING = 0.82;

function createTrack() {
  let dot: HTMLElement | null = null;
  let still = false;
  const seats: HTMLElement[] = [];
  let loop = 0;
  let before = 0;
  let from: HTMLElement | undefined;
  /** Where the light was seen last, and where it stands in its own right. */
  let seen: Place | undefined;
  /** What is left of the way, and how fast it shrinks. */
  let way: { x: number; y: number; vx: number; vy: number } | undefined;

  function land() {
    way = undefined;
    dot?.parentElement?.removeAttribute("data-light-travels");
  }

  function tick(now: number) {
    const root = dot?.parentElement;
    const seat = seats.at(-1);
    if (!dot || !root || !seat) {
      // Nothing is running any more.
      loop = 0;
      from = seen = undefined;
      land();
      return;
    }
    loop = requestAnimationFrame(tick);
    const passed = Math.min(0.25, (now - before) / 1000);
    before = now;
    const place = placeOf(seat, root);
    if (from && seen && from !== seat && !still) {
      const left = { x: seen.x - place.x, y: seen.y - place.y };
      if (Math.hypot(left.x, left.y) > 1) {
        way = { ...left, vx: way?.vx ?? 0, vy: way?.vy ?? 0 };
        root.dataset.lightTravels = "";
      }
    }
    from = seat;
    if (!way) {
      seen = place;
      return;
    }
    // In small steps, so that few frames a second still make the same way in the same time.
    const steps = Math.ceil(passed / 0.01), step = passed / steps;
    for (let i = 0; i < steps; i++) {
      way.vx += (-PULL * PULL * way.x - 2 * DAMPING * PULL * way.vx) * step;
      way.vy += (-PULL * PULL * way.y - 2 * DAMPING * PULL * way.vy) * step;
      way.x += way.vx * step;
      way.y += way.vy * step;
    }
    seen = { x: place.x + way.x, y: place.y + way.y };
    if (Math.hypot(way.x, way.y) < 0.4 && Math.hypot(way.vx, way.vy) < 12) return land();
    // Drawn out along its way while it is fast.
    const speed = Math.min(1, Math.hypot(way.vx, way.vy) / 900);
    const heading = Math.atan2(way.vy, way.vx);
    dot.style.transform = `translate(${seen.x}px, ${seen.y}px) rotate(${heading}rad) scale(${1 + 0.8 * speed}, ${1 - 0.35 * speed}) rotate(${-heading}rad)`;
  }

  return {
    hold(seat: HTMLElement) {
      seats.push(seat);
      if (!loop) {
        before = performance.now();
        loop = requestAnimationFrame(tick);
      }
      return () => void seats.splice(seats.indexOf(seat), 1);
    },
    start(traveller: HTMLElement | null, reduced: boolean) {
      dot = traveller;
      still = reduced;
      return () => {
        land();
        dot = null;
      };
    },
  };
}

/** The middle of the light at a seat, measured from the root's corner. */
function placeOf(seat: HTMLElement, root: HTMLElement): Place {
  const origin = root.getBoundingClientRect();
  // Rectangles are measured on screen and the light is moved in the root's own pixels, which a zoom or scale around it sets apart.
  const scale = origin.width / root.offsetWidth || 1;
  const box = seat.getBoundingClientRect();
  return { x: (box.left + box.width / 2 - origin.left) / scale, y: (box.top + box.height / 2 - origin.top) / scale };
}
