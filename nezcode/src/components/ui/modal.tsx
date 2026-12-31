import { useEffect, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';

interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
}

/** The browser's own dialog: it keeps the focus inside and closes with Escape. */
export const Modal = ({ open, onClose, title, children }: ModalProps) => {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (open) ref.current?.showModal();
    if (!open) ref.current?.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onClick={(e) => e.target === ref.current && ref.current?.close()}
      aria-label={title}
      className="w-[calc(100%-32px)] max-w-md p-0 rounded-xl bg-bg text-fg border border-line backdrop:bg-black/60"
    >
      <div className="p-6">
        <div className="flex items-start justify-between gap-4 mb-5">
          <h2 className="text-2xl">{title}</h2>
          <button type="button" onClick={() => ref.current?.close()} aria-label="Close" className="grid place-items-center size-9 -mr-2 rounded-lg text-fg-muted hover:text-fg hover:bg-soft">
            <X size={18} />
          </button>
        </div>
        {open && children}
      </div>
    </dialog>
  );
};
