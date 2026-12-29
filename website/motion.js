const calm = matchMedia("(prefers-reduced-motion: reduce)");
const finePointer = matchMedia("(hover: hover) and (pointer: fine)");

function setVars(element, vars) {
  for (const [name, value] of Object.entries(vars)) element.style.setProperty(name, value);
}

/** Runs the handler at most once per frame, with the latest pointer position. */
function followPointer(target, handler, reset) {
  let latest = null;
  target.addEventListener("pointermove", (event) => {
    if (calm.matches || !finePointer.matches) return;
    if (!latest) {
      requestAnimationFrame(() => {
        if (latest) handler(latest);
        latest = null;
      });
    }
    latest = event;
  });
  target.addEventListener("pointerleave", () => {
    latest = null;
    reset?.();
  });
}

function startReveal() {
  if (calm.matches) return;
  const waiting = new Set();
  const reveal = (element) => {
    if (waiting.delete(element)) element.classList.replace("pending", "shown");
  };
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        // An anchor jump can pass elements without showing them.
        if (entry.isIntersecting || entry.boundingClientRect.bottom < 0) reveal(entry.target);
      }
    },
    { rootMargin: "0px 0px -10% 0px" },
  );
  for (const element of document.querySelectorAll("[data-reveal]")) {
    if (element.getBoundingClientRect().top < innerHeight) continue;
    element.classList.add("pending");
    waiting.add(element);
    observer.observe(element);
  }
}

function startScroll() {
  const header = document.querySelector(".site-header");
  const progress = document.querySelector(".progress");
  let queued = false;
  const update = () => {
    queued = false;
    const max = document.documentElement.scrollHeight - innerHeight;
    setVars(progress, { "--progress": max > 0 ? Math.min(scrollY / max, 1) : 0 });
    header.classList.toggle("condensed", scrollY > 24);
  };
  const queue = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(update);
  };
  addEventListener("scroll", queue, { passive: true });
  update();
}

function startPointer() {
  const tilt = document.querySelector(".tilt");
  followPointer(
    tilt,
    (event) => {
      const box = tilt.getBoundingClientRect();
      const x = (event.clientX - box.left) / box.width - 0.5;
      const y = (event.clientY - box.top) / box.height - 0.5;
      setVars(tilt, { "--ry": `${x * 4}deg`, "--rx": `${y * -4}deg` });
    },
    () => setVars(tilt, { "--rx": "0deg", "--ry": "0deg" }),
  );
  for (const card of document.querySelectorAll(".card")) {
    followPointer(card, (event) => {
      const box = card.getBoundingClientRect();
      setVars(card, {
        "--mx": `${event.clientX - box.left}px`,
        "--my": `${event.clientY - box.top}px`,
      });
    });
  }
  for (const button of document.querySelectorAll(".magnetic")) {
    followPointer(
      button,
      (event) => {
        const box = button.getBoundingClientRect();
        setVars(button, {
          "--tx": `${(event.clientX - box.left - box.width / 2) * 0.12}px`,
          "--ty": `${(event.clientY - box.top - box.height / 2) * 0.2}px`,
        });
      },
      () => setVars(button, { "--tx": "0px", "--ty": "0px" }),
    );
  }
}

/** Stops looping animations while nobody can see them. */
function startPausing() {
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) entry.target.classList.toggle("paused", !entry.isIntersecting);
  });
  for (const element of document.querySelectorAll(".probe, .closing")) {
    observer.observe(element);
  }
  document.addEventListener("visibilitychange", () => {
    document.querySelector(".backdrop").classList.toggle("paused", document.hidden);
  });
}

export function startMotion() {
  startReveal();
  startScroll();
  startPointer();
  startPausing();
}
