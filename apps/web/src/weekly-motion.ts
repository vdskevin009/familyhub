import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { WeeklySpendingModel } from "./finance-weekly-spending";

export type WeeklyMotionSession = {
  revealed: Set<"preview" | "detail">;
  seed: WeeklySpendingModel | null;
};
export const WeeklyMotionContext = createContext<WeeklyMotionSession | null>(null);
export const useWeeklyMotion = () => useContext(WeeklyMotionContext);

export function useWeeklyReveal(
  ref: RefObject<HTMLElement | null>,
  slot: "preview" | "detail",
  hasData: boolean,
  enabled: boolean,
) {
  const session = useWeeklyMotion();
  const [progress, setProgress] = useState(1);
  const [ready, setReady] = useState(false);
  const consumed = useRef(false);
  useLayoutEffect(() => {
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (!hasData || !enabled || consumed.current || session?.revealed.has(slot) ||
        (slot === "detail" && session?.seed) || motion.matches || typeof IntersectionObserver === "undefined") {
      if (hasData && (motion.matches || (slot === "detail" && session?.seed))) session?.revealed.add(slot);
      setProgress(1);
      setReady(false);
      return;
    }
    setProgress(0);
    setReady(true);
  }, [enabled, hasData, session, slot]);
  useEffect(() => {
    const card = ref.current;
    if (!ready || !card || !hasData || !enabled) return;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    let entered = false;
    const observer = new IntersectionObserver(([entry]) => {
      if (entered || !entry?.isIntersecting || entry.intersectionRatio < 0.16) return;
      entered = true;
      observer.disconnect();
      consumed.current = true;
      session?.revealed.add(slot);
      if (motion.matches) { finish(); return; }
      const start = performance.now();
      const tick = (now: number) => {
        const fraction = Math.min(1, Math.max(0, (now - start) / 930));
        if (fraction === 1) { finish(); return; }
        setProgress(1 - (1 - fraction) ** 3);
        frame = requestAnimationFrame(tick);
      };
      frame = requestAnimationFrame(tick);
    }, { threshold: 0.16 });
    const finish = () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      consumed.current = true;
      session?.revealed.add(slot);
      setProgress(1);
      setReady(false);
    };
    const changed = () => { if (motion.matches) finish(); };
    observer.observe(card);
    motion.addEventListener("change", changed);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      motion.removeEventListener("change", changed);
    };
  }, [enabled, hasData, ready, ref, session, slot]);
  return {progress, pending: ready && progress < 1};
}
