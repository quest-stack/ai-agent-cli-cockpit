import { collectPanes } from "./layout";

import type { SessionState, TabState } from "./types";

function isRunningSession(session: SessionState): boolean {
  return session.status !== "exited" && session.status !== "error";
}

export function getSessionIdsInTab(tab: TabState): string[] {
  return [...new Set(
    collectPanes(tab.root)
      .map((pane) => pane.sessionId)
      .filter((sessionId): sessionId is string => sessionId !== null),
  )];
}

export function getRunningSessionIdsInTab(
  tab: TabState,
  sessions: readonly SessionState[],
): string[] {
  const sessionsById = new Map(
    sessions.map((session) => [session.id, session]),
  );
  return getSessionIdsInTab(tab).filter((sessionId) => {
    const session = sessionsById.get(sessionId);
    return session !== undefined && isRunningSession(session);
  });
}

interface CloseTabAfterTerminatingSessionsOptions {
  killSession: (sessionId: string) => Promise<void>;
  onClose: (terminatedSessionIds: string[]) => void;
  tab: TabState;
}

export async function closeTabAfterTerminatingSessions({
  killSession,
  onClose,
  tab,
}: CloseTabAfterTerminatingSessionsOptions): Promise<void> {
  const sessionIds = getSessionIdsInTab(tab);
  await Promise.all(sessionIds.map((sessionId) => killSession(sessionId)));
  onClose(sessionIds);
}
