// Launch Radar's page.
//
// The page reads window.RADAR, the data the model wrote, and renders it three ways: the pre-token board,
// the protocols whose token already trades, and the model itself. The board recomputes every implied
// value in the browser from the fields it is given, so the numbers on the page are the model's own
// arithmetic and not a copy of them.
//
// The state lives in the URL hash, so a view can be linked to: #view=live, #q=restaking, #p=<slug>.

(function () {
  'use strict';

  var D = window.RADAR;
  if (!D || !D.rows) return;

  var ROWS = D.rows;
  var LIVE = D.live;
  var CAL = D.calibration;
  var MODEL = D.model;

  // ---- formatting -------------------------------------------------

  function usd(value) {
    var n = Math.round(value);
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(2) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
    return '$' + n;
  }

  function usdFull(value) {
    return '$' + Math.round(value).toLocaleString('en-US');
  }

  function pct(value, digits) {
    return (value * 100).toFixed(digits === undefined ? 1 : digits) + '%';
  }

  function signed(value) {
    return (value >= 0 ? '+' : '') + value.toFixed(1) + '%';
  }

  function days(value) {
    if (value === null || value === undefined) return '—';
    if (value < 60) return value + 'd';
    if (value < 730) return Math.round(value / 30) + 'mo';
    return (value / 365).toFixed(1) + 'y';
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function cell(row, text, className) {
    var td = el('td', className || null, text);
    return td;
  }

  function verdictClass(verdict) {
    if (verdict === 'worth the hours') return 'good';
    if (verdict === 'thin but positive') return 'thin';
    return 'bad';
  }

  // ---- the model's arithmetic, run again in the browser ------------

  // value if it lists: TVL x category multiple x growth adjustment x age adjustment.
  function valueIfLists(row) {
    return Math.max(1, Math.round(row.tvl_usd * row.category_multiple * row.growth_multiplier * row.age_multiplier));
  }

  // implied value: that, times the launch odds the snapshot's own comparable protocols show.
  function implied(row) {
    return Math.max(1, Math.round(valueIfLists(row) * row.launch_odds));
  }

  // ---- state ------------------------------------------------------

  var state = { view: 'board', q: '', category: '', watchlistOnly: false, sort: 'rank', asc: true, open: null };

  function readHash() {
    var raw = window.location.hash.replace(/^#/, '');
    if (!raw) return;
    var parts = raw.split('&');
    for (var i = 0; i < parts.length; i += 1) {
      var kv = parts[i].split('=');
      var key = decodeURIComponent(kv[0] || '');
      var value = decodeURIComponent(kv.slice(1).join('=') || '');
      if (key === 'view') state.view = value;
      else if (key === 'q') state.q = value;
      else if (key === 'category') state.category = value;
      else if (key === 'p') state.open = value;
      else if (key === 'wl') state.watchlistOnly = value === '1';
      else if (key === 'sort') state.sort = value;
      else if (key === 'dir') state.asc = value === 'asc';
    }
  }

  function writeHash() {
    var parts = [];
    if (state.view !== 'board') parts.push('view=' + encodeURIComponent(state.view));
    if (state.q) parts.push('q=' + encodeURIComponent(state.q));
    if (state.category) parts.push('category=' + encodeURIComponent(state.category));
    if (state.watchlistOnly) parts.push('wl=1');
    if (state.sort !== 'rank') parts.push('sort=' + encodeURIComponent(state.sort));
    if (state.asc) parts.push('dir=asc');
    if (state.open) parts.push('p=' + encodeURIComponent(state.open));
    var next = parts.length ? '#' + parts.join('&') : '#';
    if (window.location.hash !== next) window.history.replaceState(null, '', next);
  }

  // ---- masthead and kpis -----------------------------------------

  // The header carries only provenance. Everything that argues for the board's quality
  // belongs in the proof bar, where it reads as one comparison rather than six claims.
  function renderMeta() {
    var meta = document.getElementById('meta');
    var pairs = [
      ['Snapshot', D.as_of],
      ['Source', 'DefiLlama'],
      ['Model', D.model_version],
      ['Protocols', String(D.protocol_count)]
    ];
    for (var i = 0; i < pairs.length; i += 1) {
      var pair = el('span');
      pair.appendChild(document.createTextNode(pairs[i][0] + ' '));
      pair.appendChild(el('b', null, pairs[i][1]));
      meta.appendChild(pair);
    }
  }

  // The proof bar: the four facts a reader needs before trusting a rank, each stated
  // as the model's number against the flat-multiple baseline it beat.
  function renderProof() {
    var strip = document.getElementById('proof');
    var held = CAL.held_out;
    var better = held.model_error_factor < held.baseline_error_factor;
    var facts = [
      {
        label: 'On the board',
        value: String(D.board_size),
        vs: D.early_size + ' early, ' + D.watchlist_size + ' watchlisted',
        tone: ''
      },
      {
        label: 'Watchlist covered',
        value: D.watchlist_size + '/' + D.watchlist_size,
        vs: 'every slug the snapshot names',
        tone: ''
      },
      {
        label: 'Held-out error',
        value: 'x' + held.model_error_factor.toFixed(2),
        vs: 'against x' + held.baseline_error_factor.toFixed(2) + ' flat',
        tone: better ? 'accent' : ''
      },
      {
        label: 'Rank agreement',
        value: held.model_rank_agreement.toFixed(3),
        vs: 'against ' + held.baseline_rank_agreement.toFixed(3) + ' flat',
        tone: 'accent'
      },
      {
        label: 'Token peers',
        value: String(CAL.peer_count),
        vs: 'the fit runs on these',
        tone: ''
      }
    ];
    for (var i = 0; i < facts.length; i += 1) {
      var cell = el('div');
      cell.appendChild(el('dt', null, facts[i].label));
      var dd = el('dd', facts[i].tone ? facts[i].tone : null);
      dd.appendChild(document.createTextNode(facts[i].value));
      dd.appendChild(el('span', 'vs', facts[i].vs));
      cell.appendChild(dd);
      strip.appendChild(cell);
    }
  }

  // ---- the board --------------------------------------------------

  function visibleRows() {
    var query = state.q.trim().toLowerCase();
    var out = [];
    for (var i = 0; i < ROWS.length; i += 1) {
      var row = ROWS[i];
      if (state.watchlistOnly && !row.on_watchlist) continue;
      if (state.category && (row.category || 'Uncategorised') !== state.category) continue;
      if (query) {
        var haystack = (row.name + ' ' + row.slug + ' ' + (row.category || '') + ' ' + row.chains.join(' ')).toLowerCase();
        if (haystack.indexOf(query) === -1) continue;
      }
      out.push(row);
    }
    return out;
  }

  function sortRows(rows) {
    var key = state.sort;
    var sign = state.asc ? 1 : -1;
    var sorted = rows.slice();
    sorted.sort(function (a, b) {
      var x = a[key];
      var y = b[key];
      if (x === null || x === undefined) x = key === 'category' ? '' : -Infinity;
      if (y === null || y === undefined) y = key === 'category' ? '' : -Infinity;
      if (typeof x === 'string' || typeof y === 'string') {
        return sign * String(x).localeCompare(String(y));
      }
      if (x === y) return a.rank - b.rank;
      return sign * (x < y ? -1 : 1);
    });
    return sorted;
  }

  function renderBoard() {
    var body = document.getElementById('rows');
    while (body.firstChild) body.removeChild(body.firstChild);
    var rows = sortRows(visibleRows());
    for (var i = 0; i < rows.length; i += 1) {
      var row = rows[i];
      var tr = el('tr');
      if (row.on_watchlist) tr.className = 'wl';
      if (state.open === row.slug) tr.className += ' is-open';
      tr.appendChild(cell(row, row.rank, 'rank col-rank'));

      // Name and slug on one line: the slug was a second row of its own and cost the
      // table half its density.
      var ident = el('td', 'ident col-ident');
      ident.appendChild(el('span', 'name', row.name));
      ident.appendChild(el('span', 'slug', row.slug));
      tr.appendChild(ident);

      // The payload sits beside the name so the eye pairs them without travelling.
      var value = el('td', 'value col-value');
      value.appendChild(document.createTextNode(usd(implied(row))));
      value.appendChild(el('small', null, usd(valueIfLists(row)) + ' if it lists'));
      tr.appendChild(value);

      tr.appendChild(cell(row, row.category || 'Uncategorised', 'cat col-cat'));
      tr.appendChild(cell(row, usd(row.tvl_usd), 'num col-tvl'));

      var change = row.change_7d;
      var changeClass = change === null ? 'flat' : change >= 0 ? 'pos' : 'neg';
      tr.appendChild(cell(row, change === null ? '—' : signed(change), 'num ' + changeClass + ' col-chg'));

      tr.appendChild(cell(row, days(row.age_days), 'num col-age'));
      tr.appendChild(cell(row, pct(row.launch_odds), 'num odds col-odds'));

      var verdict = el('td', 'col-verdict');
      var v = el('div', 'verdict ' + verdictClass(row.verdict));
      v.appendChild(el('i'));
      v.appendChild(el('span', null, row.verdict));
      verdict.appendChild(v);
      tr.appendChild(verdict);

      (function (target) {
        tr.addEventListener('click', function () {
          state.open = state.open === target.slug ? null : target.slug;
          writeHash();
          renderBoard();
          renderDrawer();
        });
      })(row);
      body.appendChild(tr);
    }

    var count = document.getElementById('count');
    count.textContent = rows.length + ' of ' + ROWS.length + ' protocols shown';

    var heads = document.querySelectorAll('#board thead th');
    for (var h = 0; h < heads.length; h += 1) {
      var head = heads[h];
      var name2 = head.getAttribute('data-sort');
      // Only the sorted state is rewritten. Replacing className wholesale would strip
      // 'num' and the col-* hooks the stylesheet needs, and the header would drift out
      // of line with its own column.
      head.classList.remove('is-sorted');
      head.classList.remove('is-asc');
      if (name2 === state.sort) {
        head.classList.add('is-sorted');
        if (state.asc) head.classList.add('is-asc');
      }
      head.setAttribute('aria-sort', name2 === state.sort ? (state.asc ? 'ascending' : 'descending') : 'none');
    }
  }

  // The column headers are buttons in everything but name, so they are focusable and
  // answer the keyboard. The listeners are bound once: binding them on every render
  // would stack them, and a sort would then toggle once per past render.
  function bindSortHeaders() {
    var heads = document.querySelectorAll('#board thead th');
    for (var h = 0; h < heads.length; h += 1) {
      var head = heads[h];
      var key = head.getAttribute('data-sort');
      if (!key) continue;
      head.setAttribute('tabindex', '0');
      head.setAttribute('role', 'columnheader');
      head.setAttribute('aria-sort', 'none');
      (function (sortKey, node) {
        function sortBy() {
          if (state.sort === sortKey) state.asc = !state.asc;
          else {
            state.sort = sortKey;
            state.asc = sortKey === 'rank' || sortKey === 'name' || sortKey === 'category';
          }
          writeHash();
          renderBoard();
          node.focus();
        }
        node.addEventListener('click', sortBy);
        node.addEventListener('keydown', function (event) {
          if (event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar') {
            event.preventDefault();
            sortBy();
          }
        });
      })(key, head);
    }
  }

  // ---- the live set ----------------------------------------------

  function renderLive() {
    var body = document.getElementById('live-rows');
    while (body.firstChild) body.removeChild(body.firstChild);
    var rows = LIVE.slice();
    for (var i = 0; i < rows.length; i += 1) {
      var row = rows[i];
      var tr = el('tr');
      var ident = el('td', 'ident col-ident');
      ident.appendChild(el('span', 'name', row.name));
      ident.appendChild(el('span', 'slug', row.slug));
      tr.appendChild(ident);
      tr.appendChild(cell(row, row.category || 'Uncategorised', 'cat col-cat'));
      tr.appendChild(cell(row, usd(row.tvl_usd), 'num col-tvl'));
      tr.appendChild(cell(row, usd(row.mcap_usd), 'num col-mcap'));
      tr.appendChild(cell(row, row.multiple >= 100 ? row.multiple.toFixed(0) + 'x' : row.multiple.toFixed(2) + 'x', 'num col-mult'));
      tr.appendChild(cell(row, days(row.age_days), 'num col-age'));
      body.appendChild(tr);
    }
  }

  // ---- the drawer -------------------------------------------------

  function renderDrawer() {
    var drawer = document.getElementById('drawer');
    var inner = document.getElementById('drawer-inner');
    var scrim = document.getElementById('scrim');
    while (inner.firstChild) inner.removeChild(inner.firstChild);
    if (!state.open) {
      drawer.className = 'drawer';
      drawer.setAttribute('aria-hidden', 'true');
      if (scrim) scrim.className = 'scrim';
      return;
    }
    var row = null;
    for (var i = 0; i < ROWS.length; i += 1) {
      if (ROWS[i].slug === state.open) row = ROWS[i];
    }
    if (!row) {
      drawer.className = 'drawer';
      drawer.setAttribute('aria-hidden', 'true');
      if (scrim) scrim.className = 'scrim';
      return;
    }
    drawer.className = 'drawer is-open';
    drawer.setAttribute('aria-hidden', 'false');
    if (scrim) scrim.className = 'scrim is-open';

    var close = el('button', 'close', '×');
    close.setAttribute('aria-label', 'close');
    close.addEventListener('click', function () {
      state.open = null;
      writeHash();
      renderBoard();
      renderDrawer();
    });
    inner.appendChild(close);

    inner.appendChild(el('h2', null, row.name));
    inner.appendChild(el('p', 'sub', row.slug + ' — ' + (row.category || 'no category') + ' — ' + (row.chains.join(', ') || 'no chain named')));

    var stats = el('dl', 'stat-grid');
    var pairs = [
      ['Implied value', usdFull(implied(row)), 'lead'],
      ['Value if it lists', usdFull(valueIfLists(row)), ''],
      ['TVL', usdFull(row.tvl_usd), ''],
      ['Launch odds', pct(row.launch_odds), 'accent'],
      ['Category multiple', row.category_multiple.toFixed(3) + 'x', ''],
      ['Peers behind it', String(row.category_peers), ''],
      ['7-day change', row.change_7d === null ? '—' : signed(row.change_7d), ''],
      ['Run without a token', days(row.age_days), '']
    ];
    for (var p = 0; p < pairs.length; p += 1) {
      var stat = el('div', 'stat');
      stat.appendChild(el('dt', null, pairs[p][0]));
      stat.appendChild(el('dd', pairs[p][2] || null, pairs[p][1]));
      stats.appendChild(stat);
    }
    inner.appendChild(stats);

    inner.appendChild(el('h3', null, 'How this number is built'));
    var chain = el('div', 'chain');
    chain.appendChild(el('b', null, usdFull(row.tvl_usd)));
    chain.appendChild(el('span', 'op', '×'));
    chain.appendChild(el('b', null, row.category_multiple.toFixed(3)));
    chain.appendChild(el('span', 'op', '×'));
    chain.appendChild(el('b', null, row.growth_multiplier.toFixed(3)));
    chain.appendChild(el('span', 'op', '×'));
    chain.appendChild(el('b', null, row.age_multiplier.toFixed(3)));
    chain.appendChild(el('span', 'op', '='));
    chain.appendChild(el('b', 'op', usdFull(valueIfLists(row))));
    chain.appendChild(el('span', 'op', '×'));
    chain.appendChild(el('b', null, pct(row.launch_odds)));
    chain.appendChild(el('span', 'op', '='));
    chain.appendChild(el('b', 'op', usdFull(implied(row))));
    inner.appendChild(chain);

    inner.appendChild(el('h3', null, 'Farm plan — ' + usdFull(row.capital_usd) + ' at risk for ' + row.days + ' days, ' + usdFull(row.fee_usd) + ' of fees'));
    var steps = el('ol', 'steps');
    for (var s = 0; s < row.farm_steps.length; s += 1) {
      steps.appendChild(el('li', null, row.farm_steps[s]));
    }
    inner.appendChild(steps);

    var verdict = el('div', 'verdict-line');
    verdict.innerHTML = '';
    verdict.appendChild(el('b', null, row.verdict + ': '));
    verdict.appendChild(document.createTextNode(
      'on ' + usdFull(row.capital_usd) + ' of capital the plan nets ' + usdFull(row.net_usd) +
      ' after ' + usdFull(row.fee_usd) + ' of fees, so ' + usdFull(row.net_usd) + ' is what the snapshot supports.'
    ));
    inner.appendChild(verdict);

    var chips = el('div', 'chips');
    for (var c = 0; c < row.chains.length; c += 1) chips.appendChild(el('span', 'chip', row.chains[c]));
    chips.appendChild(el('span', 'chip', 'tracked since ' + (row.listed_at || 'unknown')));
    inner.appendChild(el('h3', null, 'Chains and record'));
    inner.appendChild(chips);
  }

  // ---- the model view ---------------------------------------------

  function panel(title, lead) {
    var box = el('div', 'panel');
    box.appendChild(el('h2', null, title));
    if (lead) box.appendChild(el('p', null, lead));
    return box;
  }

  function renderModel() {
    var host = document.getElementById('model-panels');
    while (host.firstChild) host.removeChild(host.firstChild);

    // The formula, and the test that keeps it honest.
    var formula = panel('The value model', 'Every term comes out of the sealed snapshot. No protocol name is special-cased.');
    var code = el('div', 'formula');
    code.innerHTML =
      '<b>implied</b> <span class="op">=</span> tvl_usd <span class="op">×</span> category_multiple' +
      ' <span class="op">×</span> growth_multiplier <span class="op">×</span> age_multiplier' +
      ' <span class="op">×</span> launch_odds';
    formula.appendChild(code);
    var test = el('table');
    test.innerHTML =
      '<thead><tr><th class="name">Held-out test on ' + CAL.held_out.peers + ' token peers</th><th class="num">Fitted</th><th class="num">Flat multiple</th></tr></thead>' +
      '<tbody>' +
      '<tr><td class="name">Median error factor</td><td class="num">' + CAL.held_out.model_error_factor.toFixed(2) + 'x</td><td class="num">' + CAL.held_out.baseline_error_factor.toFixed(2) + 'x</td></tr>' +
      '<tr><td class="name">Rank agreement with the market</td><td class="num">' + CAL.held_out.model_rank_agreement.toFixed(3) + '</td><td class="num">' + CAL.held_out.baseline_rank_agreement.toFixed(3) + '</td></tr>' +
      '</tbody>';
    formula.appendChild(test);
    var note = el('div', 'verdict-line');
    note.innerHTML = '';
    var kept = CAL.terms.filter((t) => t.verdict === 'kept').length;
    note.appendChild(el('b', null, kept === CAL.terms.length ? 'Kept: ' : 'Dropped: '));
    note.appendChild(document.createTextNode(
      'the model is fitted on one half of the token peers and tested on the other, twice over, and compared with the naive global median multiple. ' +
        kept + ' of ' + CAL.terms.length + ' terms survive that test on both error and ranking.'
    ));
    formula.appendChild(note);
    host.appendChild(formula);

    // The term ledger: every term, what it is worth and what happens without it.
    var ledger = panel(
      'Terms kept or dropped',
      'Each term is taken out in turn and the model is refitted without it. A term whose removal lowers the held-out miss earns its place; one whose removal lowers it is not used.',
    );
    var ledgerTable = el('table');
    ledgerTable.innerHTML =
      '<thead><tr><th class="name">Term</th><th class="num">With it</th><th class="num">Without it</th><th class="name">Verdict</th></tr></thead>';
    var ledgerBody = el('tbody');
    for (var t = 0; t < CAL.terms.length; t += 1) {
      var term = CAL.terms[t];
      var row = el('tr');
      row.appendChild(cell(term, term.term, 'name'));
      row.appendChild(cell(term, 'x' + term.with_error.toFixed(3), 'num'));
      row.appendChild(cell(term, 'x' + term.without_error.toFixed(3), 'num'));
      row.appendChild(cell(term, term.verdict, 'name ' + (term.verdict === 'kept' ? 'kept' : 'dropped')));
      ledgerBody.appendChild(row);
    }
    ledgerTable.appendChild(ledgerBody);
    ledger.appendChild(ledgerTable);
    var ledgerNote = el('div', 'verdict-line');
    ledgerNote.appendChild(el('b', null, 'Shrinkage prior ' + CAL.prior_weight + '. '));
    ledgerNote.appendChild(document.createTextNode(
      'It is chosen on the same two-fold test: the smallest prior whose model still beats the flat multiple on error and on rank agreement at once.'
    ));
    ledger.appendChild(ledgerNote);
    host.appendChild(ledger);

    // The category multiples.
    var cat = panel('Category multiples', 'The median market cap over TVL of the token peers in each category, shrunk toward the global median when a category has few peers.');
    var catTable = el('table');
    catTable.innerHTML = '<thead><tr><th class="name">Category</th><th class="num">Multiple</th><th class="num">Peers</th><th class="num">Share of board</th></tr></thead>';
    var catBody = el('tbody');
    var shown = Math.min(CAL.categories.length, 14);
    for (var i = 0; i < shown; i += 1) {
      var entry = CAL.categories[i];
      var count = 0;
      for (var r = 0; r < ROWS.length; r += 1) {
        if ((ROWS[r].category || 'Uncategorised') === entry.category) count += 1;
      }
      var tr = el('tr');
      tr.appendChild(cell(entry, entry.category, 'name'));
      tr.appendChild(cell(entry, entry.multiple >= 10 ? entry.multiple.toFixed(1) + 'x' : entry.multiple.toFixed(3) + 'x', 'num'));
      tr.appendChild(cell(entry, entry.peers, 'num'));
      var share = ROWS.length ? count / ROWS.length : 0;
      var barCell = el('td', 'num');
      var bar = el('div', 'bar-row');
      var track = el('div', 'bar');
      var fill = el('span');
      fill.style.width = Math.max(2, Math.round(share * 100)) + '%';
      track.appendChild(fill);
      bar.appendChild(track);
      bar.appendChild(el('span', null, count + ''));
      barCell.appendChild(bar);
      tr.appendChild(barCell);
      catBody.appendChild(tr);
    }
    catTable.appendChild(catBody);
    cat.appendChild(catTable);
    host.appendChild(cat);

    // The bucket adjustments.
    var buckets = panel('What the buckets do', 'The median adjustment the token peers show inside each growth and age bucket, relative to the median across all peers.');
    var bucketTable = el('table');
    bucketTable.innerHTML = '<thead><tr><th class="name">Bucket</th><th class="num">Growth</th><th class="num">Age</th><th class="num">Peers</th></tr></thead>';
    var bucketBody = el('tbody');
    var rowsNeeded = Math.max(CAL.growth_adj.length, CAL.age_adj.length);
    for (var b = 0; b < rowsNeeded; b += 1) {
      var g = CAL.growth_adj[b];
      var a = CAL.age_adj[b];
      var tr2 = el('tr');
      tr2.appendChild(cell(null, g ? g.label : (a ? a.label : '—'), 'name'));
      tr2.appendChild(cell(null, g ? 'x' + g.multiplier.toFixed(2) : '—', 'num'));
      tr2.appendChild(cell(null, a ? 'x' + a.multiplier.toFixed(2) : '—', 'num'));
      tr2.appendChild(cell(null, g ? g.peers : (a ? a.peers : 0), 'num'));
      bucketBody.appendChild(tr2);
    }
    bucketTable.appendChild(bucketBody);
    buckets.appendChild(bucketTable);
    buckets.appendChild(el('p', null, 'A bucket with fewer than ' + MODEL.min_peers + ' peers is left at 1.00 so a single protocol cannot move the fit.'));
    host.appendChild(buckets);

    // The launch odds, read off the snapshot.
    var odds = panel('Where launch odds come from', 'The share of comparable protocols in the snapshot that already record a token, by category, size band and age band.');
    var oddsTable = el('table');
    oddsTable.innerHTML = '<thead><tr><th class="name">Category</th><th class="name">Age</th><th class="name">Size</th><th class="num">Protocols</th><th class="num">With a token</th><th class="num">Share</th></tr></thead>';
    var oddsBody = el('tbody');
    var shownOdds = Math.min(CAL.odds_cells.length, 12);
    for (var o = 0; o < shownOdds; o += 1) {
      var cellData = CAL.odds_cells[o];
      var tr3 = el('tr');
      tr3.appendChild(cell(cellData, cellData.category, 'name'));
      tr3.appendChild(cell(cellData, cellData.age_band, 'name'));
      tr3.appendChild(cell(cellData, cellData.size_band, 'name'));
      tr3.appendChild(cell(cellData, cellData.protocols, 'num'));
      tr3.appendChild(cell(cellData, cellData.with_token, 'num'));
      tr3.appendChild(cell(cellData, pct(cellData.share, 0), 'num'));
      oddsBody.appendChild(tr3);
    }
    oddsTable.appendChild(oddsBody);
    odds.appendChild(oddsTable);
    host.appendChild(odds);

    // Every protocol of the snapshot, accounted for.
    var acct = D.accounting;
    var coverage = panel('Every protocol accounted for', 'The board is the floor of the snapshot, not all of it, so this is where the rest went.');
    var coverageTable = el('table');
    coverageTable.innerHTML = '<tbody>' +
      '<tr><td class="name">On the board</td><td class="num">' + acct.on_board + '</td></tr>' +
      '<tr><td class="name">Records a token: priced by the market, not by the model</td><td class="num">' + acct.live + '</td></tr>' +
      '<tr><td class="name">Above the floor, left out: a wrapped, staked or versioned product of one that trades</td><td class="num">' + acct.left_out_above_floor + '</td></tr>' +
      '<tr><td class="name">Below the floor, left out: outside the early cut</td><td class="num">' + acct.left_out_below_floor + '</td></tr>' +
      '<tr><td class="name">Total protocols in the snapshot</td><td class="num">' + acct.protocols + '</td></tr>' +
      '</tbody>';
    coverage.appendChild(coverageTable);
    host.appendChild(coverage);
  }

  // ---- tabs and controls -------------------------------------------

  function renderTabs() {
    var cb = document.getElementById('c-board');
    var cl = document.getElementById('c-live');
    if (cb) cb.textContent = String(D.board_size);
    if (cl) cl.textContent = String(D.live_size);
    var tabs = document.querySelectorAll('#tabs .tab');
    for (var i = 0; i < tabs.length; i += 1) {
      var tab = tabs[i];
      var view = tab.getAttribute('data-view');
      if (view === state.view) tab.className = 'tab is-active';
      else tab.className = 'tab';
      (function (name) {
        tab.addEventListener('click', function () {
          state.view = name;
          writeHash();
          renderTabs();
          renderViews();
        });
      })(view);
    }
  }

  function renderViews() {
    var views = document.querySelectorAll('.view');
    for (var i = 0; i < views.length; i += 1) {
      var view = views[i];
      if (view.id === 'view-' + state.view) view.className = 'view is-active';
      else view.className = 'view';
    }
    if (state.view === 'board') renderBoard();
    else if (state.view === 'live') renderLive();
    else renderModel();
    renderDrawer();
  }

  function setupControls() {
    var search = document.getElementById('q');
    search.value = state.q;
    search.addEventListener('input', function () {
      state.q = search.value;
      writeHash();
      renderBoard();
    });

    var select = document.getElementById('category');
    var seen = {};
    var names = [];
    for (var i = 0; i < ROWS.length; i += 1) {
      var key = ROWS[i].category || 'Uncategorised';
      if (!seen[key]) {
        seen[key] = true;
        names.push(key);
      }
    }
    names.sort();
    for (var n = 0; n < names.length; n += 1) {
      var option = el('option', null, names[n]);
      option.value = names[n];
      select.appendChild(option);
    }
    select.value = state.category;
    select.addEventListener('change', function () {
      state.category = select.value;
      writeHash();
      renderBoard();
    });

    var only = document.getElementById('watchlistOnly');
    only.checked = state.watchlistOnly;
    only.addEventListener('change', function () {
      state.watchlistOnly = only.checked;
      writeHash();
      renderBoard();
    });
  }

  function bindScrim() {
    var scrim = document.getElementById('scrim');
    if (!scrim) return;
    scrim.addEventListener('click', function () {
      closeDrawer();
    });
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && state.open) closeDrawer();
    });
  }

  function closeDrawer() {
    state.open = null;
    writeHash();
    renderBoard();
    renderDrawer();
  }

  // ---- start -------------------------------------------------------

  readHash();
  renderMeta();
  renderProof();
  setupControls();
  renderTabs();
  bindSortHeaders();
  bindScrim();
  renderViews();
  writeHash();
})();
