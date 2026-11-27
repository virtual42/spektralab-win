import { useEffect, useRef } from 'react';
import { Eye } from '../controls/icons';
import { tz } from '../i18n';
import { setOriginalPeek, useSession } from '../state/session';

export function OriginalPeekButton({ disabled }: { disabled: boolean }) {
  const held = useSession(s => s.peekingOriginal);
  const selection = useSession(s => s.selection);
  const owner = useRef<number | 'keyboard' | null>(null);
  useEffect(() => { if (!held) owner.current = null; }, [held]);
  const release = () => { owner.current = null; setOriginalPeek(false); };
  useEffect(() => {
    const endPointer = (event: PointerEvent) => { if (owner.current === event.pointerId) release(); };
    const visibility = () => { if (document.hidden) release(); };
    window.addEventListener('pointerup', endPointer);
    window.addEventListener('pointercancel', endPointer);
    window.addEventListener('blur', release);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      release();
      window.removeEventListener('pointerup', endPointer);
      window.removeEventListener('pointercancel', endPointer);
      window.removeEventListener('blur', release);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [selection, disabled]);
  const label = tz('Hold to view original', '按住看原图');
  return <button type="button" className="icon-btn peek-original" data-testid="peek-original"
    title={label} aria-label={label} aria-pressed={held} disabled={disabled}
    onPointerDown={e => {
      if (!e.isPrimary || e.button !== 0 || owner.current !== null) return;
      owner.current = e.pointerId;
      e.currentTarget.setPointerCapture(e.pointerId);
      setOriginalPeek(true);
    }}
    onLostPointerCapture={e => { if (owner.current === e.pointerId) release(); }}
    onBlur={release}
    onKeyDown={e => {
      if (e.key !== ' ' && e.key !== 'Enter') return;
      e.preventDefault(); e.stopPropagation();
      if (!e.repeat && owner.current === null) { owner.current = 'keyboard'; setOriginalPeek(true); }
    }}
    onKeyUp={e => {
      if (e.key !== ' ' && e.key !== 'Enter') return;
      e.preventDefault(); e.stopPropagation();
      if (owner.current === 'keyboard') release();
    }}><Eye/></button>;
}
