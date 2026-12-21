import { X } from "lucide-react";
import { type ReactNode, useId, useLayoutEffect, useRef, useState } from "react";

type Props = {
  title: string;
  children: ReactNode;
  busy?: boolean;
  done?: boolean;
  dismiss: () => void;
  cancel?: string;
  action?: ReactNode;
};

export function Dialog({
  title,
  children,
  busy = false,
  done = false,
  dismiss,
  cancel,
  action,
}: Props) {
  const id = useId();
  const ref = useRef<HTMLDialogElement>(null);
  const [leaving, setLeaving] = useState(false);
  const close = () => {
    if (!busy) setLeaving(true);
  };
  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog || !(leaving || done)) return;
    let active = true;
    void Promise.allSettled(dialog.getAnimations().map((animation) => animation.finished)).then(
      () => {
        if (active) {
          dialog.close();
          dismiss();
        }
      },
    );
    return () => {
      active = false;
    };
  }, [done, leaving, dismiss]);
  return (
    <dialog
      className="panel-dialog"
      ref={ref}
      aria-labelledby={id}
      aria-busy={busy}
      data-leaving={leaving || done}
      inert={leaving || done}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <header>
        <h2 id={id}>{title}</h2>
        <button type="button" onClick={close} disabled={busy} aria-label="閉じる">
          <X size={17} />
        </button>
      </header>
      <div className="dialog-body scroll">{children}</div>
      {cancel && (
        <footer>
          <button type="button" className="quiet" disabled={busy} onClick={close}>
            {cancel}
          </button>
          {action}
        </footer>
      )}
    </dialog>
  );
}
