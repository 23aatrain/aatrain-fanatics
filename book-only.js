/* AAtrain Sports, one-book edition (Dec 7 2026, Aidan: "make a similar Novig prop-card. One to only use Fanatics and one to only
   use Bet365"). Built like aatrain-novig's novig-only.js. Loaded first on every page; which book comes from window.BOOK_ONLY
   ({id: Action Network book id, name}), set just before this script by tools/build_book.py. It changes what the page's own code
   receives, so the pages stay copies of prop-card (re-synced every 3 hours by .github/workflows/sync.yml):
   - Data files (.json / .csv) load live from the main site (/prop-card/), so this site updates whenever that one does.
   - Your bet sheets: only rows whose book is this book are kept.
   - Action Network odds (game lines and player props): every book slot a page asks for gets this book's prices, so every
     "best line", edge and model gap is worked out at this book's price. Pages list the one book (see build_book.py).
   - Novig, Kalshi and Polymarket prices are removed.
   - NFL pre-game board: each prop is re-priced at this book's live line (model win chance from the board's p_lines),
     at -150 or better and within 5% of the expert's line; props this book doesn't offer are dropped. */
(function () {
  'use strict';
  var BK = window.BOOK_ONLY || { id: 2988, name: 'Fanatics' };
  var BID = String(BK.id);
  var BASE = location.pathname.replace(/[^/]*$/, '');
  var MAIN = '/prop-card/';
  var realFetch = window.fetch.bind(window);
  var isBook = function (s) { return BK.re.test(String(s || '')); };
  BK.re = BK.re || new RegExp(BK.name.replace(/(\d+)/, '\\s*$1'), 'i');
  var jsonRes = function (obj) { return new Response(JSON.stringify(obj), { status: 200, headers: { 'content-type': 'application/json' } }); };

  // ---------- CSV: this book's bets only ----------
  function csvParse(t) {
    var rows = [], r = [], f = '', q = false;
    for (var i = 0; i < t.length; i++) {
      var c = t[i];
      if (q) { if (c === '"') { if (t[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
      else if (c === '"') q = true;
      else if (c === ',') { r.push(f); f = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && t[i + 1] === '\n') i++; r.push(f); rows.push(r); r = []; f = ''; }
      else f += c;
    }
    if (f !== '' || r.length) { r.push(f); rows.push(r); }
    return rows;
  }
  var csvCell = function (v) { v = String(v == null ? '' : v); return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
  var BOOKS_RE = /^\s*(novig|fanduel|betmgm|caesars|fanatics|kalshi|draftkings|thescore|bet\s*365|betrivers|hard rock)\b/i;
  function bookRowsOnly(text) {
    var rows = csvParse(text); if (!rows.length) return text;
    var hi = -1, bi = -1;
    for (var k = 0; k < Math.min(rows.length, 5) && bi < 0; k++) {
      rows[k].forEach(function (h, j) { if (bi < 0 && /^\s*(book|sportsbook)\s*$/i.test(h)) { bi = j; hi = k; } });
    }
    var notes = false;
    if (bi < 0) {   // no book column: a bet log whose notes start with the book ("Fanatics, odds -102. Final: ...")
      rows[0].forEach(function (h, j) { if (bi < 0 && /^\s*notes?\s*$/i.test(h)) { bi = j; hi = 0; notes = true; } });
      if (bi < 0 || !rows.slice(1).some(function (r) { return BOOKS_RE.test(r[bi] || ''); })) return text;   // not a bet list
    }
    var lead = new RegExp('^\\s*' + BK.re.source + '\\b', 'i');
    var ok = function (r) { return notes ? lead.test(r[bi] || '') : isBook(r[bi]); };
    var head = rows[hi], data = rows.slice(hi + 1), kept = data.filter(ok);
    if (data.length && !ok(data[0]) && head.some(function (h) { return /^\s*(updated|rec_w)\s*$/i.test(h); })) {
      var stub = data[0].map(function (v, j) { return /^\s*(player|bet|fight|matchup|game|team|side|line|stat|odds|book|sportsbook|expert|stake|result|key)\s*$/i.test(head[j]) ? '' : v; });
      kept.unshift(stub);
    }
    return rows.slice(0, hi + 1).concat(kept).map(function (r) { return r.map(csvCell).join(','); }).join('\n') + '\n';
  }

  // ---------- Action Network: this book in every slot ----------
  function withBook(u) {
    var ids = (u.searchParams.get('bookIds') || '').split(',').filter(Boolean);
    if (ids.indexOf(BID) < 0) u.searchParams.set('bookIds', ids.concat([BID]).join(','));
    return ids;
  }
  function remap(markets, ids) {
    var src = markets && markets[BID], out = {};
    if (src) ids.forEach(function (b) { out[b] = src; });
    return out;
  }

  // ---------- NFL pre-game board: this book's prices only ----------
  var be = function (o) { return o > 0 ? 100 / (o + 100) : -o / (-o + 100); };
  var norm = function (s) { return String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[.'’`]/g, '').replace(/[^a-z ]/g, ' ').replace(/\b(jr|sr|ii|iii|iv|v)\b/g, '').replace(/\s+/g, ' ').trim(); };
  var AN_TYPE = { 'receiving yards': 'core_bet_type_16_receiving_yards', 'rushing yards': 'core_bet_type_12_rushing_yards', 'pass completions': 'core_bet_type_10_pass_completions',
    'tackles + assists': 'core_bet_type_70_tackles_assists', 'receptions': 'core_bet_type_15_receptions', 'passing yards': 'core_bet_type_9_passing_yards', 'rush attempts': 'core_bet_type_18_rushing_attempts' };
  var BACKTESTED = { 'rushing yards|Under': 1, 'receiving yards|Under': 1, 'pass completions|Under': 1, 'tackles + assists|Under': 1, 'rush attempts|Under': 1 };
  var ORDER = ['bet', 'profitable', 'no edge', 'model disagrees', 'negative', 'no model', 'no price'];
  var LIMIT = -150, WIN = 50, PCT = 0.05;
  function pregameBook(d) {
    var types = {};
    (d.games || []).forEach(function (g) { (g.props || []).forEach(function (p) { if (AN_TYPE[p.stat]) types[AN_TYPE[p.stat]] = 1; }); });
    var A = 'https://api.actionnetwork.com/web/v2/scoreboard/nfl/markets?season=' + d.season + '&week=' + d.week + '&bookIds=' + BID + '&customPickTypes=';
    var offers = {}, players = {};
    return Promise.all(Object.keys(types).map(function (t) {
      return realFetch(A + t).then(function (r) { return r.ok ? r.json() : {}; }).then(function (j) {
        (j.players || []).forEach(function (pl) { players[pl.id] = norm(pl.full_name); });
        (((j.markets || {})[BID] || {}).event || {})[t] && j.markets[BID].event[t].forEach(function (o) {
          if (o.is_live || o.value == null || o.odds == null || !/^(over|under)$/.test(o.side)) return;
          var k = t + '|' + o.event_id + '|' + o.player_id + '|' + o.side; (offers[k] = offers[k] || []).push({ line: +o.value, odds: +o.odds });
        });
      }).catch(function () {});
    })).then(function () {
      (d.games || []).forEach(function (g) {
        g.props = (g.props || []).map(function (p) {
          var t = AN_TYPE[p.stat]; if (!t) return null;
          var n = norm(p.player), side = String(p.side).toLowerCase(), el = +p.expert_line, under = side === 'under';
          var pid = Object.keys(players).filter(function (id) { return players[id] === n; });
          var L = [];
          pid.forEach(function (id) { (offers[t + '|' + g.id + '|' + id + '|' + side] || []).forEach(function (o) { L.push(o); }); });
          // the model's win chance at each line (p_lines from the board; older boards: the lines already priced on it)
          var pl = {}; (p.p_lines || []).forEach(function (x) { pl[x[0]] = x[1]; });
          ['novig', 'kalshi', 'book'].forEach(function (v) { var o = (p.venues || {})[v]; if (o && o.p != null && pl[o.line] == null) pl[o.line] = o.p; });
          L = L.filter(function (o) { return o.odds >= LIMIT && Math.abs(o.line - el) <= PCT * Math.abs(el) + 1e-9; }).map(function (o) {
            var pp = pl[o.line]; return { book: BK.name, line: o.line, odds: o.odds, p: pp == null ? null : pp, edge: pp == null ? null : +(pp - be(o.odds)).toFixed(3),
              stake: +(o.odds < 0 ? WIN * -o.odds / 100 : WIN * 100 / o.odds).toFixed(2) };
          });
          if (!L.length) return null;
          var rated = L.filter(function (o) { return o.edge != null; });
          var top = rated.length ? rated.sort(function (a, b) { return (b.edge - a.edge) || (b.odds - a.odds); })[0]
                                 : L.sort(function (a, b) { return ((under ? b.line - a.line : a.line - b.line)) || (b.odds - a.odds); })[0];
          p.best = top; p.venues = { book: top, novig: null, kalshi: null }; p.price_ok = true;
          var bt = BACKTESTED[p.stat + '|' + p.side];
          if (top.edge == null) p.status = 'no model';
          else if (top.edge > 0) p.status = !bt ? 'no edge' : p.status === 'bet' ? 'bet' : 'profitable';
          else if (p.status !== 'model disagrees') p.status = 'negative';
          return p;
        }).filter(Boolean).sort(function (a, b) { return (ORDER.indexOf(a.status) - ORDER.indexOf(b.status)) || (((b.best || {}).edge || -9) - ((a.best || {}).edge || -9)); });
      });
      d.venues_note = BK.name + ' edition: every prop is priced at ' + BK.name + ' only (its live line, at -150 or better, within 5% of the expert\'s line). Props ' + BK.name + ' does not offer are left off.';
      return d;
    });
  }

  // ---------- the fetch wrapper ----------
  window.fetch = function (input, init) {
    var raw = typeof input === 'string' ? input : (input && input.url) || String(input);
    var u; try { u = new URL(raw, location.href); } catch (e) { return realFetch(input, init); }
    var h = u.hostname, path = u.pathname;
    if (u.origin === location.origin && path.indexOf(BASE) === 0 && /\.(json|csv)$/i.test(path) && BASE !== MAIN) {
      u.pathname = MAIN + path.slice(BASE.length);
      if (/\/nfl-data\/pregame\.json$/i.test(u.pathname)) return realFetch(u.toString(), init).then(function (r) { return r.ok ? r.json().then(pregameBook).then(jsonRes) : r; });
      if (/\.csv$/i.test(u.pathname)) return realFetch(u.toString(), init).then(function (r) { return r.ok ? r.text().then(function (t) { return new Response(bookRowsOnly(t), { status: 200, headers: { 'content-type': 'text/csv' } }); }) : r; });
      return realFetch(u.toString(), init);
    }
    // no Kalshi, Polymarket or Novig
    if (h === 'raw.githubusercontent.com' && /kalshi/i.test(path)) return Promise.resolve(jsonRes({ updated: null, games: [], props: [], markets: [] }));
    if (/polymarket\.com$/.test(h)) return Promise.resolve(jsonRes(/prices-history/.test(path) ? { history: [] } : []));
    if (/(^|\.)novig\.us$/.test(h)) return Promise.resolve(jsonRes(/league-list/.test(path) ? { events: [] } : /state$/.test(path) ? { outcomes: { available: [] } } : { markets: [], competitors: {}, events: [] }));
    if (h === 'docs.google.com' && /\/spreadsheets\//.test(path)) return realFetch(input, init).then(function (r) { return r.ok ? r.text().then(function (t) { return new Response(bookRowsOnly(t), { status: 200, headers: { 'content-type': 'text/csv' } }); }) : r; });
    if (h === 'api.actionnetwork.com' && u.searchParams.get('bookIds')) {
      var ids = withBook(u);
      if (/\/scoreboard\/[a-z]+\/markets$/.test(path))   // player props
        return realFetch(u.toString(), init).then(function (r) { return r.ok ? r.json().then(function (j) { j.markets = remap(j.markets, ids); return jsonRes(j); }) : r; });
      if (/\/scoreboard\/[a-z]+$/.test(path))             // game lines
        return realFetch(u.toString(), init).then(function (r) { return r.ok ? r.json().then(function (j) { (j.games || []).forEach(function (g) { g.markets = remap(g.markets, ids); delete g.odds; }); return jsonRes(j); }) : r; });
    }
    return realFetch(input, init);
  };

  // pictures added to the main site after the last copy: load them from there
  document.addEventListener('error', function (e) {
    var el = e.target; if (!el || el.tagName !== 'IMG' || el.dataset.bkRetry) return;
    var u; try { u = new URL(el.getAttribute('src'), location.href); } catch (x) { return; }
    if (u.origin !== location.origin || u.pathname.indexOf(BASE) !== 0 || BASE === MAIN) return;
    el.dataset.bkRetry = '1'; u.pathname = MAIN + u.pathname.slice(BASE.length); el.src = u.toString();
  }, true);

  // "<Book> edition" strip under the menu
  try { if (window.self !== window.top) return; } catch (e) { return; }
  var add = function () {
    if (document.getElementById('bkBar')) return;
    var b = document.createElement('div'); b.id = 'bkBar';
    b.setAttribute('style', 'background:' + (BK.bg || '#111') + ';color:' + (BK.fg || '#fff') + ';border-bottom:1px solid ' + (BK.line || '#333') + ';font:600 13px/1.35 "Barlow",system-ui,sans-serif;padding:6px 12px;text-align:center');
    b.textContent = BK.name + ' edition: every price, edge and bet on this site is ' + BK.name + ' only.' + (BK.scrub ? '' : ' Notes that mention other books come from the main site.');
    var nav = document.querySelector('.sn'); if (nav && nav.parentNode) nav.parentNode.insertBefore(b, nav.nextSibling); else document.body.insertBefore(b, document.body.firstChild);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', add); else add();
})();

// Dec 7 2026 (Aidan: "For Bet365 and Polymarket, only include those sites"; he chose removing leftover text that names other books):
// every sentence on the page that names another sportsbook or exchange is taken out as the page draws it (notes, "How this works",
// status lines, tooltips). Code, inputs and this site's own book are left alone.
(function () {
  var BK = window.BOOK_ONLY || {}; if (!BK.scrub) return;
  var OTHER = /\b(FanDuel|BetMGM|Caesars(?! Superdome| Palace| Forum)|Fanatics|DraftKings|theScore(?: Bet)?|Novig|Kalshi|BetRivers|Hard Rock(?! Stadium| Cafe| Hotel)(?: Bet)?|Polymarket|bet ?365|ESPN ?Bet|BestFightOdds)\b/i;
  var OWN = new RegExp('^' + String(BK.name || '').replace(/(\d+)/, ' ?$1') + '$', 'i');
  var names = function (s) { var re = new RegExp(OTHER.source, 'gi'), m, out = []; while ((m = re.exec(s))) out.push(m[0]); return out; };
  var bad = function (s) { return names(s).some(function (n) { return !OWN.test(n); }); };
  function clean(s) {
    if (!bad(s)) return s;
    // split into sentences (keeping their spacing) and drop the ones that name another book
    var t = s.split(/((?<=[.!?;])\s+|\n)/), out = '';
    for (var i = 0; i < t.length; i += 2) if (!bad(t[i])) out += t[i] + (t[i + 1] || '');
    return out;
  }
  var SKIP = /^(SCRIPT|STYLE|TEXTAREA|INPUT|SELECT|OPTION|CODE|PRE|NOSCRIPT)$/;
  function fixText(n) {
    var p = n.parentNode; if (!p || SKIP.test(p.nodeName) || p.isContentEditable) return;
    var v = n.nodeValue; if (!v || !OTHER.test(v)) return;
    var c = clean(v); if (c === v) return;
    n.nodeValue = c;
    // an element left with no text at all (e.g. a one-line note) is hidden
    var el = p; if (!c.trim() && el.nodeType === 1 && !el.textContent.trim() && !el.querySelector('img,svg,canvas,input,button')) el.style.display = 'none';
  }
  function fixAttrs(el) {
    ['title', 'aria-label', 'data-tip'].forEach(function (a) { var v = el.getAttribute && el.getAttribute(a); if (v && OTHER.test(v)) { var c = clean(v); if (c !== v) el.setAttribute(a, c); } });
  }
  function scan(root) {
    if (!root) return;
    if (root.nodeType === 3) return fixText(root);
    if (root.nodeType !== 1 || SKIP.test(root.nodeName)) return;
    fixAttrs(root);
    var w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT), n;
    while ((n = w.nextNode())) { if (n.nodeType === 3) fixText(n); else fixAttrs(n); }
  }
  var start = function () {
    scan(document.body);
    new MutationObserver(function (ms) {
      ms.forEach(function (m) {
        if (m.type === 'characterData') fixText(m.target);
        else if (m.type === 'attributes') fixAttrs(m.target);
        else m.addedNodes.forEach(scan);
      });
    }).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['title', 'aria-label', 'data-tip'] });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
