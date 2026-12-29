import { startMotion } from "./motion.js?v=1";
import { startProbe } from "./probe.js?v=1";
import { startTabs } from "./tabs.js?v=1";

const status = document.querySelector("#status");

for (const button of document.querySelectorAll("button[data-copy]")) {
  const source = document.getElementById(button.dataset.copy);
  let reset = 0;
  button.addEventListener("click", async () => {
    let done = true;
    try {
      await navigator.clipboard.writeText(source.textContent);
    } catch {
      getSelection().selectAllChildren(source);
      done = false;
    }
    button.textContent = done ? "Copied" : "Selected";
    status.textContent = done
      ? "Copied to the clipboard"
      : "The text is selected. Copy it with your keyboard.";
    clearTimeout(reset);
    reset = setTimeout(() => {
      button.textContent = "Copy";
      status.textContent = "";
    }, 2000);
  });
}

startTabs();
startProbe();
startMotion();
