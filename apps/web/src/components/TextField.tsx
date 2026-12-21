import type { ComponentProps } from "react";
import { useId } from "react";
import { CrossfadeText } from "./CrossfadeText";

type Props = ComponentProps<"input"> & {
  label: string;
  unit?: string;
  hint?: string;
  error?: string;
};

export function TextField({ label, unit, hint, error, id, ...props }: Props) {
  const fallback = useId();
  const field = id ?? fallback;
  const message = `${field}-info`;
  return (
    <div className="text-field" data-invalid={!!error}>
      <label htmlFor={field}>{label}</label>
      <div className="field-surface">
        <input
          {...props}
          id={field}
          aria-invalid={!!error}
          aria-describedby={hint || error ? message : undefined}
        />
        {unit && <span aria-hidden="true">{unit}</span>}
      </div>
      {(hint || error) && (
        <div className="field-hint" id={message} aria-live="polite" aria-atomic="true">
          <CrossfadeText>{error || hint || ""}</CrossfadeText>
        </div>
      )}
    </div>
  );
}
