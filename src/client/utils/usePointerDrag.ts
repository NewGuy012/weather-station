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
  start: (pointerId: number, startX: number, startY: number, meta: T) => void;
} {
  const [active, setActive] = useState(false);
  const sessionRef = useRef<DragSession<T> | null>(null);
  const moveRef = useRef(onMove);
  const endRef = useRef(onEnd);
  const detachRef = useRef<(() => void) | null>(null);
  moveRef.current = onMove;
  endRef.current = onEnd;

  const start = useCallback((pointerId: number, startX: number, startY: number, meta: T) => {
    detachRef.current?.();
    sessionRef.current = { pointerId, startX, startY, moved: false, meta };

    const handleMove = (e: PointerEvent) => {
      const s = sessionRef.current;
      if (!s || e.pointerId !== s.pointerId) return;
      const dx = e.clientX - s.startX;
      const dy = e.clientY - s.startY;
      // Only trigger React active state once drag threshold is crossed so plain clicks cause zero extra renders
      if (!s.moved && Math.hypot(dx, dy) > DRAG_THRESHOLD_PX) {
        s.moved = true;
        setActive(true);
      }
      moveRef.current(dx, dy, s);
    };
    const finish = (e: PointerEvent | null) => {
      const s = sessionRef.current;
      if (e && (!s || e.pointerId !== s.pointerId)) return;
      detach();
      sessionRef.current = null;
      if (s?.moved) setActive(false);
      endRef.current?.(s, !e || e.type === 'pointercancel');
    };
    const handleCancel = () => finish(null);
    const detach = () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      window.removeEventListener('blur', handleCancel);
      if (detachRef.current === detach) detachRef.current = null;
    };

    detachRef.current = detach;
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
    window.addEventListener('blur', handleCancel);
  }, []);

  useEffect(() => () => detachRef.current?.(), []);

  return { active, start };
}
