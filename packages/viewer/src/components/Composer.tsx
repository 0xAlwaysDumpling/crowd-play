import { Send, Sparkles } from "lucide-react";
import { type FormEvent, useState } from "react";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

interface Props {
  readonly placeholder: string;
  readonly label: string;
  readonly submitLabel: string;
  readonly icon: "send" | "ai";
  readonly maxLength: number;
  readonly disabled: boolean;
  readonly onSubmit: (value: string) => void;
}

/** One-line input with a submit button, used for typing text and for AI requests. */
export function Composer({ placeholder, label, submitLabel, icon, maxLength, disabled, onSubmit }: Props) {
  const [value, setValue] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const v = value.trim() ? value : "";
    if (!v || disabled) return;
    onSubmit(v);
    setValue("");
  };
  const Icon = icon === "ai" ? Sparkles : Send;
  return (
    <form className="flex gap-2" onSubmit={submit}>
      <Input value={value} onChange={(e) => setValue(e.target.value)} maxLength={maxLength} placeholder={placeholder} aria-label={label} />
      <Button type="submit" disabled={disabled || !value.trim()}>
        <Icon aria-hidden="true" />
        {submitLabel}
      </Button>
    </form>
  );
}
