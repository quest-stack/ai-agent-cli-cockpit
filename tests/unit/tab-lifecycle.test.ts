import assert from "node:assert/strict";
import test from "node:test";

import {
  closeTabAfterTerminatingSessions,
  getRunningSessionIdsInTab,
  sidebarOrder,
} from "../../src/shared/tab-lifecycle";

import type {
  SessionState,
  TabState,
} from "../../src/shared/types";

function createSession(
  id: string,
  status: SessionState["status"],
): SessionState {
  return {
    command: "claude",
    cwd: "C:/work",
    id,
    projectName: "project",
    shouldRestore: status !== "exited" && status !== "error",
    startedAt: 1,
    status,
    title: id,
  };
}

const tab: TabState = {
  activePaneId: "pane-busy",
  id: "tab-work",
  root: {
    axis: "row",
    children: [
      {
        id: "pane-busy",
        sessionId: "session-busy",
        type: "pane",
      },
      {
        axis: "column",
        children: [
          {
            id: "pane-idle",
            sessionId: "session-idle",
            type: "pane",
          },
          {
            id: "pane-exited",
            sessionId: "session-exited",
            type: "pane",
          },
        ],
        id: "split-secondary",
        ratio: 0.5,
        type: "split",
      },
    ],
    id: "split-root",
    ratio: 0.5,
    type: "split",
  },
  title: "Work",
};

test("closing a tab cleans up its exited sessions before removing it", async () => {
  const sessions = [
    createSession("session-busy", "busy"),
    createSession("session-idle", "idle"),
    createSession("session-exited", "exited"),
  ];
  const started: string[] = [];
  const resolvers = new Map<string, () => void>();
  let closed = false;

  const closing = closeTabAfterTerminatingSessions({
    killSession: (sessionId) => {
      started.push(sessionId);
      return new Promise<void>((resolve) => {
        resolvers.set(sessionId, resolve);
      });
    },
    onClose: () => {
      closed = true;
    },
    tab,
  });

  assert.deepEqual(getRunningSessionIdsInTab(tab, sessions), ["session-busy", "session-idle"]);
  assert.deepEqual(started, ["session-busy", "session-idle", "session-exited"]);
  assert.equal(closed, false);

  resolvers.get("session-busy")?.();
  await Promise.resolve();
  assert.equal(closed, false);

  resolvers.get("session-idle")?.();
  await Promise.resolve();
  assert.equal(closed, false);

  resolvers.get("session-exited")?.();
  await closing;
  assert.equal(closed, true);
});

test("an empty tab closes without a kill", async () => {
  const emptyTab: TabState = {
    ...tab,
    root: { id: "pane-empty", sessionId: null, type: "pane" },
  };
  const killed: string[] = [];
  let closed = false;

  await closeTabAfterTerminatingSessions({
    killSession: async (sessionId) => {
      killed.push(sessionId);
    },
    onClose: () => {
      closed = true;
    },
    tab: emptyTab,
  });

  assert.deepEqual(killed, []);
  assert.equal(closed, true);
});

test("sidebar follows tab order, keeps split panes together and retains unattached sessions",()=>{
  const single:TabState={id:"other",title:"Other",activePaneId:"p",root:{type:"pane",id:"p",sessionId:"other-session"}};
  const sessions=["other-session","session-exited","session-idle","unattached","session-busy"].map(id=>createSession(id,"idle"));
  const first=sidebarOrder([tab,single],sessions);
  assert.deepEqual(first.ordered.map(s=>s.id),["session-busy","session-idle","session-exited","other-session","unattached"]);
  assert.equal(first.tabBySession.get("session-idle"),tab.id);
  assert.equal(first.tabBySession.has("unattached"),false);
  assert.equal(sidebarOrder([single,tab],sessions).ordered[0].id,"other-session");
});
