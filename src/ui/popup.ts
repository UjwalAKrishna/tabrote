import type { LocalData, SessionData } from "../core/messages.ts";
import { missingInputs } from "../core/template.ts";
import { ask, button, byId, h } from "./dom.ts";

const main = byId("main");

async function attempt(work: () => Promise<unknown>): Promise<void> {
  byId("error").textContent = "";
  try {
    await work();
    window.close();
  } catch (error) {
    byId("error").textContent =
      error instanceof Error ? error.message : String(error);
  }
}

const openEditor = (id = "") =>
  chrome.tabs.create({
    url: chrome.runtime.getURL("editor.html") + (id ? `#${id}` : ""),
  });

async function render(): Promise<void> {
  const local: LocalData = await chrome.storage.local.get();
  const session: SessionData = await chrome.storage.session.get();
  if (session.recording) {
    const count = session.recording.steps.length;
    main.replaceChildren(
      h("p", {
        text: `Recording, ${count} step${count === 1 ? "" : "s"} so far.`,
      }),
      button(
        "Stop and edit",
        () => attempt(() => ask({ from: "ui", type: "stop-recording" })),
        {
          class: "primary wide",
          id: "stop",
        },
      ),
    );
    return;
  }
  const workflows = Object.values(local.workflows ?? {}).sort(
    (a, b) => b.updatedAt - a.updatedAt,
  );
  main.replaceChildren(
    button(
      "Record this tab",
      () => attempt(() => ask({ from: "ui", type: "record" })),
      {
        class: "record wide",
        id: "record",
      },
    ),
    workflows.length > 0 && !session.live
      ? h(
          "ul",
          { class: "quick" },
          ...workflows.slice(0, 8).map((workflow) =>
            h(
              "li",
              {},
              h("span", { text: workflow.name, title: workflow.name }),
              button(
                "Run",
                () =>
                  attempt(() =>
                    // Missing values are asked for in the editor.
                    missingInputs(workflow).length > 0
                      ? openEditor(workflow.id)
                      : ask({
                          from: "ui",
                          type: "run",
                          options: { workflowId: workflow.id, inputs: {} },
                        }),
                  ),
                { "aria-label": `Run ${workflow.name}` },
              ),
            ),
          ),
        )
      : session.live
        ? h(
            "div",
            {},
            h("p", { text: "A run is in progress." }),
            button(
              "Stop the run",
              () =>
                attempt(() =>
                  ask({
                    from: "ui",
                    type: "command",
                    command: "stop",
                    breakpoints: [],
                  }),
                ),
              { class: "wide", id: "stop-run" },
            ),
          )
        : h("p", {
            class: "quiet",
            text: "Recorded workflows appear here.",
          }),
    button("Open editor", () => attempt(() => openEditor()), {
      class: "wide",
      id: "editor",
    }),
  );
}

chrome.storage.onChanged.addListener(() => void render());
void render();
