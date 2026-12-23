import { Check } from "lucide-react";

type Props = {
  label: string;
  checked: boolean;
  disabled: boolean;
  visible: boolean;
  inherited?: boolean;
  toggle: () => void;
};

export function TargetCheck({
  label,
  checked,
  disabled,
  visible,
  inherited = false,
  toggle,
}: Props) {
  return (
    <label
      className="target-check"
      title={inherited ? "上位の選択に含まれています" : label}
      inert={!visible}
      aria-hidden={!visible}
    >
      <input
        type="checkbox"
        aria-label={label}
        checked={checked}
        disabled={disabled}
        onChange={toggle}
      />
      <Check size={12} strokeWidth={3} />
    </label>
  );
}
