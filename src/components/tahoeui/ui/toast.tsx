"use client";
import * as Primitive from "@ui-sdk/react/toast";
import { useShape } from "../lib/shape-context";
import { surfaceClasses } from "../lib/surface-classes";
import { useSurface } from "../lib/surface-context";
import { createToast, toastTiming, type ToastItem, type ToastOptions } from "../lib/toast";
import { cn } from "../lib/utils";
import { ToastCard } from "./toast-card";
import "./toast.css";

const queue = Primitive.createToaster();

/** Shows a toast from anywhere: toast("Link copied"). Place one Toaster in the app. */
export const toast = createToast(
  (item) =>
    queue({
      id: item.id,
      title: item.title,
      description: item.description,
      type: item.type ?? "default",
      duration: item.duration,
      priority: item.type === "error" ? "assertive" : "polite",
      data: item,
    }),
  (id) => void queue.dismiss(id),
);

interface ToasterProps {
  side?: "top" | "bottom";
  align?: "start" | "center" | "end";
}

/** Where toasts appear. Older ones wait behind the newest and fan out under the pointer. It opens in
 *  the browser's top layer, so toasts stay above dialogs. */
export function Toaster({ side = "bottom", align = "end" }: ToasterProps) {
  const shape = useShape();
  const level = Math.min(useSurface() + 2, 8);
  return (
    <Primitive.ToastRegion toaster={queue} side={side} align={align} maxVisible={3} style={toastTiming} className="tahoeui-toasts">
      {({ id, data }) => (
        <Primitive.Toast className={cn("tahoeui-toast text-foreground outline-none", surfaceClasses(level, 3), shape.container)}>
          <ToastCard item={data as ToastItem} onDismiss={() => queue.dismiss(id)}>
            <Primitive.ToastTitle className="font-medium" />
            <Primitive.ToastDescription className="text-muted-foreground" />
          </ToastCard>
        </Primitive.Toast>
      )}
    </Primitive.ToastRegion>
  );
}

export type { ToasterProps, ToastOptions };
