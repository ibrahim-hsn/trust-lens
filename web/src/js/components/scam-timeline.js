import { el, clear } from "../core/dom.js";

export function renderScamTimeline(container, events = []) {
  clear(container);
  if (!events.length) {
    container.appendChild(
      el("p", { text: "No dated domain or review events were available to plot on the timeline." })
    );
    return;
  }

  const ul = el("ol", { class: "timeline-list" });
  for (const ev of events) {
    ul.appendChild(
      el("li", { class: "timeline-item" }, [
        el("span", { class: `timeline-dot ${ev.severity || ""}`, "aria-hidden": "true" }),
        el("div", { class: "timeline-date", text: ev.date }),
        el("div", { class: "timeline-label", text: ev.label }),
        el("p", { style: "margin:0.15rem 0 0;font-size:0.9rem;", text: ev.detail })
      ])
    );
  }
  container.appendChild(ul);
}
