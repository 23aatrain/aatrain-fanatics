# AAtrain Sports · Fanatics edition

A copy of [AAtrain Sports](https://23aatrain.github.io/prop-card/) where Fanatics is the only sportsbook:
https://23aatrain.github.io/aatrain-fanatics/

- `book-only.js` (first script on every page, set up by `book.json`): data loads live from prop-card; bet sheets keep Fanatics rows only;
  every sportsbook price (game lines and player props, from Action Network) is Fanatics's; Novig, Kalshi and Polymarket are removed;
  the NFL pre-game board is re-priced at Fanatics's live lines.
- `tools/build_book.py` copies prop-card's pages and applies the per-page changes. `.github/workflows/sync.yml` runs it every 3 hours.
- Not copied: prop-card's workflows (alerts, model runs), the golf DFS tracker and the Novig Maker lab.
