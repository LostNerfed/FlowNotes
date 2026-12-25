import type { CSSProperties, InputHTMLAttributes } from "react";

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "color"> & {
  color?: string;
};

export function CustomCheckbox({ color, style, ...props }: Props) {
  return (
    <input
      {...props}
      type="checkbox"
      style={{ ...style, "--checkbox-color": color } as CSSProperties}
    />
  );
}
