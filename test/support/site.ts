import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export const PORT = Number(process.env.TEST_PORT ?? 18800);
export const SITE = `http://127.0.0.1:${PORT}`;
/** The same server under another origin. */
export const OTHER = `http://localhost:${PORT}`;

const page = (title: string, body: string) =>
  `<!doctype html><html lang="en"><meta charset="utf-8"><title>${title}</title><body>${body}</body></html>`;
const escapeHtml = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll('"', "&quot;");

const PRODUCTS = [
  ["Kettle", "24.00"],
  ["Lamp", "39.50"],
  ["Desk, oak", "180.00"],
  ["Chair", "75.00"],
  ["=1+1", "1.00"],
];

/** Pages by path. The query string is available to each. */
const pages: Record<string, (query: URLSearchParams) => string> = {
  "/form": () =>
    page(
      "Sign up",
      `<h1>Sign up</h1>
      <form action="/done">
        <label>Full name <input id="full-name" name="name"></label>
        <label for="mail">Email</label> <input id="mail" type="email" name="email" placeholder="you@example.com">
        <label>Password <input type="password" name="password"></label>
        <label>Plan <select name="plan"><option value="s">Small</option><option value="l">Large</option></select></label>
        <label><input type="checkbox" name="news" value="yes"> Newsletter</label>
        <label><input type="radio" name="pay" value="card"> Card</label>
        <label><input type="radio" name="pay" value="bill"> Invoice</label>
        <label>Note <textarea name="note"></textarea></label>
        <button>Create <b>account</b></button>
      </form>`,
    ),
  "/done": (q) =>
    page(
      "Done",
      `<h1 id="result">Welcome ${escapeHtml(q.get("name") ?? "")}</h1><dl>${[
        ...q,
      ]
        .map(
          ([k, v]) =>
            `<dt>${escapeHtml(k)}</dt><dd data-testid="got-${escapeHtml(k)}">${escapeHtml(k === "password" ? `${v.length} characters` : v)}</dd>`,
        )
        .join("")}</dl>`,
    ),
  "/search": (q) =>
    page(
      "Search",
      `<form action="/search"><input name="q" aria-label="Search"><button>Go</button></form>
       <p id="echo">${escapeHtml(q.get("q") ?? "")}</p>`,
    ),
  "/shop": (q) => {
    const at = Number(q.get("page") ?? 1);
    const shown = at === 1 ? PRODUCTS.slice(0, 3) : PRODUCTS.slice(3);
    return page(
      `Shop ${at}`,
      `<p>Page <span id="page">${at}</span></p>
      <table id="products"><tbody>${shown
        .map(
          ([n, p]) =>
            `<tr><td>${n}</td><td>${p}</td><td><a href="/done?name=${n}">View</a></td></tr>`,
        )
        .join("")}</tbody></table>
      ${at === 1 ? '<a class="next" href="/shop?page=2&slow=400">Next</a>' : '<a class="next" href="/done?name=end">Next</a>'}`,
    );
  },
  "/frames": () =>
    page(
      "Frames",
      `<h1>Frames</h1>
      <iframe title="Card" src="${OTHER}/card" width="500" height="120"></iframe>
      <iframe id="outer" src="/outer" width="500" height="200"></iframe>
      <iframe title="Inline" width="500" height="80" srcdoc="<button onclick=&quot;this.textContent='Inline pressed'&quot;>Inline</button>"></iframe>`,
    ),
  "/card": () =>
    page(
      "Card",
      `<input aria-label="Holder" oninput="document.getElementById('seen').textContent = this.value"><p id="seen"></p>`,
    ),
  "/outer": () =>
    page(
      "Outer",
      `<p>Outer</p><iframe name="inner" src="/inner" width="400" height="100"></iframe>`,
    ),
  "/inner": () =>
    page(
      "Inner",
      `<button onclick="this.nextElementSibling.textContent = 'deep'">Press</button><p id="out"></p>`,
    ),
  "/shadow": () =>
    page(
      "Shadow",
      `<my-panel></my-panel><my-panel></my-panel>
      <script>
        customElements.define("my-field", class extends HTMLElement {
          connectedCallback() {
            this.attachShadow({ mode: "open" }).innerHTML = '<input placeholder="Code"><button>Apply</button><output></output>';
            const root = this.shadowRoot;
            root.querySelector("button").onclick = () => {
              root.querySelector("output").textContent = "applied " + root.querySelector("input").value;
            };
          }
        });
        customElements.define("my-panel", class extends HTMLElement {
          connectedCallback() { this.attachShadow({ mode: "open" }).innerHTML = "<section><my-field></my-field></section>"; }
        });
      </script>`,
    ),
  "/todo": () =>
    page(
      "To do",
      `<ul id="tasks">${["wash", "iron", "fold", "store"]
        .map(
          (task) =>
            `<li class="open" onclick="this.className = 'closed'"><span>${task}</span> <button class="done">Done</button></li>`,
        )
        .join("")}</ul><p id="log"></p>
      <script>
        for (const button of document.querySelectorAll(".done")) button.onclick = () => {
          const item = button.parentElement;
          document.getElementById("log").textContent += " " + item.querySelector("span").textContent;
          item.remove();
        };
      </script>`,
    ),
  "/framed-table": () =>
    page(
      "Framed table",
      `<table><tr><td>outside</td></tr></table><iframe src="/table"></iframe>`,
    ),
  "/table": () =>
    page(
      "Table",
      "<table><tr><td>a1</td><td>a2</td></tr><tr><td>b1</td><td>b2</td></tr></table>",
    ),
  "/tabs": () =>
    page(
      "Tabs",
      `<a href="/done?name=second" target="_blank">Open details</a><p id="here">first</p>`,
    ),
  /** Opens a tab with its own title, which can close itself. */
  "/opener": () =>
    page(
      "Opener",
      `<a id="one" href="/child?n=1" target="_blank">One</a> <a id="two" href="/child?n=2" target="_blank">Two</a><p id="here">opener</p>`,
    ),
  "/child": (q) =>
    page(
      `Child ${escapeHtml(q.get("n") ?? "")}`,
      `<h1 id="child">child ${escapeHtml(q.get("n") ?? "")}</h1><button onclick="window.close()">Close me</button>`,
    ),
  "/tall": () =>
    page(
      "Tall",
      `<style>body { margin: 0; height: 5000px } #at { position: fixed; top: 0 } #box { height: 100px; width: 200px; margin-top: 60px; overflow: auto } #box div { height: 900px }</style>
      <p id="at">0</p><div id="box"><div>inside</div></div><p id="in">0</p>
      <button id="far" style="position: absolute; top: 4000px">Far</button>
      <script>
        addEventListener("scroll", () => { document.getElementById("at").textContent = Math.round(scrollY); });
        const box = document.getElementById("box");
        box.onscroll = () => { document.getElementById("in").textContent = Math.round(box.scrollTop); };
      </script>`,
    ),
  /** A list of fixed height that holds only the rows in view. */
  "/rows": () =>
    page(
      "Rows",
      `<div id="rows" style="height: 300px; width: 300px; overflow: auto"><div style="height: 6000px; position: relative"></div></div><p id="out">none</p>
      <script>
        const rows = document.getElementById("rows");
        const draw = () => {
          const first = Math.floor(rows.scrollTop / 60);
          rows.firstElementChild.replaceChildren(...Array.from({ length: 6 }, (_, i) => {
            const row = document.createElement("button");
            row.textContent = "Row " + (first + i);
            row.style = "position: absolute; height: 60px; top: " + (first + i) * 60 + "px";
            row.onclick = () => { document.getElementById("out").textContent = row.textContent; };
            return row;
          }));
        };
        rows.onscroll = draw;
        draw();
      </script>`,
    ),
  /** A list that gets longer, three times, when its end is reached. */
  "/feed": () =>
    page(
      "Feed",
      `<style>body { margin: 0 } li { height: 1500px }</style><ul id="feed"><li>1</li></ul>
      <script>
        let busy = false;
        addEventListener("scroll", () => {
          const list = document.getElementById("feed");
          const end = scrollY + innerHeight >= document.documentElement.scrollHeight - 5;
          if (!end || busy || list.children.length > 3) return;
          busy = true;
          setTimeout(() => {
            const item = document.createElement("li");
            item.innerHTML = "<button>" + (list.children.length + 1) + "</button>";
            list.append(item);
            busy = false;
          }, 300);
        });
      </script>`,
    ),
  "/clicks": () =>
    page(
      "Clicks",
      `<button id="double">Double</button><p id="count">0</p>
      <div contenteditable="true" id="editor" style="min-height:40px;border:1px solid"></div>
      <script>
        let n = 0;
        document.getElementById("double").ondblclick = () => { document.getElementById("count").textContent = ++n; };
      </script>`,
    ),
  "/trouble": () =>
    page(
      "Trouble",
      `<style>#cover { position: fixed; inset: 0; background: rgb(0 0 0 / .4) }</style>
      <button id="hidden" style="display:none">Hidden</button>
      <button id="off" disabled>Off</button>
      <input id="locked" readonly value="x">
      <button class="twin">Twin</button><button class="twin">Twin</button>
      <select id="size"><option value="1">One</option><option value="2">Two</option></select>
      <button id="late-button" hidden>Late</button><p id="late">waiting</p>
      <button id="alerting" onclick="alert('hello')">Alert</button>
      <button id="under" onclick="this.textContent = 'clicked'">Under</button>
      <script>
        setTimeout(() => { document.getElementById("late-button").hidden = false; }, 700);
        document.getElementById("late-button").onclick = () => { document.getElementById("late").textContent = "arrived"; };
        if (location.hash === "#covered") document.body.insertAdjacentHTML("beforeend", '<div id="cover" class="modal"></div>');
      </script>`,
    ),
  "/changed": () =>
    page(
      "Changed",
      `<button id="new-id" onclick="this.nextElementSibling.textContent='sent'">Send</button><p id="out"></p>`,
    ),
};

export interface Site {
  /** Paths with query strings, in the order they were asked for. */
  requests: string[];
  close: () => Promise<void>;
}

export async function startSite(port = PORT): Promise<Site> {
  const requests: string[] = [];
  const server: Server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", SITE);
    if (url.pathname !== "/favicon.ico") requests.push(request.url ?? "");
    const make = pages[url.pathname];
    setTimeout(
      () => {
        response.writeHead(make ? 200 : 404, {
          "content-type": "text/html; charset=utf-8",
        });
        response.end(make ? make(url.searchParams) : "Not found");
      },
      Number(url.searchParams.get("slow") ?? 0),
    );
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, resolve);
  });
  if ((server.address() as AddressInfo).port !== port)
    throw new Error("Wrong port");
  return {
    requests,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
