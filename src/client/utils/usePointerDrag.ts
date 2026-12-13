import { useCallback, useEffect, useRef, useState } from 'react';

const DRAG_THRESHOLD_PX = 4;

interface DragSession<T> {
  pointerId: number;
  startX: number;
  startY: number;
  moved: boolean;
  meta: T;
}

/** Track window-level pointer drag sessions with deadzone threshold and blur/cancel handling. */
export function usePointerDrag<T>(
  onMove: (dx: number, dy: number, session: DragSession<T>) => void,
  onEnd?: (session: DragSession<T> | null, canceled: boolean) => void,
): {
  active: boolean;
  start: (pointerId: number, startX: number, startY: number, meta: T, moved?: boolean) => void;
} {
  const [active, setActive] = useState(false);
  const sessionRef = useRef<DragSession<T> | null>(null);
  const moveRef = useRef(onMove);
  const endRef = useRef(onEnd);
  moveRef.current = onMove;
  endRef.current = onEnd;

  const start = useCallback(
    (pointerId: number, startX: number, startY: number, meta: T, moved = false) => {
      sessionRef.current = { pointerId, startX, startY, moved, meta };
      setActive(true);
    },
    [],
  );

  useEffect(() => {
    if (!active) return;
    const handleMove = (e: PointerEvent) => {
      const s = sessionRef.current;
      if (!s || e.pointerId !== s.pointerId) return;
      const dx = e.clientX - s.startX;
      const dy = e.clientY - s.startY;
      if (!s.moved && Math.hypot(dx, dy) > DRAG_THRESHOLD_PX) {
        s.moved = true;
      }
      moveRef.current(dx, dy, s);
    };
    const finish = (e: PointerEvent | null) => {
      const s = sessionRef.current;
      if (e && (!s || e.pointerId !== s.pointerId)) return;
      sessionRef.current = null;
      setActive(false);
      endRef.current?.(s, !e || e.type === 'pointercancel');
    };
    const handleCancel = () => finish(null);

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
    window.addEventListener('blur', handleCancel);
    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      window.removeEventListener('blur', handleCancel);
    };
  }, [active]);

  return { active, start };
}
