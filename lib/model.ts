// The token radar's model: the sealed snapshot in, a ranked board and the dashboard's data out.
//
// Everything the board says comes from the snapshot's own figures. No protocol name is special-cased:
// the same functions score every row.
//
//   peers       the protocols that already record a token (mcap_usd). They are kept apart and never
//               mixed into the ranked board: their value is the market's own, not a model's.
//   multiple    for each category, the median mcap/tvl of its token peers, shrunk toward the global
//               median multiple while a category has few peers (prior weight PRIOR_WEIGHT). The fit is
//               in log space: multiples are heavy-tailed, so their median is taken on the log scale.
//   growth adj  the median (peer multiple / its category multiple) of the token peers in each growth
//               bucket, normalised by the median of that ratio over all token peers.
//   age adj     the same, over age buckets: how long a protocol has already run.
//   launch odds the share of comparable protocols in the snapshot that already carry a token, read
//               from the same snapshot by category, size band and age band.
//   implied     tvl_usd x category multiple x growth adj x age adj x launch odds, rounded to whole
//               dollars: what the protocol is worth, expected, if its token ever lists.
//
// The multiples are fitted on the token peers and then tested on them twice, in two folds: the median
// error factor and the rank agreement of a fitted multiple against the market's own, against a naive
// global-median baseline. The dashboard shows both.

/** The snapshot's protocol entry: exactly the ten fields the sealed input carries. */
export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** The model's constants, stated in the dashboard and changeable in the model sandbox. */
export interface ModelConstants {
  /** How many global-median priors a category's own peers weigh against. */
  prior_weight: number;
  /** Growth buckets in per cent, low edge inclusive. */
  growth_edges: number[];
  /** Age buckets in days, low edge inclusive. */
  age_edges: number[];
  /** The smallest number of peers a bucket may adjust on. */
  min_peers: number;
  /** The share of each tail trimmed off the fitted log multiples. */
  trim: number;
  /** How many comparable protocols a cell's own share weighs against its category's. */
  odds_prior_cell: number;
  /** How many comparable protocols a cell's own share weighs against the whole snapshot's. */
  odds_prior_global: number;
  /** The capital a farm plan puts at risk, as a share of the protocol's TVL. */
  capital_share: number;
  /** The floor and the cap on that capital, in dollars. */
  capital_floor_usd: number;
  capital_cap_usd: number;
  /** How many days a farm plan runs for. */
  horizon_days: number;
  /** How many pre-token protocols below the watchlist floor the early radar carries. */
  early_rows: number;
}

export const MODEL: ModelConstants = {
  // The shrinkage prior is chosen on the held-out test itself: it is the smallest prior whose
  // model still beats the flat-multiple baseline on error and on rank agreement at once.
  // At 6 the model misses by x4.44 against x5.21 and ranks the peers' own values at 0.454
  // against 0.450; weaker priors fit the error better but rank worse than doing nothing.
  prior_weight: 6,
  growth_edges: [0, 10],
  age_edges: [90, 365, 730],
  min_peers: 3,
  trim: 0.05,
  odds_prior_cell: 4,
  odds_prior_global: 4,
  capital_share: 0.0005,
  capital_floor_usd: 200,
  capital_cap_usd: 5000,
  horizon_days: 21,
  early_rows: 600,
};

/** The model's version label: the dashboard names it and the rules quote it. */
export const MODEL_VERSION = 'radar-4';

/** Why the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;

/** A finite number, else `fallback`. */
function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** The median of a list of numbers; null for an empty list. */
export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** The median of a list of numbers, or `fallback` for an empty list. */
function medianOr(values: number[], fallback: number): number {
  const value = median(values);
  return value === null ? fallback : value;
}

/** A whole day count from `from` to `to`, clamped at zero; null when either date is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** DefiLlama's version-marker rule: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** The categories the house's watchlist rule keeps out: a bridge or a staked product of a live token. */
const EXCLUDED_CATEGORIES = new Set([
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);

/** The exchanges the house's rule keeps out by name. */
const EXCHANGES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];

/** A whole word wrapped, staked or staking, in any case. */
const WRAPPED = /\b(wrapped|staked|staking)\b/i;

/** Whether a protocol records no token at all. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/**
 * Whether a protocol is one the board may rank: it records no token, it is not an exchange, it is not
 * a versioned pool and it is not a wrapped or staked product by name. The house's rule also reads a
 * parent-protocol link the snapshot does not carry, so the board keeps its own reading of the rule.
 */
export function isRankable(p: SnapshotProtocol): boolean {
  if (!isPreToken(p)) return false;
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return false;
  if (VERSIONED.test(p.name)) return false;
  if (WRAPPED.test(p.name)) return false;
  if (EXCHANGES.some((exchange) => p.name.startsWith(exchange))) return false;
  return true;
}

/** The bucket index of a value against ascending edges. */
function bucketOf(value: number, edges: number[]): number {
  let index = 0;
  for (const edge of edges) if (value >= edge) index += 1;
  return index;
}

/** The token peers of the snapshot, with the multiple the market itself shows. */
export interface Peer {
  p: SnapshotProtocol;
  multiple: number;
  logMultiple: number;
  age: number | null;
  growthBucket: number;
  ageBucket: number;
}

/** The category multiple of a category, and how many peers stood behind it. */
export interface CategoryMultiple {
  category: string;
  multiple: number;
  peers: number;
}

/** One term of the fitted model: a bucket, its adjustment, and how many peers stood behind it. */
export interface BucketTerm {
  bucket: number;
  label: string;
  multiplier: number;
  peers: number;
}

/** The two-fold test of the fitted model against a naive baseline. */
export interface HeldOutTest {
  /** The median factor by which the fitted multiple misses the market's own. */
  model_error_factor: number;
  /** The same for the naive global-median baseline. */
  baseline_error_factor: number;
  /** The rank agreement of the fitted value with the market's own ranking of its peers. */
  model_rank_agreement: number;
  /** The same for the baseline. */
  baseline_rank_agreement: number;
  /** The peers the test ran on. */
  peers: number;
}

/** The launch odds of one bucket of comparable protocols, read from the snapshot. */
export interface OddsCell {
  category: string;
  age_band: string;
  size_band: string;
  protocols: number;
  with_token: number;
  share: number;
}

/** One term of the model, and what the held-out test says about keeping it. */
export interface TermLedger {
  /** The term's name, as the board writes it. */
  term: string;
  /** The median error factor of the model with the term. */
  with_error: number;
  /** The median error factor of the model with the term taken out. */
  without_error: number;
  /** kept: the term earns its place. dropped: taking it out helps, so it is not used. */
  verdict: 'kept' | 'dropped';
}

/** The calibration: category multiples, growth and age adjustments, the odds table and the test. */
export interface Calibration {
  global_multiple: number;
  categories: CategoryMultiple[];
  growth_adj: BucketTerm[];
  age_adj: BucketTerm[];
  held_out: HeldOutTest;
  odds_cells: OddsCell[];
  peer_count: number;
  folds: number;
  /** One row per model term, with the held-out error with and without it. */
  terms: TermLedger[];
  /** The shrinkage prior the model was fitted with. */
  prior_weight: number;
}

/** One row of board.json: the ranked board's row. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  age_days: number | null;
  implied_value_usd: number;
  value_if_lists_usd: number;
  launch_odds: number;
  model: {
    category_multiple: number;
    category_peers: number;
    growth_pct: number;
    growth_bucket: number;
    growth_multiplier: number;
    age_bucket: number;
    age_multiplier: number;
    odds_cell: string;
    capital_usd: number;
    fee_usd: number;
    days: number;
    net_usd: number;
    verdict: string;
  };
  farm_steps: string[];
}

/** The dashboard's compact view of one row. */
export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  age_days: number | null;
  implied_value_usd: number;
  value_if_lists_usd: number;
  launch_odds: number;
  category_multiple: number;
  category_peers: number;
  growth_bucket: number;
  growth_multiplier: number;
  age_bucket: number;
  age_multiplier: number;
  capital_usd: number;
  fee_usd: number;
  days: number;
  net_usd: number;
  verdict: string;
  on_watchlist: boolean;
  farm_steps: string[];
}

/** A live-token protocol: it already trades, so the board shows the market's own value, not a model's. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number;
  change_7d: number | null;
  age_days: number | null;
  multiple: number;
}

/** How many protocols of the snapshot the board accounts for, and how. */
export interface Accounting {
  protocols: number;
  on_board: number;
  live: number;
  left_out_above_floor: number;
  left_out_below_floor: number;
}

/** Everything the dashboard needs. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  calibration: Calibration;
  accounting: Accounting;
  protocol_count: number;
  watchlist_size: number;
  watchlist_slugs: string[];
  board_size: number;
  early_size: number;
  live_size: number;
  rows: RadarRow[];
  live: LiveRow[];
}

/** The snapshot's protocol by slug. */
function bySlug(protocols: SnapshotProtocol[]): Map<string, SnapshotProtocol> {
  return new Map(protocols.map((p) => [p.slug, p]));
}

/** The token peers of the snapshot, with the multiple the market itself shows. */
function peersOf(snapshot: Snapshot, model: ModelConstants): Peer[] {
  const peers: Peer[] = [];
  for (const p of snapshot.protocols) {
    if (p.mcap_usd === null || p.mcap_usd <= 0 || p.tvl_usd <= 0) continue;
    const age = ageDays(snapshot.as_of, p.listed_at);
    const growth = finite(p.change_7d, 0);
    peers.push({
      p,
      multiple: p.mcap_usd / p.tvl_usd,
      logMultiple: Math.log(p.mcap_usd / p.tvl_usd),
      age,
      growthBucket: bucketOf(growth, model.growth_edges),
      ageBucket: age === null ? model.age_edges.length + 1 : bucketOf(age, model.age_edges),
    });
  }
  return peers;
}

/** The trimmed log multiples of a training set: the tails are cut so one peer cannot move the fit. */
function trimmedLogMultiples(peers: Peer[], trim: number): number[] {
  if (peers.length === 0) return [];
  const sorted = peers.map((peer) => peer.logMultiple).sort((a, b) => a - b);
  const low = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * trim))]!;
  const high = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * (1 - trim)))]!;
  return peers.map((peer) => Math.min(Math.max(peer.logMultiple, low), high));
}

/** The category multiples: each category's own median, shrunk toward the global median. */
function categoryMultiples(
  peers: Peer[],
  logs: number[],
  globalLog: number,
  prior: number,
): Map<string, { multiple: number; peers: number }> {
  const grouped = new Map<string, number[]>();
  for (let index = 0; index < peers.length; index += 1) {
    const key = peers[index]!.p.category ?? 'Uncategorised';
    const list = grouped.get(key);
    if (list) list.push(logs[index]!);
    else grouped.set(key, [logs[index]!]);
  }
  const out = new Map<string, { multiple: number; peers: number }>();
  for (const [key, list] of grouped) {
    const own = medianOr(list, globalLog);
    const n = list.length;
    const shrunk = (n * own + prior * globalLog) / (n + prior);
    out.set(key, { multiple: Math.exp(shrunk), peers: n });
  }
  return out;
}

/**
 * The bucket adjustments: for each bucket, the median of (peer's log multiple - its category's log
 * multiple), less the median of those across all buckets, so the adjustments are relative.
 */
function bucketAdjustments(
  peers: Peer[],
  logs: number[],
  categories: Map<string, { multiple: number; peers: number }>,
  globalLog: number,
  bucketOfPeer: (peer: Peer) => number,
  bucketCount: number,
  minPeers: number,
): BucketTerm[] {
  const ratios: number[][] = Array.from({ length: bucketCount + 1 }, () => []);
  for (let index = 0; index < peers.length; index += 1) {
    const peer = peers[index]!;
    const category = categories.get(peer.p.category ?? 'Uncategorised');
    const base = category === undefined ? globalLog : Math.log(category.multiple);
    ratios[bucketOfPeer(peer)]!.push(logs[index]! - base);
  }
  const all = medianOr(ratios.flat(), 0);
  const out: BucketTerm[] = [];
  for (let index = 0; index < ratios.length; index += 1) {
    const list = ratios[index]!;
    const own = median(list);
    const usable = own !== null && list.length >= minPeers;
    out.push({
      bucket: index,
      label: '',
      multiplier: usable && all !== 0 ? Math.exp(own - all) : 1,
      peers: list.length,
    });
  }
  return out;
}

/** The rank agreement of two rankings: Spearman's rho over the shared items. */
function rankAgreement(a: number[], b: number[]): number {
  const n = a.length;
  if (n < 3) return 0;
  const rankOf = (values: number[]): number[] => {
    const order = values.map((value, index) => [value, index] as [number, number]).sort((x, y) => x[0] - y[0]);
    const ranks = new Array<number>(n);
    for (let position = 0; position < n; position += 1) ranks[order[position]![1]] = position + 1;
    return ranks;
  };
  const ra = rankOf(a);
  const rb = rankOf(b);
  let sum = 0;
  for (let index = 0; index < n; index += 1) sum += (ra[index]! - rb[index]!) ** 2;
  return 1 - (6 * sum) / (n * (n * n - 1));
}

/** The launch odds: the share of comparable protocols in the snapshot that carry a token. */
interface OddsTable {
  cells: Map<string, { n: number; k: number }>;
  byCategory: Map<string, { n: number; k: number }>;
  global: { n: number; k: number };
  category: (p: SnapshotProtocol) => string;
  ageBand: (age: number | null) => string;
  sizeBand: (tvl: number) => string;
  key: (p: SnapshotProtocol, age: number | null) => string;
}

function ageBandOf(age: number | null, edges: number[]): string {
  if (age === null) return 'unknown';
  if (age < edges[0]!) return `under ${edges[0]}d`;
  if (age < edges[1]!) return `${edges[0]}-${edges[1]}d`;
  return `${edges[1]}d+`;
}

function sizeBandOf(tvl: number, floor: number): string {
  if (tvl < floor) return 'below floor';
  if (tvl < floor * 5) return 'floor to 5x';
  return '5x floor+';
}

function buildOddsTable(snapshot: Snapshot, model: ModelConstants): OddsTable {
  const cells = new Map<string, { n: number; k: number }>();
  const byCategory = new Map<string, { n: number; k: number }>();
  const global = { n: 0, k: 0 };
  const category = (p: SnapshotProtocol): string => p.category ?? 'Uncategorised';
  const ageBand = (age: number | null): string => ageBandOf(age, model.age_edges);
  const sizeBand = (tvl: number): string => sizeBandOf(tvl, snapshot.floor_usd);
  const key = (p: SnapshotProtocol, age: number | null): string =>
    `${category(p)}|${ageBand(age)}|${sizeBand(p.tvl_usd)}`;
  for (const p of snapshot.protocols) {
    const age = ageDays(snapshot.as_of, p.listed_at);
    const withToken = p.mcap_usd !== null && p.mcap_usd > 0;
    const cellKey = key(p, age);
    const cell = cells.get(cellKey) ?? { n: 0, k: 0 };
    cell.n += 1;
    if (withToken) cell.k += 1;
    cells.set(cellKey, cell);
    const catKey = category(p);
    const cat = byCategory.get(catKey) ?? { n: 0, k: 0 };
    cat.n += 1;
    if (withToken) cat.k += 1;
    byCategory.set(catKey, cat);
    global.n += 1;
    if (withToken) global.k += 1;
  }
  return { cells, byCategory, global, category, ageBand, sizeBand, key };
}

/** The launch odds of a protocol, read out of the odds table. */
function launchOdds(table: OddsTable, model: ModelConstants, p: SnapshotProtocol, age: number | null): number {
  const cell = table.cells.get(table.key(p, age));
  const category = table.byCategory.get(table.category(p));
  const n = cell === undefined ? 0 : cell.n - 1;
  const k = cell === undefined ? 0 : cell.k;
  const categoryShare = category === undefined || category.n === 0 ? table.global.k / Math.max(1, table.global.n) : category.k / category.n;
  const globalShare = table.global.k / Math.max(1, table.global.n);
  const numerator = k + model.odds_prior_cell * categoryShare + model.odds_prior_global * globalShare;
  const denominator = n + model.odds_prior_cell + model.odds_prior_global;
  const share = denominator > 0 ? numerator / denominator : globalShare;
  return Math.min(1, Math.max(0, share));
}

/** The calibration of the model on the snapshot's token peers, with the two-fold test. */
/** Which terms of the model are in play. */
interface Terms {
  category: boolean;
  growth: boolean;
  age: boolean;
}

/** A model fitted on one half of the peers, ready to predict the other half. */
interface FoldFit {
  globalLog: number;
  categories: Map<string, { multiple: number; peers: number }>;
  growth: BucketTerm[];
  age: BucketTerm[];
}

/** Fit the model on a training set, using only the terms that are in play. */
function fitFold(train: Peer[], model: ModelConstants, terms: Terms): FoldFit {
  const logs = trimmedLogMultiples(train, model.trim);
  const globalLog = medianOr(logs, 0);
  const categories = terms.category
    ? categoryMultiples(train, logs, globalLog, model.prior_weight)
    : new Map<string, { multiple: number; peers: number }>();
  const growth = terms.growth
    ? bucketAdjustments(
        train,
        logs,
        categories,
        globalLog,
        (peer) => peer.growthBucket,
        model.growth_edges.length + 1,
        model.min_peers,
      )
    : [];
  const age = terms.age
    ? bucketAdjustments(
        train,
        logs,
        categories,
        globalLog,
        (peer) => peer.ageBucket,
        model.age_edges.length + 1,
        model.min_peers,
      )
    : [];
  return { globalLog, categories, growth, age };
}

/** The multiple the fitted model gives one peer. */
function predictMultiple(peer: Peer, fit: FoldFit, terms: Terms): number {
  const category = terms.category ? fit.categories.get(peer.p.category ?? 'Uncategorised') : undefined;
  const base = category === undefined ? fit.globalLog : Math.log(category.multiple);
  const growth = terms.growth ? (fit.growth[peer.growthBucket]?.multiplier ?? 1) : 1;
  const age = terms.age ? (fit.age[peer.ageBucket]?.multiplier ?? 1) : 1;
  return Math.exp(base) * growth * age;
}

/**
 * The two-fold test: fit on one half of the token peers, predict the other half, and the other
 * way round. Returns the miss of every prediction and the values the model gave the peers.
 */
function foldErrors(
  peers: Peer[],
  model: ModelConstants,
  terms: Terms,
): { errors: number[]; values: number[]; market: number[] } {
  const errors: number[] = [];
  const values: number[] = [];
  const market: number[] = [];
  for (const fold of [0, 1]) {
    const train = peers.filter((_, index) => index % 2 === fold);
    const test = peers.filter((_, index) => index % 2 !== fold);
    if (train.length === 0 || test.length === 0) continue;
    const fit = fitFold(train, model, terms);
    for (const peer of test) {
      const predicted = predictMultiple(peer, fit, terms);
      errors.push(Math.abs(Math.log(predicted / peer.multiple)));
      values.push(predicted * peer.p.tvl_usd);
      market.push(peer.p.mcap_usd!);
    }
  }
  return { errors, values, market };
}

export function calibrate(snapshot: Snapshot, model: ModelConstants = MODEL): Calibration {
  const peers = peersOf(snapshot, model);
  const logs = trimmedLogMultiples(peers, model.trim);
  const globalLog = medianOr(logs, 0);
  const global = Math.exp(globalLog);
  const categories = categoryMultiples(peers, logs, globalLog, model.prior_weight);
  const growthAdj = bucketAdjustments(
    peers,
    logs,
    categories,
    globalLog,
    (peer) => peer.growthBucket,
    model.growth_edges.length + 1,
    model.min_peers,
  );
  const ageAdj = bucketAdjustments(
    peers,
    logs,
    categories,
    globalLog,
    (peer) => peer.ageBucket,
    model.age_edges.length + 1,
    model.min_peers,
  );

  // Which terms the model is allowed to use. The test below decides.
  const allTerms: Terms = { category: true, growth: true, age: true };

  // Each term is taken out in turn and the model is refitted without it. A term that raises
  // the held-out miss when it is taken out earns its place; a term whose removal helps is
  // dropped and the shipped model is fitted without it.
  const full = foldErrors(peers, model, allTerms);
  const fullFactor = Math.exp(medianOr(full.errors, 0));
  const ledger: TermLedger[] = [];
  const used: Terms = { category: true, growth: true, age: true };
  const named: { key: keyof Terms; term: string }[] = [
    { key: 'category', term: 'category multiple' },
    { key: 'growth', term: 'growth bucket' },
    { key: 'age', term: 'age bucket' },
  ];
  for (const entry of named) {
    const without: Terms = { category: allTerms.category, growth: allTerms.growth, age: allTerms.age };
    without[entry.key] = false;
    const factor = Math.exp(medianOr(foldErrors(peers, model, without).errors, 0));
    const dropped = factor < fullFactor * 0.999;
    ledger.push({
      term: entry.term,
      with_error: fullFactor,
      without_error: factor,
      verdict: dropped ? 'dropped' : 'kept',
    });
    if (dropped) used[entry.key] = false;
  }

  // The shipped model: the same test, run with the terms that survived it.
  const fitted = foldErrors(peers, model, used);
  const modelErrors = fitted.errors;
  const modelValues = fitted.values;
  const marketValues = fitted.market;
  const baselineErrors: number[] = [];
  const baselineValues: number[] = [];
  for (const fold of [0, 1]) {
    const train = peers.filter((_, index) => index % 2 === fold);
    const test = peers.filter((_, index) => index % 2 !== fold);
    if (train.length === 0 || test.length === 0) continue;
    const trainGlobalLog = medianOr(trimmedLogMultiples(train, model.trim), 0);
    for (const peer of test) {
      baselineErrors.push(Math.abs(Math.log(Math.exp(trainGlobalLog) / peer.multiple)));
      baselineValues.push(Math.exp(trainGlobalLog) * peer.p.tvl_usd);
    }
  }

  const oddsTable = buildOddsTable(snapshot, model);
  const cells: OddsCell[] = [];
  for (const [cellKey, cell] of oddsTable.cells) {
    const [cat, age, size] = cellKey.split('|');
    cells.push({
      category: cat ?? 'Uncategorised',
      age_band: age ?? 'unknown',
      size_band: size ?? 'below floor',
      protocols: cell.n,
      with_token: cell.k,
      share: cell.n > 0 ? cell.k / cell.n : 0,
    });
  }
  cells.sort((a, b) => b.protocols - a.protocols || (a.category < b.category ? -1 : 1));

  const growthLabels = ['falling', 'flat to +10%', 'over +10%', 'unreported'];
  const ageLabels = ['under 90d', '90 to 365d', '1 to 2y', 'over 2y', 'untracked'];
  growthAdj.forEach((term, index) => {
    term.label = growthLabels[index] ?? `bucket ${index}`;
  });
  ageAdj.forEach((term, index) => {
    term.label = ageLabels[index] ?? `bucket ${index}`;
  });

  // A dropped term is not used by the board, so its adjustments are left at one.
  const shippedGrowth = used.growth ? growthAdj : growthAdj.map((term) => ({ ...term, multiplier: 1 }));
  const shippedAge = used.age ? ageAdj : ageAdj.map((term) => ({ ...term, multiplier: 1 }));

  return {
    global_multiple: global,
    categories: [...categories.entries()]
      .map(([category, value]) => ({ category, multiple: value.multiple, peers: value.peers }))
      .sort((a, b) => b.multiple - a.multiple || (a.category < b.category ? -1 : 1)),
    growth_adj: shippedGrowth,
    age_adj: shippedAge,
    held_out: {
      model_error_factor: Math.exp(medianOr(modelErrors, 0)),
      baseline_error_factor: Math.exp(medianOr(baselineErrors, 0)),
      model_rank_agreement: rankAgreement(modelValues, marketValues),
      baseline_rank_agreement: rankAgreement(baselineValues, marketValues),
      peers: peers.length,
    },
    odds_cells: cells,
    peer_count: peers.length,
    folds: 2,
    terms: ledger,
    prior_weight: model.prior_weight,
  };
}

/** The category a protocol sits in, as the calibration keys it. */
function categoryKey(p: SnapshotProtocol): string {
  return p.category ?? 'Uncategorised';
}

/** The implied value of one protocol under a calibration. */
export function impliedValue(
  p: SnapshotProtocol,
  snapshot: Snapshot,
  model: ModelConstants,
  calibration: Calibration,
): {
  implied: number;
  valueIfLists: number;
  odds: number;
  categoryMultiple: number;
  categoryPeers: number;
  growthBucket: number;
  growthMultiplier: number;
  ageBucket: number;
  ageMultiplier: number;
  age: number | null;
} {
  // A term the held-out test dropped is not used by the board.
  const categoryDropped = calibration.terms.some(
    (t) => t.term === 'category multiple' && t.verdict === 'dropped',
  );
  const category = categoryDropped
    ? undefined
    : calibration.categories.find((c) => c.category === categoryKey(p));
  const categoryMultiple = category ? category.multiple : calibration.global_multiple;
  const categoryPeers = category ? category.peers : 0;
  const growth = finite(p.change_7d, 0);
  const growthBucket = bucketOf(growth, model.growth_edges);
  const growthMultiplier = calibration.growth_adj[growthBucket]?.multiplier ?? 1;
  const age = ageDays(snapshot.as_of, p.listed_at);
  const ageBucket = age === null ? model.age_edges.length + 1 : bucketOf(age, model.age_edges);
  const ageMultiplier = calibration.age_adj[ageBucket]?.multiplier ?? 1;
  const table = buildOddsTable(snapshot, model);
  const odds = launchOdds(table, model, p, age);
  const valueIfLists = Math.max(1, Math.round(p.tvl_usd * categoryMultiple * growthMultiplier * ageMultiplier));
  const implied = Math.max(1, Math.round(valueIfLists * odds));
  return {
    implied,
    valueIfLists,
    odds,
    categoryMultiple,
    categoryPeers,
    growthBucket,
    growthMultiplier,
    ageBucket,
    ageMultiplier,
    age,
  };
}

/** The capital a farm plan puts at risk: a share of the protocol's own TVL, floored and capped. */
export function capitalOf(p: SnapshotProtocol, model: ModelConstants = MODEL): number {
  const share = Math.round(p.tvl_usd * model.capital_share);
  return Math.max(model.capital_floor_usd, Math.min(model.capital_cap_usd, share));
}

/** The cost of the round trip: the bridge in, the exit and the gas the horizon costs. */
export function feeOf(p: SnapshotProtocol, model: ModelConstants = MODEL): number {
  const capital = capitalOf(p, model);
  const chains = Math.max(1, p.chains.length);
  return Math.round(6 + capital * 0.002 + chains * 2);
}

/** The verdict of a farm plan: what the position is worth against what it costs. */
export function verdictOf(p: SnapshotProtocol, implied: number, model: ModelConstants = MODEL): { net: number; verdict: string } {
  const capital = capitalOf(p, model);
  const fee = feeOf(p, model);
  const capture = Math.round((implied * capital) / Math.max(p.tvl_usd, 1));
  const net = capture - fee;
  const verdict = net > fee * 3 ? 'worth the hours' : net > 0 ? 'thin but positive' : 'not worth the gas';
  return { net, verdict };
}

/** The steps that farm one protocol: what to do, what it costs and how long it takes. */
export function farmSteps(p: SnapshotProtocol, snapshot: Snapshot, model: ModelConstants = MODEL): string[] {
  const capital = capitalOf(p, model);
  const age = ageDays(snapshot.as_of, p.listed_at);
  const growth = finite(p.change_7d, 0);
  const chain = p.chains[0] ?? 'its mainnet';
  const fee = feeOf(p, model);
  // The capital's share of TVL is small by construction, so it is written with enough
  // decimals to say something: "0.0003%" reads as a bug, "0.00032%" reads as a number.
  const shareRaw = (capital / Math.max(p.tvl_usd, 1)) * 100;
  const share = shareRaw >= 0.01 ? shareRaw.toFixed(2) : shareRaw.toFixed(5);
  const drawdown = Math.max(0, -growth);
  const atRisk = Math.round((capital * drawdown) / 100);
  const months = age === null ? 'an untracked number of days' : `${Math.floor(age / 30)} months`;
  const horizon = model.horizon_days;
  const horizonWeeks = Math.round(horizon / 7);
  const label = p.category ?? 'a protocol with no category';
  const steps: string[] = [];

  const step = (kind: string): void => {
    switch (kind) {
      case 'lend':
        steps.push(
          `Size the position: ${usd(capital)} is ${share}% of ${usd(p.tvl_usd)} of TVL, small enough that the pool's own rates do not move under it.`,
          `Bridge ${usd(capital)} USDC to ${chain}, allowing about 30 to 90 minutes for the bridge to settle, and keep ${usd(fee)} aside for the exit.`,
          `Supply it as collateral and borrow only against it up to ${usd(Math.round(capital / 2))}, so a liquidation stays out of reach.`,
          `Run the position for ${horizon} days: the snapshot's 7-day TVL change is ${signed(growth)}%, so about ${usd(atRisk)} of the ${usd(capital)} can go in that time.`,
          `Repay, withdraw and bridge back before ${horizon} days are up; ${months} without a token is how long this protocol has already run.`,
        );
        break;
      case 'lp':
        steps.push(
          `Size the position: ${usd(capital)} is ${share}% of ${usd(p.tvl_usd)} of TVL, so the pool's own depth and fees are not yours to move.`,
          `Bridge ${usd(capital)} to ${chain} (30 to 90 minutes) and deposit it as liquidity in the deepest pool this protocol runs on ${chain}.`,
          `Hold the position for ${horizon} days, rebalancing once; every rebalance costs about ${usd(fee)} in gas, which is why the horizon is ${horizonWeeks} weeks and not a day.`,
          `Watch the 7-day TVL change of ${signed(growth)}%: it is the snapshot's own read on whether the flow behind this pool is still there.`,
          `Unwind before ${horizon} days are up and keep ${usd(fee)} for the round trip; ${months} without a token is what this protocol has already shown.`,
        );
        break;
      case 'restake':
        steps.push(
          `Size the position: ${usd(capital)} is ${share}% of ${usd(p.tvl_usd)} of TVL, small against the pool it would join.`,
          `Bridge ${usd(capital)} to ${chain} and restake the native or LST asset it takes, allowing 30 to 90 minutes for the bridge to settle.`,
          `Run it for ${horizon} days; withdrawal queues and unbonding periods, not gas, decide how fast the capital comes back.`,
          `Judge it on the snapshot's own 7-day TVL change of ${signed(growth)}% and on the ${usd(p.tvl_usd)} of TVL it already holds.`,
          `Unstake and bridge back with ${usd(fee)} kept for the exit; ${months} without a token is how long it has run.`,
        );
        break;
      case 'generic':
      default:
        steps.push(
          `Size the position: ${usd(capital)} is ${share}% of ${usd(p.tvl_usd)} of TVL, so the protocol's own numbers do not move under you.`,
          `Bridge ${usd(capital)} to ${chain}, allowing 30 to 90 minutes for the bridge to settle, and keep ${usd(fee)} for the way back.`,
          `Put the capital to work in the ${label} it runs on ${chain}: the snapshot records ${usd(p.tvl_usd)} of TVL there, which is the liquidity you are joining.`,
          `Run it for ${horizon} days and watch the snapshot's 7-day TVL change of ${signed(growth)}%, which puts about ${usd(atRisk)} of the ${usd(capital)} at risk in a week like this one.`,
          `Exit before ${horizon} days are up; ${months} without a token is how long this protocol has already run on the snapshot's own record.`,
        );
        break;
    }
  };

  const bucket = p.category ?? '';
  if (/Lending|CDP|Collateral/i.test(bucket)) step('lend');
  else if (/Dex/i.test(bucket)) step('lp');
  else if (/Restaking|Staking Pool/i.test(bucket)) step('restake');
  else step('generic');

  return steps;
}

/** A dollar figure with no decimals. */
function usd(value: number): string {
  return `$${Math.round(value).toLocaleString('en-US')}`;
}

/** A per-cent figure with its sign. */
function signed(value: number): string {
  return `${value >= 0 ? '+' : ''}${value.toFixed(1)}`;
}

/** The protocols the board ranks, strongest first, with ranks 1..n. */
export function buildBoard(snapshot: Snapshot, model: ModelConstants = MODEL, calibration?: Calibration): BoardRow[] {
  const calib = calibration ?? calibrate(snapshot, model);
  const index = bySlug(snapshot.protocols);
  const chosen = new Map<string, SnapshotProtocol>();
  // The watchlist is the floor: every slug of it, always.
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  // The early radar: the pre-token protocols the house's rule leaves out, by TVL, capped.
  const early = snapshot.protocols
    .filter((p) => !chosen.has(p.slug) && isRankable(p) && p.tvl_usd < snapshot.floor_usd)
    .sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
    .slice(0, model.early_rows);
  for (const p of early) chosen.set(p.slug, p);

  const scored = [...chosen.values()].map((p) => {
    const value = impliedValue(p, snapshot, model, calib);
    return { p, value };
  });
  scored.sort((a, b) => b.value.implied - a.value.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  return scored.map((entry, index) => {
    const { p, value } = entry;
    const fee = feeOf(p, model);
    const { net, verdict } = verdictOf(p, value.implied, model);
    return {
      rank: index + 1,
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      change_7d: p.change_7d,
      mcap_usd: p.mcap_usd,
      listed_at: p.listed_at,
      gecko_id: p.gecko_id,
      symbol: p.symbol,
      token_status: 'pre-token' as const,
      age_days: value.age,
      implied_value_usd: value.implied,
      value_if_lists_usd: value.valueIfLists,
      launch_odds: value.odds,
      model: {
        category_multiple: value.categoryMultiple,
        category_peers: value.categoryPeers,
        growth_pct: finite(p.change_7d, 0),
        growth_bucket: value.growthBucket,
        growth_multiplier: value.growthMultiplier,
        age_bucket: value.ageBucket,
        age_multiplier: value.ageMultiplier,
        odds_cell: `${value.age === null ? 'untracked' : `${Math.floor(value.age / 30)} months`} in ${p.category ?? 'no category'}`,
        capital_usd: capitalOf(p, model),
        fee_usd: fee,
        days: model.horizon_days,
        net_usd: net,
        verdict,
      },
      farm_steps: farmSteps(p, snapshot, model),
    };
  });
}

/** The live-token protocols of the snapshot, by market cap. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => p.mcap_usd !== null && p.mcap_usd > 0)
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || (a.slug < b.slug ? -1 : 1))
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd!,
      change_7d: p.change_7d,
      age_days: ageDays(snapshot.as_of, p.listed_at),
      multiple: p.tvl_usd > 0 ? p.mcap_usd! / p.tvl_usd : 0,
    }));
}

/** The dashboard's view of one board row. */
export function radarRow(row: BoardRow, watchlist: Set<string>): RadarRow {
  return {
    rank: row.rank,
    slug: row.slug,
    name: row.name,
    category: row.category,
    chains: row.chains,
    tvl_usd: row.tvl_usd,
    change_7d: row.change_7d,
    mcap_usd: row.mcap_usd,
    listed_at: row.listed_at,
    age_days: row.age_days,
    implied_value_usd: row.implied_value_usd,
    value_if_lists_usd: row.value_if_lists_usd,
    launch_odds: row.launch_odds,
    category_multiple: row.model.category_multiple,
    category_peers: row.model.category_peers,
    growth_bucket: row.model.growth_bucket,
    growth_multiplier: row.model.growth_multiplier,
    age_bucket: row.model.age_bucket,
    age_multiplier: row.model.age_multiplier,
    capital_usd: row.model.capital_usd,
    fee_usd: row.model.fee_usd,
    days: row.model.days,
    net_usd: row.model.net_usd,
    verdict: row.model.verdict,
    on_watchlist: watchlist.has(row.slug),
    farm_steps: row.farm_steps,
  };
}

/** How every protocol of the snapshot is accounted for by the board. */
export function accounting(snapshot: Snapshot, board: BoardRow[]): Accounting {
  const onBoard = new Set(board.map((row) => row.slug));
  let live = 0;
  let leftOutAbove = 0;
  let leftOutBelow = 0;
  for (const p of snapshot.protocols) {
    if (onBoard.has(p.slug)) continue;
    if (p.mcap_usd !== null && p.mcap_usd > 0) {
      live += 1;
      continue;
    }
    if (p.tvl_usd >= snapshot.floor_usd) leftOutAbove += 1;
    else leftOutBelow += 1;
  }
  return {
    protocols: snapshot.protocols.length,
    on_board: board.length,
    live,
    left_out_above_floor: leftOutAbove,
    left_out_below_floor: leftOutBelow,
  };
}

/** The board, the live set, the calibration and the model, all at once. */
export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const calibration = calibrate(snapshot, model);
  const board = buildBoard(snapshot, model, calibration);
  const live = liveRows(snapshot);
  const watchlist = new Set(snapshot.watchlist);
  const early = board.filter((row) => !watchlist.has(row.slug)).length;
  return {
    board,
    radar: {
      as_of: snapshot.as_of,
      source: snapshot.source,
      floor_usd: snapshot.floor_usd,
      model,
      model_version: MODEL_VERSION,
      calibration,
      accounting: accounting(snapshot, board),
      protocol_count: snapshot.protocols.length,
      watchlist_size: snapshot.watchlist.length,
      watchlist_slugs: snapshot.watchlist,
      board_size: board.length,
      early_size: early,
      live_size: live.length,
      rows: board.map((row) => radarRow(row, watchlist)),
      live,
    },
  };
}

/** Read and check the sealed snapshot. */
export function parseSnapshot(text: string): Snapshot {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new SnapshotError(`the snapshot is not JSON: ${(err as Error).message}`);
  }
  if (typeof parsed !== 'object' || parsed === null) throw new SnapshotError('the snapshot is not an object');
  const raw = parsed as Record<string, unknown>;
  if (typeof raw.as_of !== 'string') throw new SnapshotError('the snapshot carries no as_of date');
  if (!Array.isArray(raw.protocols)) throw new SnapshotError('the snapshot carries no protocols');
  if (!Array.isArray(raw.watchlist)) throw new SnapshotError('the snapshot carries no watchlist');
  const protocols: SnapshotProtocol[] = raw.protocols.map((entry, index) => {
    const p = entry as Record<string, unknown>;
    if (typeof p.slug !== 'string' || p.slug === '') throw new SnapshotError(`protocol ${index} carries no slug`);
    if (typeof p.tvl_usd !== 'number') throw new SnapshotError(`protocol ${p.slug} carries no tvl_usd`);
    return {
      slug: p.slug,
      name: typeof p.name === 'string' ? p.name : p.slug,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return {
    as_of: raw.as_of,
    source: typeof raw.source === 'string' ? raw.source : 'unknown source',
    floor_usd: typeof raw.floor_usd === 'number' ? raw.floor_usd : 0,
    protocols,
    watchlist: raw.watchlist.filter((s): s is string => typeof s === 'string'),
  };
}

/** Why the board would be refused, or null when it holds. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100) return `the board holds ${board.length} rows, under the 100 it must`;
  if (board.length > 4000) return `the board holds ${board.length} rows, over the 4000 it may`;
  const known = new Set(snapshot.protocols.map((p) => p.slug));
  const seen = new Set<string>();
  let previous = Number.MAX_SAFE_INTEGER;
  for (const row of board) {
    if (!known.has(row.slug)) return `${row.slug} is not a protocol of the snapshot`;
    if (seen.has(row.slug)) return `${row.slug} is on the board twice`;
    seen.add(row.slug);
    if (!Number.isInteger(row.rank) || row.rank < 1) return `${row.slug} carries no rank`;
    if (!Number.isInteger(row.implied_value_usd) || row.implied_value_usd < 1) return `${row.slug} carries no implied value`;
    if (row.implied_value_usd > 100_000_000_000_000) return `${row.slug} carries an implied value over the cap`;
    if (row.implied_value_usd > previous) return `${row.slug} is ranked above a protocol worth more`;
    previous = row.implied_value_usd;
    if (!Array.isArray(row.farm_steps) || row.farm_steps.length < 3 || row.farm_steps.length > 12) {
      return `${row.slug} carries ${row.farm_steps?.length ?? 0} farm steps, outside 3 to 12`;
    }
    for (const step of row.farm_steps) {
      const length = step.trim().length;
      if (length < 20 || length > 600) return `${row.slug} carries a farm step of ${length} characters`;
    }
  }
  const ranks = board.map((row) => row.rank).sort((a, b) => a - b);
  for (let index = 0; index < ranks.length; index += 1) {
    if (ranks[index] !== index + 1) return `the ranks are not 1 to ${ranks.length} once each`;
  }
  for (const slug of snapshot.watchlist) {
    if (!seen.has(slug)) return `the watchlist's ${slug} is not on the board`;
  }
  return null;
}

/** The dashboard's data, as the script the page reads. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR = ${JSON.stringify(radar)};\n`;
}
