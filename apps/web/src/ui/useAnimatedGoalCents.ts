import { useLayoutEffect, useRef, useState } from "react";

/** Keep one visual amount for the arc, the amount label and the percentage.
 *  A scope change snaps during render, before an old value could be painted.
 */
export function useAnimatedGoalCents(amount: number, scope: object, evaluatedOn: string, enabled = true, initial = 0) {
  const [display, setDisplay] = useState(() => ({ scope, cents: enabled ? initial : amount }));
  const previous = useRef({ scope, cents: display.cents, evaluatedOn, enabled });

  useLayoutEffect(() => {
    const prior = previous.current;
    const next = { scope, cents: amount, evaluatedOn, enabled };
    const prefersReduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    function finish() {
      cancelAnimationFrame(frame);
      previous.current = next;
      setDisplay(last => last.scope === scope && last.cents === amount ? last : { scope, cents: amount });
    }

    if (!enabled || !prior.enabled || prior.scope !== scope || prior.cents === amount || prefersReduced.matches ||
        evaluatedOn < prior.evaluatedOn) {
      finish();
      return;
    }

    const from = prior.cents;
    const start = performance.now();
    // Each new update starts from the actually drawn figure, even if the preceding one was interrupted.
    function paint(now: number) {
      const progress = Math.min(1, Math.max(0, (now - start) / 600));
      if (progress === 1) { finish(); return; }
      const eased = 1 - (1 - progress) ** 3;
      const cents = Math.round(from + (amount - from) * eased);
      previous.current = { ...next, cents };
      setDisplay({ scope, cents });
      frame = requestAnimationFrame(paint);
    }
    const preferenceChanged = () => { if (prefersReduced.matches) finish(); };
    prefersReduced.addEventListener("change", preferenceChanged);
    frame = requestAnimationFrame(paint);
    return () => {
      cancelAnimationFrame(frame);
      prefersReduced.removeEventListener("change", preferenceChanged);
    };
  }, [amount, scope, evaluatedOn, enabled]);

  return display.scope === scope ? display.cents : amount;
}
