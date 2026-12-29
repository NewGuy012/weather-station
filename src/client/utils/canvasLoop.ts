import { clamp } from '../../shared/units';

/** Run a visibility- and reduced-motion-aware requestAnimationFrame loop. */
export function startCanvasLoop(
  onFrame: (now: number, dt: number) => void,
  onCleanup: () => void,
  onReducedMotion?: () => void,
): () => void {
  const mql = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  let rafId = 0;
  let lastTime = performance.now();

  const stopRaf = () => {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  };

  const tick = (now: number) => {
    rafId = 0;
    if (document.hidden || mql?.matches) return;
    const dt = clamp((now - lastTime) / 1000, 0.001, 0.05);
    lastTime = now;
    onFrame(now, dt);
    if (!document.hidden && !mql?.matches) {
      rafId = requestAnimationFrame(tick);
    }
  };

  const schedule = () => {
    if (!rafId && !document.hidden && !mql?.matches) {
      lastTime = performance.now();
      rafId = requestAnimationFrame(tick);
    }
  };

  const syncMode = () => {
    if (mql?.matches) {
      stopRaf();
      onReducedMotion?.();
    } else {
      schedule();
    }
  };

  const handleVisibility = () => {
    if (document.hidden) stopRaf();
    else schedule();
  };

  document.addEventListener('visibilitychange', handleVisibility);
  mql?.addEventListener?.('change', syncMode);
  syncMode();

  return () => {
    stopRaf();
    document.removeEventListener('visibilitychange', handleVisibility);
    mql?.removeEventListener?.('change', syncMode);
    onCleanup();
  };
}
