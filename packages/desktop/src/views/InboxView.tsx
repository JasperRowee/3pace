import { ChatMailShell } from "./inbox/ChatMailShell.tsx";

export function InboxView() {
  return (
    <div className="relative flex h-full w-full min-h-0 flex-1 overflow-hidden">
      <ChatMailShell />
    </div>
  );
}
