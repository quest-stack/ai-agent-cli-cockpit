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

/** A split belongs to one tab. Preserve pane order and keep unattached sessions reachable. */
export function sidebarOrder(tabs: readonly TabState[], sessions: readonly SessionState[]) {
  const remaining = new Map(sessions.map(session => [session.id, session]));
  const tabBySession = new Map<string, string>();
  const ordered: SessionState[] = [];
  for (const tab of tabs) {
    for (const id of getSessionIdsInTab(tab)) {
      const session = remaining.get(id);
      if (!session) continue;
      tabBySession.set(id, tab.id);
      ordered.push(session);
      remaining.delete(id);
    }
  }
  return { ordered: ordered.concat([...remaining.values()]), tabBySession };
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
