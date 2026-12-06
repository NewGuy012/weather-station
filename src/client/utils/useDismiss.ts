import { type RefObject, useEffect, useRef } from 'react';

type DismissRefs = RefObject<HTMLElement | null> | ReadonlyArray<RefObject<HTMLElement | null>>;

/** Close an open popover/modal on Escape and optionally on pointerdown outside `ref`. */
export function useDismiss(
  open: boolean,
  onClose: () => void,
  ref?: DismissRefs,
  ignoreSelector?: string,
): void {
  const onCloseRef = useRef(onClose);
  const refTarget = useRef(ref);
  onCloseRef.current = onClose;
  refTarget.current = ref;

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseRef.current();
    };
    const onPointerDown = (e: PointerEvent) => {
      const current = refTarget.current;
      if (!current) return;
      const refs = Array.isArray(current) ? current : [current];
      const target = e.target as Element | null;
      if (ignoreSelector && target?.closest?.(ignoreSelector)) return;
      if (refs.every((r) => !r.current?.contains(target))) onCloseRef.current();
    };
    window.addEventListener('keydown', onKey);
    if (refTarget.current) window.addEventListener('pointerdown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onPointerDown);
    };
  }, [open, ignoreSelector]);
}
