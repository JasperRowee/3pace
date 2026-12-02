import type { AppBootstrapSnapshot, ThreadSummary } from "@3pace/shared";
import { BotAvatar, GroupAvatar, PersonAvatar } from "@3pace/ui";

/** The face a chat shows everywhere: a group's stacked bots, a bot's mascot, or a person's photo or initials. */
export function ThreadFace({
  thread,
  snapshot,
  size,
  showOnline = false,
}: {
  thread: ThreadSummary;
  snapshot: AppBootstrapSnapshot;
  size: number;
  showOnline?: boolean;
}) {
  if (thread.kind === "group") {
    const group = snapshot.groups.find((g) => g.id === thread.targetId);
    const members = (group?.memberBotIds ?? [])
      .map((id) => snapshot.bots.find((b) => b.id === id))
      .filter((b): b is NonNullable<typeof b> => Boolean(b));
    return <GroupAvatar members={members} size={size} label={thread.title} />;
  }
  if (thread.kind === "bot_dm") {
    const bot = snapshot.bots.find((b) => b.id === thread.targetId);
    return <BotAvatar bot={bot ?? { id: thread.targetId, name: thread.title }} size={size} />;
  }
  const friend = snapshot.friends.find((f) => f.id === thread.targetId);
  return (
    <PersonAvatar
      name={friend?.name ?? thread.title}
      avatarUrl={friend?.avatarUrl}
      size={size}
      online={showOnline && friend?.status === "online"}
    />
  );
}
