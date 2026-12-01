import { clamp } from '../../shared/units';

/** Run a visibility-aware requestAnimationFrame loop (pauses when tab is hidden, or runs static fallback under reduced motion). */
export function startCanvasLoop(
  onFrame: (now: number, dt: number) => void,
  onCleanup: () => void,
  onReducedMotion?: () => void,
): () => void {
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    onReducedMotion?.();
    return onCleanup;
  }

  let rafId = 0;
  let lastTime = performance.now();

  const tick = (now: number) => {
    rafId = 0;
    if (document.hidden) return;
    const dt = clamp((now - lastTime) / 1000, 0.001, 0.05);
    lastTime = now;
    onFrame(now, dt);
    if (!document.hidden) {
      rafId = requestAnimationFrame(tick);
    }
  };

  const schedule = () => {
    if (!rafId && !document.hidden) {
      lastTime = performance.now();
      rafId = requestAnimationFrame(tick);
    }
  };

  const handleVisibility = () => {
    if (document.hidden) {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
    } else {
      schedule();
    }
  };

  document.addEventListener('visibilitychange', handleVisibility);
  schedule();

  return () => {
    if (rafId) cancelAnimationFrame(rafId);
    document.removeEventListener('visibilitychange', handleVisibility);
    onCleanup();
  };
}
