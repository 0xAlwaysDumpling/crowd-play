import { EmojiPicker } from "frimousse";
import { Smile } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { roomBase } from "../room/api";
import { cn } from "../lib/utils";

/** Focus search only with a mouse: on a phone it would open the keyboard over the picker. */
const FINE_POINTER = typeof matchMedia === "function" && matchMedia("(pointer: fine)").matches;
/**
 * Emoji data comes from the Room server (the page's CSP allows no other origin).
 * The Vite dev server has no room, so dev uses the public copy.
 */
const EMOJI_URL = import.meta.env.DEV ? undefined : `${roomBase()}/emoji`;

/** A smiley button that opens a searchable emoji picker above the message box. */
export function EmojiButton({ disabled, onPick }: { disabled?: boolean; onPick: (emoji: string) => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  return (
    <div ref={box} className="relative">
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        aria-label="Emoji"
        aria-expanded={open}
        title="Emoji"
        className={cn(
          "grid size-11 shrink-0 place-items-center rounded-xl text-muted-foreground transition-colors hover:bg-sunken hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40",
          open && "bg-sunken text-foreground",
        )}
      >
        <Smile className="size-5" aria-hidden="true" />
      </button>
      {open && (
        <div className="absolute right-0 bottom-full z-30 mb-2 w-[min(306px,calc(100vw-24px))] overflow-hidden rounded-2xl border border-border bg-surface shadow-lg">
          <EmojiPicker.Root
            className="isolate flex h-[340px] w-full flex-col"
            columns={8}
            {...(EMOJI_URL ? { emojibaseUrl: EMOJI_URL } : {})}
            onEmojiSelect={({ emoji }) => onPick(emoji)}
          >
            <EmojiPicker.Search
              autoFocus={FINE_POINTER}
              placeholder="Search emoji"
              className="z-10 mx-2 mt-2 h-9 appearance-none rounded-lg border border-border bg-background px-2.5 text-[15px] outline-none focus:border-ring"
            />
            <EmojiPicker.Viewport className="relative flex-1 outline-hidden">
              <EmojiPicker.Loading className="absolute inset-0 flex items-center justify-center text-sm text-muted-foreground">Loading…</EmojiPicker.Loading>
              <EmojiPicker.Empty className="absolute inset-0 flex items-center justify-center text-sm text-muted-foreground">No emoji found.</EmojiPicker.Empty>
              <EmojiPicker.List
                className="select-none pb-1.5"
                components={{
                  CategoryHeader: ({ category, ...props }) => (
                    <div className="bg-surface px-3 pt-3 pb-1.5 text-xs font-medium text-muted-foreground" {...props}>
                      {category.label}
                    </div>
                  ),
                  Row: ({ children, ...props }) => (
                    <div className="scroll-my-1.5 px-1.5" {...props}>
                      {children}
                    </div>
                  ),
                  Emoji: ({ emoji, ...props }) => (
                    <button className="flex size-9 items-center justify-center rounded-lg text-2xl data-[active]:bg-sunken" {...props}>
                      {emoji.emoji}
                    </button>
                  ),
                }}
              />
            </EmojiPicker.Viewport>
          </EmojiPicker.Root>
        </div>
      )}
    </div>
  );
}
