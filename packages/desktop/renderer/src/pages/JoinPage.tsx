// Placeholder for Join a room (app.js's header Join room button and its dialog). A later
// task builds the room-link form that calls joinRoom here.
import { PageContent } from "@/shell/AppShell";
import { PAGE_TITLES } from "@/shell/routes";
import { Toolbar } from "@/shell/Toolbar";

export function JoinPage() {
  return (
    <>
      <Toolbar title={PAGE_TITLES.join} />
      <PageContent>
        <p className="text-sm text-muted-foreground">Paste a room link from a friend to open their room.</p>
      </PageContent>
    </>
  );
}
