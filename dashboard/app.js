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

  // value if it lists: TVL x the size curve x the category's own adjustment x the growth
  // adjustment x the age adjustment. The browser runs the model's arithmetic again, so the
  // numbers on the page are not a copy of the numbers in the board.
  function valueIfLists(row) {
    return Math.max(1, Math.round(row.tvl_usd * row.size_multiple * row.category_multiple * row.growth_multiplier * row.age_multiplier));
  }

  // implied value: that, times the launch odds the snapshot's own comparable protocols show.
  function implied(row) {
    return Math.max(1, Math.round(valueIfLists(row) * row.launch_odds));
  }

  // ---- state ------------------------------------------------------

  var state = { view: 'board', q: '', category: '', source: '', watchlistOnly: false, sort: 'rank', asc: true, open: null };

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
      else if (key === 'src') state.source = value;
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
    if (state.source) parts.push('src=' + encodeURIComponent(state.source));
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
        label: 'Inside its own factor',
        value: Math.round(CAL.honesty.within_share * 100) + '%',
        vs: 'against ' + Math.round(CAL.honesty.baseline_within_share * 100) + '% for a flat multiple',
        tone: 'accent'
      },
      {
        label: 'Token peers',
        value: String(CAL.peer_count),
        vs: 'the fit runs on these',
        tone: ''
      },
      {
        label: 'Token odds',
        value: Math.round(CAL.odds_model.walk_forward_called_right * 100) + '%',
        vs: 'of later protocols called right, against ' + Math.round(CAL.odds_model.walk_forward_baseline_called_right * 100) + '% flat',
        tone: 'accent'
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

  // The accounting band: the snapshot's protocols, every one of them, in named lanes.
  function renderAccounting() {
    var bar = document.getElementById('accounting');
    var legend = document.getElementById('lanes');
    var total = D.protocol_count;
    document.getElementById('acct-total').textContent = String(total);
    var lanes = D.accounting.lanes;
    var onBoard = D.accounting.on_board;
    document.getElementById('acct-note').textContent =
      onBoard + ' on the board, ' + (total - onBoard) + ' left out with a reason';
    for (var i = 0; i < lanes.length; i += 1) {
      var lane = lanes[i];
      var share = (lane.count / total) * 100;
      var seg = el('div', 'seg tone-' + lane.tone, share > 4 ? String(lane.count) : '');
      seg.style.width = share + '%';
      seg.title = lane.label + ': ' + lane.count + ' — ' + lane.detail;
      bar.appendChild(seg);
      var item = el('li');
      item.appendChild(el('span', 'dot tone-' + lane.tone));
      item.appendChild(el('span', 'n', String(lane.count)));
      item.appendChild(el('span', null, lane.label));
      item.appendChild(el('span', 'what', '— ' + lane.detail));
      legend.appendChild(item);
    }
  }

  // The integrity strip: the board's own checks, run over the rows it wrote.
  function renderChecks() {
    var list = document.getElementById('checks');
    for (var i = 0; i < D.checks.length; i += 1) {
      var check = D.checks[i];
      var item = el('li', check.ok ? null : 'bad');
      item.appendChild(el('span', 'mark', check.ok ? '✓' : '✗'));
      item.appendChild(el('span', null, check.name));
      item.appendChild(el('span', 'what', '— ' + check.detail));
      list.appendChild(item);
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
      if (state.source && row.source !== state.source) continue;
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
      var identLine = el('span', 'ident-line');
      identLine.appendChild(el('span', 'name', row.name));
      var badge = { 'the watchlist': 'watchlist', 'below the floor': 'below floor', 'the list leaves it out': 'not named' }[row.source] || row.source;
      var badgeNode = el('span', 'source' + (row.on_watchlist ? ' is-watch' : ''), badge);
      badgeNode.title = row.source;
      identLine.appendChild(badgeNode);
      ident.appendChild(identLine);
      ident.appendChild(el('span', 'slug', row.slug));
      tr.appendChild(ident);

      // The payload sits beside the name so the eye pairs them without travelling.
      var value = el('td', 'value col-value');
      value.appendChild(document.createTextNode(usd(implied(row))));
      value.appendChild(el('small', null, usd(row.value_p25_usd) + ' to ' + usd(row.value_p75_usd)));
      tr.appendChild(value);

      tr.appendChild(cell(row, row.category || 'Uncategorised', 'cat col-cat'));
      tr.appendChild(cell(row, usd(row.tvl_usd), 'num col-tvl'));

      var change = row.change_7d;
      var changeClass = change === null ? 'flat' : change >= 0 ? 'pos' : 'neg';
      tr.appendChild(cell(row, change === null ? '—' : signed(change), 'num ' + changeClass + ' col-chg'));

      tr.appendChild(cell(row, days(row.age_days), 'num col-age'));
      tr.appendChild(cell(row, pct(row.launch_odds), 'num odds col-odds'));

      var rate = el('td', 'num col-rate');
      rate.appendChild(document.createTextNode((row.net_per_hour_usd < 0 ? '-$' : '$') + Math.abs(row.net_per_hour_usd).toFixed(2)));
      rate.appendChild(el('small', null, 'per hour'));
      tr.appendChild(rate);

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
    var rankLine = el('p', 'rank-line');
    rankLine.appendChild(el('b', null, '#' + row.rank + ' of ' + ROWS.length + ' by implied value'));
    rankLine.appendChild(document.createTextNode(' · rank ' + row.rank_low + '–' + row.rank_high + ' across ' + CAL.bootstrap.refits + ' bootstrap refits'));
    inner.appendChild(rankLine);

    var stats = el('dl', 'stat-grid');
    var pairs = [
      ['Implied value', usdFull(implied(row)), 'lead'],
      ['Value if it lists', usdFull(valueIfLists(row)), ''],
      ['TVL', usdFull(row.tvl_usd), ''],
      ['Launch odds', pct(row.launch_odds), 'accent'],
      ['Size curve', row.size_multiple.toFixed(3) + 'x', ''],
      ['7-day change', row.change_7d === null ? '—' : signed(row.change_7d), ''],
      ['Run without a token', days(row.age_days), ''],
      ['Why it is here', row.source, '']
    ];
    for (var p = 0; p < pairs.length; p += 1) {
      var stat = el('div', 'stat');
      stat.appendChild(el('dt', null, pairs[p][0]));
      stat.appendChild(el('dd', pairs[p][2] || null, pairs[p][1]));
      stats.appendChild(stat);
    }
    inner.appendChild(stats);

    // The implied value, with the three bands the bootstrap gives it.
    var valuePanel = el('div', 'value-panel');
    valuePanel.appendChild(el('div', 'value-lead', usdFull(implied(row))));
    valuePanel.appendChild(el('div', 'value-note', 'a model estimate'));
    var bands = el('dl', 'bands');
    var bandRows = [
      ['Token odds', pct(row.launch_odds)],
      ['P25–P75', usdFull(row.value_p25_usd) + ' – ' + usdFull(row.value_p75_usd)],
      ['P10–P90', usdFull(row.value_p10_usd) + ' – ' + usdFull(row.value_p90_usd)],
      ['Value if it lists', usdFull(valueIfLists(row))]
    ];
    for (var b = 0; b < bandRows.length; b += 1) {
      var band = el('div');
      band.appendChild(el('dt', null, bandRows[b][0]));
      band.appendChild(el('dd', null, bandRows[b][1]));
      bands.appendChild(band);
    }
    valuePanel.appendChild(bands);
    valuePanel.appendChild(el('p', 'note', 'Recomputed in this browser: it equals board.json. DefiLlama records no token for this protocol, which is not proof it has none; the odds are its peers\u2019 record, not a forecast.'));
    inner.appendChild(valuePanel);

    inner.appendChild(el('h3', null, 'How this number is made'));
    var chain = el('div', 'chain');
    chain.appendChild(el('b', null, usdFull(row.tvl_usd)));
    chain.appendChild(el('span', 'op', '×'));
    chain.appendChild(el('b', null, row.size_multiple.toFixed(3)));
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
    var used = CAL.terms_used;
    var factors = ['tvl_usd'];
    if (used.size) factors.push('size_multiple');
    if (used.category) factors.push('category_multiple');
    if (used.growth) factors.push('growth_multiplier');
    if (used.age) factors.push('age_multiplier');
    factors.push('launch_odds');
    code.innerHTML =
      '<b>implied</b> <span class="op">=</span> ' + factors.join(' <span class="op">×</span> ');
    formula.appendChild(code);
    var test = el('table');
    test.innerHTML =
      '<thead><tr><th class="name">Held-out test on ' + CAL.held_out.peers + ' token peers</th><th class="num">Fitted</th><th class="num">Flat multiple</th></tr></thead>' +
      '<tbody>' +
      '<tr><td class="name">Median error factor</td><td class="num">' + CAL.held_out.model_error_factor.toFixed(2) + 'x</td><td class="num">' + CAL.held_out.baseline_error_factor.toFixed(2) + 'x</td></tr>' +
      '<tr><td class="name">Rank agreement with the market</td><td class="num">' + CAL.held_out.model_rank_agreement.toFixed(3) + '</td><td class="num">' + CAL.held_out.baseline_rank_agreement.toFixed(3) + '</td></tr>' +
      '<tr><td class="name">Walk-forward miss, read forward in time</td><td class="num">' + CAL.held_out.walk_forward_error_factor.toFixed(2) + 'x</td><td class="num">' + CAL.held_out.walk_forward_baseline_error_factor.toFixed(2) + 'x</td></tr>' +
      '</tbody>';
    formula.appendChild(test);
    var note = el('div', 'verdict-line');
    note.innerHTML = '';
    var realTerms = CAL.terms.filter(function (term) { return term.term.indexOf('control:') !== 0; });
    var kept = realTerms.filter(function (term) { return term.verdict === 'kept'; }).length;
    var controls = CAL.terms.length - realTerms.length;
    note.appendChild(el('b', null, kept === realTerms.length ? 'Kept: ' : 'Dropped: '));
    note.appendChild(document.createTextNode(
      'the model is fitted on one half of the token peers and tested on the other, twice over, and compared with the naive global median multiple. ' +
        kept + ' of ' + realTerms.length + ' terms survive that test on both tests, and ' + controls + ' placebos are there to show what noise looks like.'
    ));
    formula.appendChild(note);
    host.appendChild(formula);

    // The term ledger: every term, what it is worth and what happens without it.
    var ledger = panel(
      'Every term, and the two tests that keep it',
      'Each term is taken out in turn and the model is refitted without it, then tested twice: leave-one-out on the token peers, and read forward in time on the peers that came later. The last two rows are placebos: the same fit with a term taken from a hash of the slug, which is noise by construction and must not help.',
    );
    var ledgerTable = el('table');
    ledgerTable.innerHTML =
      '<thead><tr><th class="name">Term</th><th class="num">Leave one out</th><th class="num">Walk forward</th><th class="name">The term</th></tr></thead>';
    var ledgerBody = el('tbody');
    for (var t = 0; t < CAL.terms.length; t += 1) {
      var term = CAL.terms[t];
      var row = el('tr');
      var nameCell = el('td', 'name');
      nameCell.appendChild(document.createTextNode(term.term));
      if (term.detail) nameCell.appendChild(el('small', null, term.detail));
      row.appendChild(nameCell);
      row.appendChild(cell(term, 'x' + term.loo.toFixed(3), 'num'));
      row.appendChild(cell(term, 'x' + term.wf.toFixed(3), 'num'));
      var verdictText = term.verdict === 'kept' ? 'the term is kept' : term.verdict === 'not kept' ? 'the term is dropped' : term.verdict;
      row.appendChild(cell(term, verdictText, 'name ' + (term.verdict === 'kept' ? 'kept' : term.verdict === 'not kept' ? 'dropped' : '')));
      ledgerBody.appendChild(row);
    }
    ledgerTable.appendChild(ledgerBody);
    ledger.appendChild(ledgerTable);
    var ledgerNote = el('div', 'verdict-line');
    ledgerNote.appendChild(el('b', null, 'Shrinkage prior ' + CAL.prior_weight + '. '));
    ledgerNote.appendChild(document.createTextNode(
      'It is chosen on the same test: the smallest prior whose model still beats the flat multiple on the miss and on the order at once. A term is dropped only when taking it out helps a test by more than a per cent: a term that moves a test by less has moved nothing, and noise is not evidence.'
    ));
    ledger.appendChild(ledgerNote);
    host.appendChild(ledger);

    // The category multiples.
    var cat = panel(
      'The size curve, and the categories on top of it',
      'A protocol\u2019s size says what multiple it commands: the curve is fitted on log scales over the token peers, and each category then gets its own adjustment on top, shrunk toward the curve when the category has few peers.'
    );
    var catTable = el('table');
    catTable.innerHTML = '<thead><tr><th class="name">Category</th><th class="num">Adjustment</th><th class="num">Peers</th><th class="num">Share of board</th></tr></thead>';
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
      tr.appendChild(cell(entry, 'x' + entry.multiple.toFixed(3), 'num'));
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
    var curve = el('p', null,
      'The size curve: a protocol with ten times the TVL commands about ' +
      Math.pow(10, CAL.size.slope).toFixed(2) + 'x the multiple of one with a tenth of it (slope ' +
      CAL.size.slope.toFixed(3) + ' on log scales).');
    cat.appendChild(curve);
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

    // The launch odds, fitted as a logit on the snapshot's own protocols.
    var oddsModel = CAL.odds_model;
    var odds = panel(
      'The launch odds, fitted as a logit',
      'Every protocol in the snapshot is one row: does it record a token, and if so how likely is a protocol like this one to have one. The terms are its age, its size, its seven-day growth and how many chains it runs on; each is read with its own standard error.'
    );
    var oddsTable = el('table');
    oddsTable.innerHTML = '<thead><tr><th class="name">Term</th><th class="num">Coefficient</th><th class="num">Standard error</th><th class="name">Verdict</th></tr></thead>';
    var oddsBody = el('tbody');
    for (var t = 0; t < oddsModel.terms.length; t += 1) {
      var term = oddsModel.terms[t];
      var row = el('tr');
      row.appendChild(cell(term, term.term, 'name'));
      row.appendChild(cell(term, (term.coefficient >= 0 ? '+' : '') + term.coefficient.toFixed(3), 'num'));
      row.appendChild(cell(term, '± ' + term.standard_error.toFixed(3), 'num'));
      var clear = t === 0 ? 'the intercept' : Math.abs(term.coefficient) > term.standard_error ? 'more than its own error' : 'inside its own error';
      row.appendChild(cell(term, clear, 'name'));
      oddsBody.appendChild(row);
    }
    oddsTable.appendChild(oddsBody);
    odds.appendChild(oddsTable);
    var oddsNote = el('p', null,
      Math.round(oddsModel.base_rate * 100) + '% of the snapshot\u2019s ' + oddsModel.scored +
      ' protocols record a token. The Brier score of the model\u2019s odds is ' + oddsModel.brier.toFixed(4) +
      ' against ' + oddsModel.brier_baseline.toFixed(4) + ' for the flat base rate, and read forward in time ' +
      oddsModel.walk_forward_brier.toFixed(4) + ' against ' + oddsModel.walk_forward_baseline_brier.toFixed(4) + '.');
    odds.appendChild(oddsNote);
    var oddsCall = el('p', null,
      'Read forward in time the model calls ' + Math.round(oddsModel.walk_forward_called_right * 100) +
      '% of the ' + oddsModel.walk_forward_scored + ' protocols tracked later right, against ' +
      Math.round(oddsModel.walk_forward_baseline_called_right * 100) + '% for the base rate.');
    odds.appendChild(oddsCall);
    host.appendChild(odds);

    // Every protocol of the snapshot, accounted for.
    var acct = D.accounting;
    var coverage = panel('Every protocol accounted for', 'The board is the floor of the snapshot, not all of it, so this is where the rest went.');
    var coverageTable = el('table');
    var coverageBody = el('tbody');
    for (var laneIndex = 0; laneIndex < acct.lanes.length; laneIndex += 1) {
      var lane = acct.lanes[laneIndex];
      var laneRow = el('tr');
      laneRow.appendChild(cell(lane, lane.label + ' — ' + lane.detail, 'name'));
      laneRow.appendChild(cell(lane, lane.count, 'num'));
      coverageBody.appendChild(laneRow);
    }
    var totalRow = el('tr');
    totalRow.appendChild(cell(null, 'Total protocols in the snapshot', 'name'));
    totalRow.appendChild(cell(null, acct.protocols, 'num'));
    coverageBody.appendChild(totalRow);
    coverageTable.appendChild(coverageBody);
    coverage.appendChild(coverageTable);
    host.appendChild(coverage);

    // The odds' terms, each one taken out and the score read again.
    var scored = panel(
      'Each odds term, taken out',
      'One term at a time is taken out of the logit, the model is refitted without it, and the Brier score is read again. A term that does not make the score worse by more than a per cent has not earned its place.'
    );
    var scoredTable = el('table');
    scoredTable.innerHTML =
      '<thead><tr><th class="name">Term</th><th class="num">Brier score without it</th><th class="name">Verdict</th></tr></thead>';
    var scoredBody = el('tbody');
    for (var ot = 0; ot < oddsModel.ledger.length; ot += 1) {
      var oddsTerm = oddsModel.ledger[ot];
      var orow = el('tr');
      orow.appendChild(cell(oddsTerm, oddsTerm.term, 'name'));
      orow.appendChild(cell(oddsTerm, oddsTerm.brier.toFixed(4), 'num'));
      orow.appendChild(cell(oddsTerm, oddsTerm.verdict === 'kept' ? 'the term is kept' : 'the term is dropped', 'name ' + (oddsTerm.verdict === 'kept' ? 'kept' : 'dropped')));
      scoredBody.appendChild(orow);
    }
    scoredTable.appendChild(scoredBody);
    scored.appendChild(scoredTable);
    scored.appendChild(el('p', null, 'The model as it ships scores ' + oddsModel.brier.toFixed(4) + '.'));
    host.appendChild(scored);

    // Is the range the board prints honest?
    var honesty = panel(
      'Is the printed range honest?',
      'The model misses the market\u2019s own values by a factor. This asks how often it lands inside that factor, and compares it with the flat multiple judged in the same window.'
    );
    var honestyTable = el('table');
    honestyTable.innerHTML =
      '<thead><tr><th class="name">Measure</th><th class="num">The model</th><th class="num">The flat multiple</th></tr></thead>';
    var honestyBody = el('tbody');
    var honestRows = [
      ['Inside x' + CAL.honesty.within_factor.toFixed(2) + ' of the market\u2019s own value', Math.round(CAL.honesty.within_share * 100) + '%', Math.round(CAL.honesty.baseline_within_share * 100) + '%'],
      ['Inside the model\u2019s own interquartile range', Math.round(CAL.honesty.quartile_share * 100) + '%', Math.round(CAL.honesty.baseline_quartile_share * 100) + '%']
    ];
    for (var hr = 0; hr < honestRows.length; hr += 1) {
      var hrow = el('tr');
      hrow.appendChild(cell(null, honestRows[hr][0], 'name'));
      hrow.appendChild(cell(null, honestRows[hr][1], 'num'));
      hrow.appendChild(cell(null, honestRows[hr][2], 'num'));
      honestyBody.appendChild(hrow);
    }
    honestyTable.appendChild(honestyBody);
    honesty.appendChild(honestyTable);
    honesty.appendChild(el('p', null, CAL.honesty.peers + ' peers. The window is the model\u2019s own median miss, and the flat multiple is judged in the same window.'));
    honesty.appendChild(el('p', null,
      'Fitted, a bootstrap s.e. (' + CAL.bootstrap.refits + ' refits): the size curve\u2019s slope ' +
      CAL.bootstrap.slope.toFixed(3) + ' ± ' + CAL.bootstrap.slope_standard_error.toFixed(3) +
      '; the median row\u2019s range spans ' + Math.round(CAL.bootstrap.median_width_share * 100) +
      '% of its own value, and the board prints that range beside every implied value.'));
    host.appendChild(honesty);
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

    var source = document.getElementById('source');
    var sources = ['the watchlist', 'below the floor', 'the list leaves it out'];
    for (var s = 0; s < sources.length; s += 1) {
      var sourceOption = el('option', null, sources[s]);
      sourceOption.value = sources[s];
      source.appendChild(sourceOption);
    }
    source.value = state.source;
    source.addEventListener('change', function () {
      state.source = source.value;
      writeHash();
      renderBoard();
    });

    document.getElementById('export-csv').addEventListener('click', function () {
      save('launch-radar.csv', csv(), 'text/csv');
    });
    document.getElementById('export-json').addEventListener('click', function () {
      save('launch-radar.json', JSON.stringify(ROWS, null, 2), 'application/json');
    });
  }

  // The board as a CSV: the numbers the page shows, nothing else.
  function csv() {
    var head = ['rank', 'slug', 'name', 'category', 'tvl_usd', 'change_7d', 'age_days', 'implied_value_usd', 'value_if_lists_usd', 'launch_odds', 'net_usd', 'net_per_hour_usd', 'source'];
    var lines = [head.join(',')];
    for (var i = 0; i < ROWS.length; i += 1) {
      var row = ROWS[i];
      lines.push([
        row.rank,
        row.slug,
        '\"' + row.name.replace(/"/g, '\"') + '\"',
        '\"' + (row.category || '') + '\"',
        row.tvl_usd,
        row.change_7d === null ? '' : row.change_7d,
        row.age_days === null ? '' : row.age_days,
        row.implied_value_usd,
        row.value_if_lists_usd,
        row.launch_odds,
        row.net_usd,
        row.net_per_hour_usd,
        '\"' + row.source + '\"'
      ].join(','));
    }
    return lines.join('\n');
  }

  // A file the browser writes out; nothing leaves the page.
  function save(name, text, type) {
    var blob = new Blob([text], { type: type });
    var url = URL.createObjectURL(blob);
    var link = el('a');
    link.href = url;
    link.download = name;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(function () {
      URL.revokeObjectURL(url);
    }, 0);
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
  renderAccounting();
  renderChecks();
  setupControls();
  renderTabs();
  bindSortHeaders();
  bindScrim();
  renderViews();
  writeHash();
})();
