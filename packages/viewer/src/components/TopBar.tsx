import { Heart, Smartphone } from "lucide-react";
import { Badge } from "@phone-harness/ui/components/ui/badge";
import { avatarClass } from "@phone-harness/ui/components/ui/chat-stream";
import { cn } from "@phone-harness/ui/lib/utils";
import { PHONE_NAME, avatarStack } from "../room/layout";
import type { RoomTheme } from "../room/types";

interface Props {
  readonly viewers: readonly { readonly id: string; readonly name: string }[];
  readonly live: boolean;
  readonly wide: boolean;
  /** Swipe night gives the room title a coral accent (Requirement 8.2); default uses no coral (8.4). */
  readonly theme?: RoomTheme;
}

const AVATAR = "grid size-6 place-items-center rounded-full border-2 border-ground text-[11px] font-semibold text-white not-first:-ml-1.5";

/** Phone name, Live pill and the avatars of the Viewers present (Requirement 17.3). */
export function TopBar({ viewers, live, wide, theme = "default" }: Props) {
  const coral = theme === "swipe-night";
  const { shown, extra } = avatarStack(viewers);
  const names = viewers.map((v) => v.name).join(", ");
  return (
    <header className={cn("flex items-center gap-2.5", wide ? "col-span-2 border-b border-border px-5 py-3" : "px-4 py-2.5")}>
      <span
        className={cn(
          "grid size-[22px] shrink-0 place-items-center rounded-[7px] [&_svg]:size-3.5",
          coral ? "bg-coral text-white [&_svg]:fill-current" : "brand-mark",
        )}
        aria-hidden="true"
      >
        {coral ? <Heart /> : <Smartphone />}
      </span>
      <h1 className={cn("m-0 truncate text-[15px] font-medium", coral && "text-coral")}>{PHONE_NAME}</h1>
      {live ? (
        <Badge variant="live" className="h-[26px] px-2.5 text-[13px] font-normal">
          Live
        </Badge>
      ) : (
        <Badge variant="secondary" className="h-[26px] px-2.5 text-[13px] font-normal">
          Offline
        </Badge>
      )}
      <span className="flex-1" />
      {viewers.length > 0 && (
        <div className="flex" role="img" aria-label={`${viewers.length} here: ${names}`} title={names}>
          {shown.map((v) => (
            <span key={v.id} aria-hidden="true" className={cn(AVATAR, avatarClass(v.name))}>
              {initial(v.name)}
            </span>
          ))}
          {extra > 0 && (
            <span aria-hidden="true" className={cn(AVATAR, "bg-slate-600")}>
              +{extra}
            </span>
          )}
        </div>
      )}
    </header>
  );
}

function initial(name: string): string {
  return ([...name.trim()][0] ?? "?").toUpperCase();
}
