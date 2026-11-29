import { useEffect, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';

export function ProjectDialog({ title, onClose, children, fallbackFocusId }: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  fallbackFocusId?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    const opener = document.activeElement;
    const overflow = document.body.style.overflow;
    dialog?.showModal();
    document.body.style.overflow = 'hidden';
    return () => {
      dialog?.close();
      document.body.style.overflow = overflow;
      if (opener instanceof HTMLElement && opener.isConnected && opener !== document.body) opener.focus();
      else if (fallbackFocusId) document.getElementById(fallbackFocusId)?.focus();
    };
  }, [fallbackFocusId]);
  return <dialog ref={ref} className="property-dialog" aria-label={title}
    onCancel={event => { event.preventDefault(); onClose(); }}
    onClick={event => {
      if (event.target !== event.currentTarget) return;
      const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect();
      if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) onClose();
    }}>
    <header><h2>{title}</h2><button aria-label="Close" onClick={onClose}><X aria-hidden="true"/></button></header>
    {children}
  </dialog>;
}
