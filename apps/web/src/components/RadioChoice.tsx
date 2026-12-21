import { Check } from "lucide-react";
import type { ReactNode } from "react";

type Props = {
  group: string;
  value: string;
  name: string;
  checked: boolean;
  change: () => void;
  children: ReactNode;
};
export function RadioChoice({ group, value, name, checked, change, children }: Props) {
  return (
    <label className="choice">
      <input
        className="sr-only"
        type="radio"
        name={group}
        value={value}
        checked={checked}
        onChange={change}
      />
      <span>
        <b>{name}</b>
        <small>{children}</small>
      </span>
      <span className="radio">
        <Check size={11} strokeWidth={3} />
      </span>
    </label>
  );
}
