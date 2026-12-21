import { X } from "lucide-react";
import {
  type MouseEvent,
  type ReactNode,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

// A new click replaces the closing instance, even if it targets the same dialog.
export function useDialog<T extends string>() {
  const [instance, setInstance] = useState<{ key: number; value: T }>();
  const open = (value: T) => setInstance((last) => ({ key: (last?.key ?? 0) + 1, value }));
  return {
    open,
    key: instance?.key,
    action: instance?.value,
    dismiss: () => setInstance(undefined),
  };
}

type Props = {
  title: string;
  children: ReactNode;
  busy?: boolean;
  done?: boolean;
  dismiss: () => void;
  cancel?: string;
  action?: ReactNode;
};

function backdrop(event: MouseEvent<HTMLDialogElement>) {
  if (event.target !== event.currentTarget) return false;
  const { left, top, right, bottom } = event.currentTarget.getBoundingClientRect();
  return (
    event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom
  );
}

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
  const startedOutside = useRef(false);
  const [leaving, setLeaving] = useState(false);
  const closing = leaving || done;
  const close = () => {
    if (!busy) setLeaving(true);
  };
  const finish = useEffectEvent(dismiss);

  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!closing || !dialog) return;
    // Release modal hit testing and restore focus before the visual exit.
    dialog.close();
    let active = true;
    const settle = () => {
      if (!active) return;
      active = false;
      finish();
    };
    const fallback = window.setTimeout(settle, 220);
    void Promise.allSettled(dialog.getAnimations().map((animation) => animation.finished)).then(
      settle,
    );
    return () => {
      active = false;
      window.clearTimeout(fallback);
    };
  }, [closing]);

  return createPortal(
    <dialog
      className="panel-dialog"
      ref={ref}
      aria-labelledby={id}
      aria-busy={busy}
      data-leaving={closing}
      inert={closing}
      onPointerDown={(event) => {
        startedOutside.current = !busy && event.isPrimary && event.button === 0 && backdrop(event);
      }}
      onPointerCancel={() => {
        startedOutside.current = false;
      }}
      onPointerUp={(event) => {
        if (startedOutside.current && event.isPrimary && event.button === 0 && backdrop(event))
          close();
        startedOutside.current = false;
      }}
      onCancel={(event) => {
        event.preventDefault();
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
    </dialog>,
    document.body,
  );
}
