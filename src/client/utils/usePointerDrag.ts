import { useEffect, useRef } from 'react';

/** Attach window-level pointer drag listeners while `active` is true (`e` is null on window blur). */
export function usePointerDrag(
  active: boolean,
  onMove: (e: PointerEvent) => void,
  onEnd: (e: PointerEvent | null) => void,
): void {
  const moveRef = useRef(onMove);
  const endRef = useRef(onEnd);
  moveRef.current = onMove;
  endRef.current = onEnd;

  useEffect(() => {
    if (!active) return;
    const handleMove = (e: PointerEvent) => moveRef.current(e);
    const handleEnd = (e: PointerEvent) => endRef.current(e);
    const handleCancel = () => endRef.current(null);

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleEnd);
    window.addEventListener('pointercancel', handleEnd);
    window.addEventListener('blur', handleCancel);
    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleEnd);
      window.removeEventListener('pointercancel', handleEnd);
      window.removeEventListener('blur', handleCancel);
    };
  }, [active]);
}
