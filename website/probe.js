/**
 * The animated example: one recorded click is looked for in a page that has changed. The
 * messages are the ones the extension shows.
 */
const CASES = {
  same: {
    results: ["1 match", "", ""],
    used: 0,
    title: "ok",
    text: "The first selector still leads to exactly one button.",
  },
  renamed: {
    results: ["no match", "1 match", ""],
    used: 1,
    title: "ok",
    text: "Needed a fallback: text button \u201cSend order\u201d. One press puts it first.",
  },
  covered: {
    results: ["1 match, chosen", "1 match", "1 match"],
    title: "failed",
    text: "Another element covers it: div#cookies.",
  },
  twins: {
    results: ["no match", "2 matches", "no match"],
    title: "failed",
    text: "No selector matches exactly one element, so it is not clear which one is meant.",
  },
};

export function startProbe() {
  const probe = document.querySelector("#probe");
  const buttons = [...probe.querySelectorAll("[data-case]")];
  const rows = [...probe.querySelectorAll(".try")];
  const title = probe.querySelector("#verdict-title");
  const text = probe.querySelector("#verdict-text");
  const calm = matchMedia("(prefers-reduced-motion: reduce)");
  let turn = 0;

  const show = (name) => {
    const { results, used, title: verdict, text: reason } = CASES[name];
    probe.dataset.state = name;
    probe.classList.toggle("bad", verdict === "failed");
    rows.forEach((row, i) => {
      row.classList.toggle("hit", i === used);
      row.classList.toggle("idle", results[i] === "");
      row.querySelector(".result").textContent = results[i] || "not needed";
    });
    title.textContent = verdict;
    text.textContent = reason;
    for (const button of buttons)
      button.setAttribute("aria-pressed", String(button.dataset.case === name));
    // Starts the animation again.
    probe.classList.remove("play");
    void probe.offsetWidth;
    probe.classList.add("play");
  };

  let timer = 0;
  const advance = () => {
    if (document.hidden || probe.classList.contains("paused")) return;
    turn = (turn + 1) % buttons.length;
    show(buttons[turn].dataset.case);
  };
  buttons.forEach((button, i) => {
    button.addEventListener("click", () => {
      clearInterval(timer);
      turn = i;
      show(button.dataset.case);
    });
  });
  probe.querySelector(".cases").hidden = false;
  if (!calm.matches) timer = setInterval(advance, 5200);
}
