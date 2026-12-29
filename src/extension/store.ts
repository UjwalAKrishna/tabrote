import type { LocalData, SessionData } from "../core/messages.ts";
import type { Workflow } from "../core/model.ts";
import type { Run } from "../core/run.ts";

const KEPT_RUNS = 30;

const local = async (): Promise<LocalData> => chrome.storage.local.get();

export const getWorkflows = async (): Promise<Record<string, Workflow>> =>
  (await local()).workflows ?? {};

export async function getWorkflow(id: string): Promise<Workflow> {
  const workflow = (await getWorkflows())[id];
  if (!workflow) throw new Error("This workflow no longer exists.");
  return workflow;
}

/** Changes go one after the other, so that two of them cannot overwrite each other. */
let queue: Promise<unknown> = Promise.resolve();
function inOrder<T>(change: () => Promise<T>): Promise<T> {
  const result = queue.then(change);
  queue = result.catch(() => {});
  return result;
}

export const updateWorkflows = (
  change: (all: Record<string, Workflow>) => void,
): Promise<void> =>
  inOrder(async () => {
    const workflows = await getWorkflows();
    change(workflows);
    await chrome.storage.local.set({ workflows } satisfies LocalData);
  });

export const updateRuns = (change: (runs: Run[]) => Run[]): Promise<void> =>
  inOrder(async () => {
    const runs = change((await local()).runs ?? []);
    await chrome.storage.local.set({ runs } satisfies LocalData);
  });

export const getDue = async (id: string): Promise<number | undefined> =>
  (await local()).due?.[id];

export const setDue = (id: string, at: number | undefined): Promise<void> =>
  inOrder(async () => {
    const { [id]: _, ...due } = (await local()).due ?? {};
    if (at !== undefined) due[id] = at;
    await chrome.storage.local.set({ due } satisfies LocalData);
  });

/** Adds or replaces a run. The newest come first and old ones are dropped. */
export const saveRun = (run: Run): Promise<void> =>
  updateRuns((runs) =>
    [run, ...runs.filter((other) => other.id !== run.id)]
      .sort((a, b) => b.startedAt - a.startedAt)
      .slice(0, KEPT_RUNS),
  );

export async function setSession(data: SessionData): Promise<void> {
  const gone = Object.entries(data).flatMap(([key, value]) =>
    value === undefined ? [key] : [],
  );
  if (gone.length > 0) await chrome.storage.session.remove(gone);
  await chrome.storage.session.set(data);
}
