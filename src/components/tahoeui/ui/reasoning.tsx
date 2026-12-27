"use client";
/* Sonnet 改动（tahoeui update 会覆盖）：中文标签；seconds 由调用方传入（Sonnet 有提供方给的真实推理时长）。 */
import { useId, useState } from "react";
import { cn } from "../lib/utils";
import { Response } from "./response";
import { RowButton, StepGlyph, Unfold, useElapsedSeconds } from "./step";

interface ReasoningProps {
  text: string;
  /** The model is thinking right now. */
  streaming?: boolean;
  /** Sonnet：推理实际持续的秒数；不传时用在屏幕上看到的时长。 */
  seconds?: number;
}

/** While the model thinks, its last three lines run past under a fade. When it stops, they fold into
 *  one line; a click opens the whole text. */
export function Reasoning({ text, streaming = false, seconds: given }: ReasoningProps) {
  const [choice, setChoice] = useState<boolean>();
  const watched = useElapsedSeconds(streaming);
  const seconds = Math.round(given ?? watched);
  const panel = useId();
  const open = choice ?? streaming;
  const peek = streaming && choice === undefined;
  // Some providers send a reasoning part with its text withheld.
  if (!text.trim() && !streaming) return null;
  return (
    <div data-slot="reasoning">
      <RowButton
        // The three lines are a glimpse. A press opens the rest, so the row still reads as closed.
        open={open && !peek}
        controls={panel}
        onClick={() => setChoice(!(choice ?? false))}
        icon={<StepGlyph state={streaming ? "running" : "done"} />}
        label={streaming ? "思考中" : seconds >= 1 ? `思考了 ${seconds} 秒` : "已思考"}
        strong={streaming}
      />
      <Unfold id={panel} open={open && !!text.trim()}>
        <div
          className={cn(
            "ml-6 flex flex-col justify-end",
            // Three 20px lines. The mask hangs from the bottom, so only a full third line fades.
            peek && "max-h-15 overflow-hidden [mask-image:linear-gradient(color-mix(in_srgb,black_20%,transparent),black_20px)] [mask-position:bottom] [mask-repeat:no-repeat] [mask-size:100%_60px]",
            !peek && "pb-3 pt-1",
          )}
        >
          <Response text={text} streaming={streaming} className="text-body text-muted-foreground" />
        </div>
      </Unfold>
    </div>
  );
}
