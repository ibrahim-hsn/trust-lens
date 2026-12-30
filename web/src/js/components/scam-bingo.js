import { el, clear } from "../core/dom.js";

export function renderScamBingo(container, bingo) {
  clear(container);
  if (!bingo?.tiles?.length) return;

  container.appendChild(
    el("p", {
      style: "margin-bottom:0.85rem;",
      text: `${bingo.hitCount} of ${bingo.tiles.length} classic scam-pattern clues matched on this listing.`
    })
  );

  const grid = el("div", { class: "bingo-grid" });
  for (const tile of bingo.tiles) {
    grid.appendChild(
      el("div", { class: `bingo-tile ${tile.hit ? "hit" : "clear"}` }, [
        el("div", { text: `${tile.hit ? "Matched: " : "Clear: "}${tile.label}` }),
        tile.hit
          ? el("div", { style: "font-size:0.82rem;font-weight:400;margin-top:0.25rem;", text: tile.reason })
          : null
      ])
    );
  }
  container.appendChild(grid);
}
