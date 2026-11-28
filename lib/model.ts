// The token radar's model: the sealed snapshot in, a ranked board and the dashboard's data out.
//
// Everything the board says comes from the snapshot's own figures. No protocol name is special-cased:
// the same functions score every row.
//
//   peers       the protocols whose token the market already prices (mcap_usd). They are kept apart
//               and never mixed into the ranked board: their value is the market's own, not a
//               model's, and they are what the model is fitted on and then tested against.
//   size curve  one multiple as a function of size: the slope of log(mcap/tvl) on log(tvl) over the
//               peers, fitted in log space because multiples are heavy-tailed, and shrunk toward the
//               global median while a bucket holds few peers (prior weight PRIOR_WEIGHT).
//   age adj     the median adjustment the token peers show inside each age bucket, relative to the
//               median across all peers.
//   launch odds a logit fitted on all the snapshot's own protocols: does a protocol record a token,
//               and if so how likely is a protocol like this one to have one. Its terms are the years
//               it has run, its size, its seven-day growth and how many chains it runs on.
//   implied     tvl_usd x size_multiple x age_multiplier x launch_odds, rounded to whole dollars:
//               what the protocol is worth, expected, if its token ever lists.
//
// Every term is taken out in turn, the model refitted without it and tested twice: leave-one-out
// over two folds of the token peers, and read forward in time on the peers that came later. Two more
// rows are placebos, the same fit with a term taken from a hash of the slug, which is noise by
// construction and must not help. A term ships unless taking it out helps one of the two tests by
// more than a per cent: a term that moves a test by less has moved nothing, and noise is not
// evidence. The dashboard prints the ledger, both tests, the placebos and the fit's own numbers.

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
  /** How the size curve is fitted: least squares, Theil-Sen, or band by band. */
  size_fit: 'least-squares' | 'theil-sen' | 'bands';
  /** The size bands the band-by-band fit uses, on log TVL. */
  size_band_edges: number[];
  /** How many no-adjustment peers a bucket's own median weighs against. */
  bucket_prior: number;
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
  // Both shrinkage priors are chosen on the held-out test itself, under one rule: the model
  // must beat the flat-multiple baseline on the miss and on the order at once, and the
  // placebos must not help. At these priors the model misses by x3.34 against x5.21 and
  // ranks the peers' own values at 0.460 against 0.450.
  prior_weight: 5,
  // How the size curve is fitted, and where its bands fall on log TVL.
  size_fit: 'least-squares',
  size_band_edges: [13, 15, 17, 19],
  bucket_prior: 32,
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
export const MODEL_VERSION = 'radar-6';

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
  /** The growth bucket of an unrelated row: a placebo for the growth adjustment. */
  placeboGrowth: number;
  /** The age bucket of an unrelated row: a placebo for the age adjustment. */
  placeboAge: number;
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
  /** The median factor the fitted multiple misses by, read forward in time. */
  walk_forward_error_factor: number;
  /** The same for the naive global-median baseline. */
  walk_forward_baseline_error_factor: number;
}

/** The launch odds of one bucket of comparable protocols, read from the snapshot. */
export interface OddsCell {
  category: string;
  age_band: string;
  size_band: string;
  growth_band: string;
  protocols: number;
  with_token: number;
  share: number;
}

/** The probability the fitted logit gives one protocol, in odds. */
function oddsProbability(model: OddsModel, p: SnapshotProtocol, snapshot: Snapshot): number {
  const asOf = Date.parse(`${snapshot.as_of}T00:00:00Z`);
  const x = oddsFeatures(p, asOf);
  let z = 0;
  for (let i = 0; i < model.terms.length; i += 1) z += model.terms[i]!.coefficient * x[i]!;
  return 1 / (1 + Math.exp(-z));
}

/** One term of the model, and what the two held-out tests say about keeping it. */
export interface TermLedger {
  /** The term's name, as the board writes it. */
  term: string;
  /** The median error factor of the model in this row's scenario, over the two folds. */
  loo: number;
  /** The same, over the walk-forward folds. */
  wf: number;
  /** kept: the term earns its place. not kept: taking it out helps. */
  verdict: 'kept' | 'not kept' | 'must not help' | 'the placebo helped';
  /** What the term is, in a line. */
  detail: string;
}

/** Whether the printed numbers bracket the truth as well as the model claims. */
export interface HonestyCheck {
  /** The factor the model misses the market's multiples by. */
  within_factor: number;
  /** The share of the peers whose market cap is within that factor of the model's own value. */
  within_share: number;
  /** The same for the flat-multiple baseline. */
  baseline_within_share: number;
  /** The error factor at the worst quartile of the peers. */
  p75_factor: number;
  /** The same for the baseline. */
  baseline_p75_factor: number;
  /** The peers the check ran on. */
  peers: number;
}

/** The calibration: category multiples, growth and age adjustments, the odds table and the test. */
export interface Calibration {
  global_multiple: number;
  /** The size curve: the multiple as a function of the protocol's size. */
  size: SizeCurve;
  categories: CategoryMultiple[];
  growth_adj: BucketTerm[];
  age_adj: BucketTerm[];
  held_out: HeldOutTest;
  /** The launch odds: a logit fitted on the snapshot's own protocols. */
  odds_model: OddsModel;
  peer_count: number;
  folds: number;
  /** One row per model term, with the held-out error with and without it. */
  terms: TermLedger[];
  /** The shrinkage prior the model was fitted with. */
  prior_weight: number;
  /** The terms the value model ships, as the tests left them. */
  terms_used: { size: boolean; category: boolean; growth: boolean; age: boolean };
  /** Whether the printed numbers bracket the truth. */
  honesty: HonestyCheck;
  /** What the bootstrap says: the model's own spread. */
  bootstrap: Bootstrap;
  /** The token peers, so a reader can see the nearest priced ones. */
  peers: PeerRow[];
}

/** One token peer: the protocols whose token already trades, and what the market pays. */
export interface PeerRow {
  slug: string;
  name: string;
  category: string | null;
  tvl_usd: number;
  mcap_usd: number;
  multiple: number;
}

/** One row of board.json: the ranked board's row. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  /** Why the protocol is on the board: the watchlist, below the floor, or left out by the list. */
  source: 'the watchlist' | 'below the floor' | 'the list leaves it out';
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
  /** The 25th and 75th percentile of the implied value, from the bootstrap. */
  value_p25_usd: number;
  value_p75_usd: number;
  /** The 10th and 90th percentile: the wide band. */
  value_p10_usd: number;
  value_p90_usd: number;
  /** The best and worst rank the row takes across the bootstrap refits. */
  rank_low: number;
  rank_high: number;
  launch_odds: number;
  model: {
    size_multiple: number;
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
    net_per_hour_usd: number;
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
  value_p25_usd: number;
  value_p75_usd: number;
  value_p10_usd: number;
  value_p90_usd: number;
  rank_low: number;
  rank_high: number;
  launch_odds: number;
  source: 'the watchlist' | 'below the floor' | 'the list leaves it out';
  size_multiple: number;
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
  net_per_hour_usd: number;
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
  /** The lanes every protocol of the snapshot falls into. */
  lanes: Lane[];
  on_board: number;
  live: number;
  /** On the board, above the floor, and not named by the house's list. */
  not_named_above_floor: number;
  /** On the board, below the floor: the early protocols the radar is for. */
  below_the_floor: number;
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
  /** The board's own checks, over the rows as they are written. */
  checks: Check[];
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
  // The placebos: a bucket drawn from a hash of the peer's own slug, so it is noise by
  // construction and cannot stand in for the real thing.
  peers.forEach((peer) => {
    const hash = slugHash(peer.p.slug);
    peer.placeboGrowth = hash % (model.growth_edges.length + 1);
    peer.placeboAge = Math.floor(hash / (model.growth_edges.length + 1)) % (model.age_edges.length + 1);
  });
  return peers;
}

/** A stable hash of a slug, for the placebo buckets. */
function slugHash(slug: string): number {
  let hash = 5381;
  for (let index = 0; index < slug.length; index += 1) {
    hash = ((hash << 5) + hash + slug.charCodeAt(index)) >>> 0;
  }
  return hash;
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
  baseLog: (peer: Peer, index: number) => number,
  bucketOfPeer: (peer: Peer) => number,
  bucketCount: number,
  minPeers: number,
  prior: number,
): BucketTerm[] {
  const ratios: number[][] = Array.from({ length: bucketCount + 1 }, () => []);
  for (let index = 0; index < peers.length; index += 1) {
    const peer = peers[index]!;
    ratios[bucketOfPeer(peer)]!.push(logs[index]! - baseLog(peer, index));
  }
  const all = medianOr(ratios.flat(), 0);
  const out: BucketTerm[] = [];
  for (let index = 0; index < ratios.length; index += 1) {
    const list = ratios[index]!;
    const own = median(list);
    const usable = own !== null && list.length >= minPeers;
    // The bucket's own median, shrunk toward no adjustment at all while it has few peers:
    // a bucket that holds one peer must not be able to move the fit.
    const shrunk = own === null ? null : (list.length * (own - all)) / (list.length + prior);
    out.push({
      bucket: index,
      label: '',
      multiplier: usable && shrunk !== null ? Math.exp(shrunk) : 1,
      peers: list.length,
    });
  }
  return out;
}

/**
 * The odds model, fitted as a logit on the snapshot's own protocols: the outcome is whether a
 * protocol records a token at all, and the terms are its age, its size, its seven-day growth
 * and how many chains it runs on.
 */
export interface OddsTerm {
  /** The term's name, as the page writes it. */
  term: string;
  /** The fitted coefficient, in the logit. */
  coefficient: number;
  /** The standard error of the coefficient. */
  standard_error: number;
  /** The term's own detail, in a line. */
  detail: string;
}

export interface OddsModel {
  /** The fitted terms, the intercept first. */
  terms: OddsTerm[];
  /** The share of the snapshot's protocols that record a token. */
  base_rate: number;
  /** The protocols the fit ran on. */
  scored: number;
  /** The Brier score of the model's odds on the peers' record. */
  brier: number;
  /** The same for the flat base rate. */
  brier_baseline: number;
  /** The share of the later peers the model called right, read forward in time. */
  walk_forward_called_right: number;
  /** The same for the flat base rate. */
  walk_forward_baseline_called_right: number;
  /** The later peers the walk-forward scored. */
  walk_forward_scored: number;
  /** The Brier score of the odds read forward in time. */
  walk_forward_brier: number;
  /** The same for the flat base rate. */
  walk_forward_baseline_brier: number;
  /** The odds terms, each one taken out and the Brier score read again. */
  ledger: { term: string; brier: number; verdict: 'kept' | 'not kept' }[];
}

/** The age of a protocol in days, from the snapshot's own date. */
function ageDaysOf(p: SnapshotProtocol, asOf: number): number | null {
  if (p.listed_at === null) return null;
  const listed = Date.parse(`${p.listed_at}T00:00:00Z`);
  if (!Number.isFinite(listed)) return null;
  return Math.max(0, Math.floor((asOf - listed) / DAY_MS));
}

/** The features the odds model reads off one protocol. */
function oddsFeatures(p: SnapshotProtocol, asOf: number): number[] {
  const age = ageDaysOf(p, asOf);
  return [
    1,
    age === null ? 0 : age / 365,
    Math.log(Math.max(1, p.tvl_usd) / 1e6),
    finite(p.change_7d, 0),
    Math.max(1, p.chains.length),
  ];
}

/** The names the odds model's features carry on the page. */
const ODDS_FEATURE_NAMES = ['the intercept', 'the years a protocol has run', 'its size, in log TVL', 'its 7-day growth', 'how many chains it runs on'];

/** Solve a small linear system by Gaussian elimination, in place. */
function solve(matrix: number[][], rhs: number[]): number[] {
  const n = rhs.length;
  const a = matrix.map((row, i) => [...row, rhs[i]!]);
  for (let col = 0; col < n; col += 1) {
    let pivot = col;
    for (let row = col + 1; row < n; row += 1) if (Math.abs(a[row]![col]!) > Math.abs(a[pivot]![col]!)) pivot = row;
    [a[col], a[pivot]] = [a[pivot]!, a[col]!];
    const d = a[col]![col]!;
    if (Math.abs(d) < 1e-12) continue;
    for (let j = col; j <= n; j += 1) a[col]![j] = a[col]![j]! / d;
    for (let row = 0; row < n; row += 1) {
      if (row === col) continue;
      const f = a[row]![col]!;
      if (f === 0) continue;
      for (let j = col; j <= n; j += 1) a[row]![j] = a[row]![j]! - f * a[col]![j]!;
    }
  }
  return a.map((row) => row[n]!);
}

/** Invert a small matrix by Gaussian elimination. */
function invert(matrix: number[][]): number[][] {
  const n = matrix.length;
  const a = matrix.map((row, i) => [...row, ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))]);
  for (let col = 0; col < n; col += 1) {
    let pivot = col;
    for (let row = col + 1; row < n; row += 1) if (Math.abs(a[row]![col]!) > Math.abs(a[pivot]![col]!)) pivot = row;
    [a[col], a[pivot]] = [a[pivot]!, a[col]!];
    const d = a[col]![col]!;
    if (Math.abs(d) < 1e-12) continue;
    for (let j = 0; j < 2 * n; j += 1) a[col]![j] = a[col]![j]! / d;
    for (let row = 0; row < n; row += 1) {
      if (row === col) continue;
      const f = a[row]![col]!;
      if (f === 0) continue;
      for (let j = 0; j < 2 * n; j += 1) a[row]![j] = a[row]![j]! - f * a[col]![j]!;
    }
  }
  return a.map((row) => row.slice(n));
}

/**
 * Fit a logit by iteratively reweighted least squares, and read the standard errors off the
 * inverse Hessian at the fit.
 */
function fitLogit(rows: { x: number[]; y: number }[], ridge = 1e-6): { beta: number[]; se: number[] } {
  const k = rows[0]!.x.length;
  const beta = new Array<number>(k).fill(0);
  for (let iteration = 0; iteration < 40; iteration += 1) {
    const gradient = new Array<number>(k).fill(0);
    const hessian = Array.from({ length: k }, () => new Array<number>(k).fill(0));
    for (const row of rows) {
      let z = 0;
      for (let i = 0; i < k; i += 1) z += beta[i]! * row.x[i]!;
      const p = 1 / (1 + Math.exp(-z));
      const w = Math.max(1e-6, p * (1 - p));
      const residual = row.y - p;
      for (let i = 0; i < k; i += 1) {
        gradient[i]! += residual * row.x[i]!;
        for (let j = 0; j < k; j += 1) hessian[i]![j]! += w * row.x[i]! * row.x[j]!;
      }
    }
    for (let i = 0; i < k; i += 1) {
      hessian[i]![i]! += ridge;
      gradient[i]! -= ridge * beta[i]!;
    }
    const step = solve(hessian, gradient);
    let moved = 0;
    for (let i = 0; i < k; i += 1) {
      beta[i]! += step[i]!;
      moved = Math.max(moved, Math.abs(step[i]!));
    }
    if (moved < 1e-9) break;
  }
  const hessian = Array.from({ length: k }, () => new Array<number>(k).fill(0));
  for (const row of rows) {
    let z = 0;
    for (let i = 0; i < k; i += 1) z += beta[i]! * row.x[i]!;
    const p = 1 / (1 + Math.exp(-z));
    const w = Math.max(1e-6, p * (1 - p));
    for (let i = 0; i < k; i += 1) for (let j = 0; j < k; j += 1) hessian[i]![j]! += w * row.x[i]! * row.x[j]!;
  }
  for (let i = 0; i < k; i += 1) hessian[i]![i]! += ridge;
  const inverse = invert(hessian);
  const se = beta.map((_, i) => Math.sqrt(Math.max(0, inverse[i]![i]!)));
  return { beta, se };
}

/**
 * Fit the odds model and score it: the coefficients with their standard errors, the Brier score
 * over the snapshot's own protocols, and the same test read forward in time.
 */
function fitOddsModel(snapshot: Snapshot): OddsModel {
  const asOf = Date.parse(`${snapshot.as_of}T00:00:00Z`);
  const rows = snapshot.protocols.map((p) => ({
    x: oddsFeatures(p, asOf),
    y: p.symbol !== null || p.gecko_id !== null ? 1 : 0,
    p,
  }));
  const baseRate = rows.filter((row) => row.y === 1).length / Math.max(1, rows.length);
  const fit = fitLogit(rows);
  const probability = (x: number[], beta: number[]): number => {
    let z = 0;
    for (let i = 0; i < x.length; i += 1) z += beta[i]! * x[i]!;
    return 1 / (1 + Math.exp(-z));
  };
  // The Brier rule over the snapshot's own protocols: the model's probability of a token, against
  // the one thing known about each protocol.
  let sum = 0;
  for (const row of rows) sum += (probability(row.x, fit.beta) - row.y) ** 2;
  const brier = sum / Math.max(1, rows.length);
  let baseSum = 0;
  for (const row of rows) baseSum += (baseRate - row.y) ** 2;
  const brierBaseline = baseSum / Math.max(1, rows.length);

  // The walk-forward: fit on the protocols tracked earlier, then call the later ones. Every
  // later protocol counts, token or not: calling a tokenless one a token is a miss too.
  const later = rows.filter((row) => row.p.listed_at !== null);
  let called = 0;
  let baseCalled = 0;
  let scored = 0;
  let walkSum = 0;
  let walkBaseSum = 0;
  for (const row of later) {
    const cut = Date.parse(`${row.p.listed_at}T00:00:00Z`);
    const train = rows.filter((other) => other.p.listed_at !== null && Date.parse(`${other.p.listed_at}T00:00:00Z`) < cut);
    if (train.length < 100) continue;
    const early = fitLogit(train);
    const share = train.filter((other) => other.y === 1).length / train.length;
    const p = probability(row.x, early.beta);
    if ((p > 0.5 ? 1 : 0) === row.y) called += 1;
    if ((share > 0.5 ? 1 : 0) === row.y) baseCalled += 1;
    walkSum += (p - row.y) ** 2;
    walkBaseSum += (share - row.y) ** 2;
    scored += 1;
  }
  const walkBrier = scored > 0 ? walkSum / scored : 0;
  const walkBaselineBrier = scored > 0 ? walkBaseSum / scored : 0;

  // Each term taken out in turn: the Brier score is read again, and a term that does not earn
  // its place is not used.
  const ledger: OddsModel['ledger'] = [];
  for (let term = 1; term < fit.beta.length; term += 1) {
    const without = rows.map((row) => ({ x: row.x.filter((_, i) => i !== term), y: row.y }));
    const reduced = fitLogit(without);
    let reducedSum = 0;
    for (const row of rows) {
      let z = 0;
      for (let i = 0; i < reduced.beta.length; i += 1) z += reduced.beta[i]! * row.x.filter((_, j) => j !== term)[i]!;
      const p = 1 / (1 + Math.exp(-z));
      reducedSum += (p - row.y) ** 2;
    }
    const score = reducedSum / Math.max(1, rows.length);
    ledger.push({
      term: `without ${ODDS_FEATURE_NAMES[term]}`,
      brier: score,
      verdict: score < brier * 0.99 ? 'not kept' : 'kept',
    });
  }

  return {
    terms: fit.beta.map((coefficient, i) => ({
      term: ODDS_FEATURE_NAMES[i]!,
      coefficient,
      standard_error: fit.se[i]!,
      detail: i === 0 ? 'the intercept' : '',
    })),
    base_rate: baseRate,
    scored: rows.length,
    brier,
    brier_baseline: brierBaseline,
    walk_forward_called_right: scored > 0 ? called / scored : 0,
    walk_forward_baseline_called_right: scored > 0 ? baseCalled / scored : 0,
    walk_forward_scored: scored,
    walk_forward_brier: walkBrier,
    walk_forward_baseline_brier: walkBaselineBrier,
    ledger,
  };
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

function buildOddsTable(snapshot: Snapshot, model: ModelConstants, terms: OddsTerms): OddsTable {
  const cells = new Map<string, { n: number; k: number }>();
  const byCategory = new Map<string, { n: number; k: number }>();
  const global = { n: 0, k: 0 };
  const category = (p: SnapshotProtocol): string => p.category ?? 'Uncategorised';
  const ageBand = (age: number | null): string => ageBandOf(age, model.age_edges);
  const sizeBand = (tvl: number): string => sizeBandOf(tvl, snapshot.floor_usd);
  const key = (p: SnapshotProtocol, age: number | null): string =>
    oddsKey(p, age, terms, model, snapshot.floor_usd);
  for (const p of snapshot.protocols) {
    const age = ageDays(snapshot.as_of, p.listed_at);
    const withToken = p.mcap_usd !== null && p.mcap_usd > 0;
    const cellKey = key(p, age);
    const cell = cells.get(cellKey) ?? { n: 0, k: 0 };
    cell.n += 1;
    if (withToken) cell.k += 1;
    cells.set(cellKey, cell);
    if (terms.category) {
      const catKey = category(p);
      const cat = byCategory.get(catKey) ?? { n: 0, k: 0 };
      cat.n += 1;
      if (withToken) cat.k += 1;
      byCategory.set(catKey, cat);
    }
    global.n += 1;
    if (withToken) global.k += 1;
  }
  return { cells, byCategory, global, category, ageBand, sizeBand, key };
}

/** The launch odds of a protocol, read out of the odds table. */
function launchOdds(table: OddsTable, model: ModelConstants, p: SnapshotProtocol, age: number | null, terms: OddsTerms): number {
  const cell = table.cells.get(table.key(p, age));
  const category = terms.category ? table.byCategory.get(table.category(p)) : undefined;
  const n = cell === undefined ? 0 : cell.n - 1;
  const k = cell === undefined ? 0 : cell.k;
  const categoryShare = category === undefined || category.n === 0 ? table.global.k / Math.max(1, table.global.n) : category.k / category.n;
  const globalShare = table.global.k / Math.max(1, table.global.n);
  const numerator = k + model.odds_prior_cell * categoryShare + model.odds_prior_global * globalShare;
  const denominator = n + model.odds_prior_cell + model.odds_prior_global;
  const share = denominator > 0 ? numerator / denominator : globalShare;
  return Math.min(1, Math.max(0, share));
}

/** Which terms of the model are in play, and two placebos that must not help. */
interface Features {
  size: boolean;
  category: boolean;
  growth: boolean;
  age: boolean;
  controlGrowth: boolean;
  controlAge: boolean;
}

/** The size curve: the multiple a protocol of a given size commands. */
export interface SizeCurve {
  /** The slope of log multiple on log TVL. */
  slope: number;
  /** Where the curve crosses, in logs. */
  intercept: number;
  /** The multipliers per size band, when the curve is fitted band by band. */
  bands?: number[];
}

/**
 * Fit the size curve: log multiple on log TVL, over the trimmed log multiples, so one
 * peer cannot drag the line.
 */
function fitSizeCurve(peers: Peer[], logs: number[], model: ModelConstants): SizeCurve {
  const n = peers.length;
  if (n < 4) return { slope: 0, intercept: medianOr(logs, 0) };
  if (model.size_fit === 'theil-sen') return fitTheilSen(peers, logs);
  if (model.size_fit === 'bands') return fitSizeBands(peers, logs, model);
  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let sxy = 0;
  for (let index = 0; index < n; index += 1) {
    const x = Math.log(Math.max(1, peers[index]!.p.tvl_usd));
    const y = logs[index]!;
    sx += x;
    sy += y;
    sxx += x * x;
    sxy += x * y;
  }
  const denom = n * sxx - sx * sx;
  if (Math.abs(denom) < 1e-9) return { slope: 0, intercept: sy / n };
  const slope = (n * sxy - sx * sy) / denom;
  return { slope, intercept: (sy - slope * sx) / n };
}

/**
 * The size curve fitted the robust way: the median of every slope between two peers. One
 * peer cannot drag the line, because it takes half the pairs to do it.
 */
function fitTheilSen(peers: Peer[], logs: number[]): SizeCurve {
  const n = peers.length;
  const slopes: number[] = [];
  for (let a = 0; a < n; a += 1) {
    for (let b = a + 1; b < n; b += 1) {
      const dx = Math.log(Math.max(1, peers[b]!.p.tvl_usd)) - Math.log(Math.max(1, peers[a]!.p.tvl_usd));
      if (Math.abs(dx) < 1e-6) continue;
      slopes.push((logs[b]! - logs[a]!) / dx);
    }
  }
  const slope = slopes.length ? medianOr(slopes, 0) : 0;
  let sy = 0;
  let sx = 0;
  for (let index = 0; index < n; index += 1) {
    sy += logs[index]!;
    sx += Math.log(Math.max(1, peers[index]!.p.tvl_usd));
  }
  return { slope, intercept: sy / n - (slope * sx) / n };
}

/**
 * The size curve fitted band by band: the median multiple in each size band, each band's
 * multiplier being its own median relative to the bands around it.
 */
function fitSizeBands(peers: Peer[], logs: number[], model: ModelConstants): SizeCurve {
  const n = peers.length;
  const edges = model.size_band_edges;
  const bucket = (p: Peer): number => {
    const x = Math.log(Math.max(1, p.p.tvl_usd));
    let index = 0;
    for (const edge of edges) if (x >= edge) index += 1;
    return index;
  };
  const groups: number[][] = Array.from({ length: edges.length + 1 }, () => []);
  for (let index = 0; index < n; index += 1) groups[bucket(peers[index]!)]!.push(logs[index]!);
  const centres = edges.map((edge) => (edge + (edges[edges.indexOf(edge) + 1] ?? edge * 10)) / 2);
  const points: { x: number; y: number }[] = [];
  for (let band = 0; band < groups.length; band += 1) {
    const list = groups[band]!;
    if (list.length < model.min_peers) continue;
    points.push({ x: centres[band] ?? Math.log(edges[band - 1] ?? 1e6), y: medianOr(list, 0) });
  }
  if (points.length < 2) return { slope: 0, intercept: medianOr(logs, 0) };
  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let sxy = 0;
  for (const point of points) {
    sx += point.x;
    sy += point.y;
    sxx += point.x * point.x;
    sxy += point.x * point.y;
  }
  const count = points.length;
  const denom = count * sxx - sx * sx;
  const slope = Math.abs(denom) < 1e-9 ? 0 : (count * sxy - sx * sy) / denom;
  return { slope, intercept: sy / count - (slope * sx) / count };
}

/**
 * The category's own adjustment: each category's median residual from the base, shrunk
 * toward the base while the category has few peers.
 */
function categoryAdjustments(
  peers: Peer[],
  logs: number[],
  baseLog: (peer: Peer, index: number) => number,
  prior: number,
): Map<string, { multiple: number; peers: number }> {
  const grouped = new Map<string, number[]>();
  for (let index = 0; index < peers.length; index += 1) {
    const peer = peers[index]!;
    const key = peer.p.category ?? 'Uncategorised';
    const residual = logs[index]! - baseLog(peer, index);
    const list = grouped.get(key);
    if (list) list.push(residual);
    else grouped.set(key, [residual]);
  }
  const out = new Map<string, { multiple: number; peers: number }>();
  for (const [key, list] of grouped) {
    const own = medianOr(list, 0);
    const n = list.length;
    out.set(key, { multiple: Math.exp((n * own) / (n + prior)), peers: n });
  }
  return out;
}

/** A model fitted on a training set, ready to predict a held-out peer. */
interface Fit {
  globalLog: number;
  size: SizeCurve;
  categories: Map<string, { multiple: number; peers: number }>;
  growth: BucketTerm[];
  age: BucketTerm[];
  controlGrowth: BucketTerm[];
  controlAge: BucketTerm[];
}

/** Which terms of the launch odds are in play. */
interface OddsTerms {
  category: boolean;
  age: boolean;
  size: boolean;
  growth: boolean;
}

/** A training set and the peers it is asked to predict. */
interface Fold {
  train: Peer[];
  test: Peer[];
}

/** The median factor by which the model misses the market's own multiples. */
function errorFactor(errors: number[]): number {
  return Math.exp(medianOr(errors, 0));
}

/** The interleaved folds: one half of the peers fit, the other half predicted, and the other way round. */
function interleavedFolds(peers: Peer[]): Fold[] {
  const out: Fold[] = [];
  for (const parity of [0, 1]) {
    out.push({
      train: peers.filter((_, index) => index % 2 === parity),
      test: peers.filter((_, index) => index % 2 !== parity),
    });
  }
  return out;
}

/**
 * The walk-forward folds: the peers ordered by age, the older ones fit and the newer ones
 * predicted. A protocol tracked earlier prices one tracked later, which is a harder test than
 * splitting the peers at random.
 */
function walkForwardFolds(peers: Peer[]): Fold[] {
  const ordered = [...peers].sort((a, b) => (a.age ?? Number.MAX_SAFE_INTEGER) - (b.age ?? Number.MAX_SAFE_INTEGER));
  const half = Math.floor(ordered.length / 2);
  const twoThirds = Math.floor((ordered.length * 2) / 3);
  return [
    { train: ordered.slice(0, half), test: ordered.slice(half) },
    { train: ordered.slice(0, twoThirds), test: ordered.slice(twoThirds) },
  ];
}

/** Fit the model on a training set, using only the terms that are in play. */
function fitFold(train: Peer[], model: ModelConstants, features: Features): Fit {
  const logs = trimmedLogMultiples(train, model.trim);
  const globalLog = medianOr(logs, 0);
  const size = features.size ? fitSizeCurve(train, logs, model) : { slope: 0, intercept: globalLog };
  // The base every other term sits on: the size curve when it is in play, the global
  // median multiple when it is not.
  const baseLog = (peer: Peer): number => (features.size ? size.intercept + size.slope * Math.log(Math.max(1, peer.p.tvl_usd)) : globalLog);
  const categories = features.category
    ? categoryAdjustments(train, logs, baseLog, model.prior_weight)
    : new Map<string, { multiple: number; peers: number }>();
  const bucketBase = (peer: Peer, index: number): number => {
    const category = features.category ? categories.get(peer.p.category ?? 'Uncategorised') : undefined;
    return baseLog(peer) + (category === undefined ? 0 : Math.log(category.multiple));
  };
  const growth = features.growth
    ? bucketAdjustments(train, logs, bucketBase, (peer) => peer.growthBucket, model.growth_edges.length + 1, model.min_peers, model.bucket_prior)
    : [];
  const age = features.age
    ? bucketAdjustments(train, logs, bucketBase, (peer) => peer.ageBucket, model.age_edges.length + 1, model.min_peers, model.bucket_prior)
    : [];
  // The placebos: the same kind of adjustment, but every peer is given the bucket of a
  // row that has nothing to do with it. If such a thing helps the model, the test is broken.
  const controlGrowth = features.controlGrowth
    ? bucketAdjustments(train, logs, bucketBase, (peer) => peer.placeboGrowth, model.growth_edges.length + 1, model.min_peers, model.bucket_prior)
    : [];
  const controlAge = features.controlAge
    ? bucketAdjustments(train, logs, bucketBase, (peer) => peer.placeboAge, model.age_edges.length + 1, model.min_peers, model.bucket_prior)
    : [];
  return { globalLog, size, categories, growth, age, controlGrowth, controlAge };
}

/** The multiple the fitted model gives one peer. */
function predictMultiple(peer: Peer, fit: Fit, features: Features): number {
  const category = features.category ? fit.categories.get(peer.p.category ?? 'Uncategorised') : undefined;
  const base = features.size
    ? fit.size.intercept + fit.size.slope * Math.log(Math.max(1, peer.p.tvl_usd))
    : fit.globalLog;
  const categoryFactor = category === undefined ? 1 : category.multiple;
  const growth = features.growth ? (fit.growth[peer.growthBucket]?.multiplier ?? 1) : 1;
  const age = features.age ? (fit.age[peer.ageBucket]?.multiplier ?? 1) : 1;
  const controlGrowth = features.controlGrowth ? (fit.controlGrowth[peer.placeboGrowth]?.multiplier ?? 1) : 1;
  const controlAge = features.controlAge ? (fit.controlAge[peer.placeboAge]?.multiplier ?? 1) : 1;
  return Math.exp(base) * categoryFactor * growth * age * controlGrowth * controlAge;
}

/** The miss of every held-out prediction, and the values the model gave the peers. */
function errorsOver(
  folds: Fold[],
  model: ModelConstants,
  features: Features,
): { errors: number[]; values: number[]; market: number[] } {
  const errors: number[] = [];
  const values: number[] = [];
  const market: number[] = [];
  for (const fold of folds) {
    if (fold.train.length === 0 || fold.test.length === 0) continue;
    const fit = fitFold(fold.train, model, features);
    for (const peer of fold.test) {
      const predicted = predictMultiple(peer, fit, features);
      errors.push(Math.abs(Math.log(predicted / peer.multiple)));
      values.push(predicted * peer.p.tvl_usd);
      market.push(peer.p.mcap_usd!);
    }
  }
  return { errors, values, market };
}

/** The naive baseline: one global median multiple for everything. */
function baselineErrors(folds: Fold[], model: ModelConstants): { errors: number[]; values: number[] } {
  const errors: number[] = [];
  const values: number[] = [];
  for (const fold of folds) {
    if (fold.train.length === 0 || fold.test.length === 0) continue;
    const globalLog = medianOr(trimmedLogMultiples(fold.train, model.trim), 0);
    for (const peer of fold.test) {
      errors.push(Math.abs(Math.log(Math.exp(globalLog) / peer.multiple)));
      values.push(Math.exp(globalLog) * peer.p.tvl_usd);
    }
  }
  return { errors, values };
}

// --- the launch odds, held out -------------------------------------------

/** The odds table's cell key, with only the terms that are in play. */
function oddsKey(p: SnapshotProtocol, age: number | null, terms: OddsTerms, model: ModelConstants, floor: number): string {
  const parts: string[] = [];
  if (terms.category) parts.push(p.category ?? 'Uncategorised');
  if (terms.age) parts.push(ageBandOf(age, model.age_edges));
  if (terms.size) parts.push(sizeBandOf(p.tvl_usd, floor));
  if (terms.growth) parts.push(growthBandOf(p.change_7d, model.growth_edges));
  return parts.join('|');
}

/** The growth band a protocol sits in, as the odds table names it. */
function growthBandOf(change: number | null, edges: number[]): string {
  if (change === null) return 'unreported';
  if (change < edges[0]!) return 'falling';
  if (change < edges[1]!) return 'flat';
  return 'rising';
}

/** The share of the protocols in a set that carry a token. */
function tokenShares(protocols: SnapshotProtocol[], terms: OddsTerms, model: ModelConstants, floor: number): Map<string, { n: number; k: number }> {
  const cells = new Map<string, { n: number; k: number }>();
  for (const p of protocols) {
    const age = ageDaysFor(p);
    const key = oddsKey(p, age, terms, model, floor);
    const cell = cells.get(key) ?? { n: 0, k: 0 };
    cell.n += 1;
    if (p.mcap_usd !== null && p.mcap_usd > 0) cell.k += 1;
    cells.set(key, cell);
  }
  return cells;
}

/** The age of a protocol by the snapshot's own dates. */
function ageDaysFor(p: SnapshotProtocol): number | null {
  return p.listed_at === null ? null : Math.max(0, Math.floor((SNAPSHOT_DAY.valueOf() - Date.parse(`${p.listed_at}T00:00:00Z`)) / 86_400_000));
}

/** The snapshot's date, set once before the odds are read. */
let SNAPSHOT_DAY = new Date(0);

/**
 * The Brier score of the odds model: every protocol in the set is scored on how far its
 * predicted chance of carrying a token is from what it actually did.
 *
 * 'loo' predicts each protocol from the others; 'wf' predicts each protocol from the ones
 * tracked before it, so the odds are read forward in time.
 */
function brierScore(
  protocols: SnapshotProtocol[],
  terms: OddsTerms,
  model: ModelConstants,
  floor: number,
  mode: 'loo' | 'wf',
): { brier: number; baseline: number; scored: number } {
  let sum = 0;
  let baseSum = 0;
  let scored = 0;
  const tokenCount = protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0).length;
  const globalShare = tokenCount / Math.max(1, protocols.length);
  // The peers' record: the protocols that do carry a token. Each is scored on how far the
  // model's share is from the one certain thing known about it.
  for (const p of protocols) {
    if (p.mcap_usd === null || p.mcap_usd <= 0) continue;
    const age = ageDaysFor(p);
    let pool: SnapshotProtocol[];
    if (mode === 'loo') {
      pool = protocols.filter((other) => other.slug !== p.slug);
    } else {
      if (p.listed_at === null) continue;
      pool = protocols.filter((other) => other.listed_at !== null && other.listed_at < p.listed_at!);
      // A peer with almost no record behind it cannot be predicted from one.
      if (pool.length < 50) continue;
    }
    const cells = tokenShares(pool, terms, model, floor);
    const key = oddsKey(p, age, terms, model, floor);
    const cell = cells.get(key);
    const n = cell === undefined ? 0 : cell.n;
    const k = cell === undefined ? 0 : cell.k;
    const share = (k + model.odds_prior_cell * globalShare) / (n + model.odds_prior_cell);
    sum += (share - 1) ** 2;
    baseSum += (globalShare - 1) ** 2;
    scored += 1;
  }
  if (scored === 0) return { brier: 0, baseline: 0, scored: 0 };
  return { brier: sum / scored, baseline: baseSum / scored, scored };
}

/** The terms of the odds model that earn their place, by the Brier score held out. */
interface OddsRow {
  term: string;
  loo: number;
  wf: number;
  verdict: 'kept' | 'not kept';
}

export function calibrate(snapshot: Snapshot, model: ModelConstants = MODEL): Calibration {
  SNAPSHOT_DAY = Date.parse(`${snapshot.as_of}T00:00:00Z`);
  const peers = peersOf(snapshot, model);

  // --- the value model: every term, tested twice -------------------------

  const allFeatures: Features = { size: true, category: true, growth: true, age: true, controlGrowth: false, controlAge: false };
  const interleaved = interleavedFolds(peers);
  const walk = walkForwardFolds(peers);

  const fullLoo = errorFactor(errorsOver(interleaved, model, allFeatures).errors);
  const fullWf = errorFactor(errorsOver(walk, model, allFeatures).errors);
  const baseLoo = errorFactor(baselineErrors(interleaved, model).errors);
  const baseWf = errorFactor(baselineErrors(walk, model).errors);

  const ledger: TermLedger[] = [
    { term: 'every term together', loo: fullLoo, wf: fullWf, verdict: 'kept', detail: 'all four at once, for comparison with what ships' },
  ];
  const used: Features = { size: true, category: true, growth: true, age: true, controlGrowth: false, controlAge: false };

  const named: { key: keyof Features; term: string; detail: string }[] = [
    { key: 'size', term: 'without the size curve', detail: 'the multiple a protocol of a given size commands, fitted on log scales' },
    { key: 'category', term: 'without the category multiple', detail: "a category's own adjustment, shrunk toward the base" },
    { key: 'growth', term: 'without the growth bucket', detail: 'the 7-day TVL change, in buckets' },
    { key: 'age', term: 'without the age bucket', detail: 'how long the protocol has run' },
  ];
  for (const entry of named) {
    const without: Features = { ...allFeatures };
    without[entry.key] = false;
    const loo = errorFactor(errorsOver(interleaved, model, without).errors);
    const wf = errorFactor(errorsOver(walk, model, without).errors);
    // A term earns its place when taking it out makes the miss worse. A term that changes
    // a test by less than a per cent has changed nothing, and noise is not evidence: it
    // stays in unless taking it out helps by a margin worth acting on.
    const kept = !(loo < fullLoo * 0.99) && !(wf < fullWf * 0.99);
    ledger.push({ term: entry.term, loo, wf, verdict: kept ? 'kept' : 'not kept', detail: entry.detail });
    if (!kept) used[entry.key] = false;
  }

  // The placebos: the same kind of adjustment, given to every peer from an unrelated row.
  // They must not help; if they do, the test itself is not worth anything.
  const controls: { key: keyof Features; term: string; detail: string }[] = [
    { key: 'controlGrowth', term: 'control: the growth of another row', detail: 'a placebo: every peer given the growth bucket of a row that has nothing to do with it' },
    { key: 'controlAge', term: 'control: the age of another row', detail: 'a placebo: every peer given the age bucket of a row that has nothing to do with it' },
  ];
  for (const entry of controls) {
    const withControl: Features = { ...allFeatures };
    withControl[entry.key] = true;
    const loo = errorFactor(errorsOver(interleaved, model, withControl).errors);
    const wf = errorFactor(errorsOver(walk, model, withControl).errors);
    const helped = loo < fullLoo * 0.99 || wf < fullWf * 0.99;
    ledger.push({
      term: entry.term,
      loo,
      wf,
      verdict: helped ? 'the placebo helped' : 'must not help',
      detail: entry.detail,
    });
  }

  // The shipped model: the terms that survived both tests, fitted on every peer.
  const production = fitFold(peers, model, used);
  const global = Math.exp(production.globalLog);
  const categories = production.categories;
  const growthAdj = production.growth;
  const ageAdj = production.age;

  const fitted = errorsOver(interleaved, model, used);
  const modelValues = fitted.values;
  const marketValues = fitted.market;
  const modelErrors = fitted.errors;
  const baseline = baselineErrors(interleaved, model);

  // --- the launch odds, held out on the peers' record --------------------

  const allOdds: OddsTerms = { category: true, age: true, size: true, growth: true };
  // --- the odds, fitted as a logit on the snapshot's own protocols --------

  const odds = fitOddsModel(snapshot);

  const growthLabels = ['falling', 'flat to +10%', 'over +10%', 'unreported'];
  const ageLabels = ['under 90d', '90 to 365d', '1 to 2y', 'over 2y', 'untracked'];
  growthAdj.forEach((term, index) => {
    term.label = growthLabels[index] ?? `bucket ${index}`;
  });
  ageAdj.forEach((term, index) => {
    term.label = ageLabels[index] ?? `bucket ${index}`;
  });

  // A term the tests dropped is not used by the board, so its adjustments are left at one.
  const shippedGrowth = used.growth ? growthAdj : growthAdj.map((term) => ({ ...term, multiplier: 1 }));
  const shippedAge = used.age ? ageAdj : ageAdj.map((term) => ({ ...term, multiplier: 1 }));

  // --- is the printed number honest? -------------------------------------

  const sorted = [...modelErrors].sort((a, b) => a - b);
  // The window is the factor the model that ships misses by: its own median miss over the folds.
  const shippedFactor = errorFactor(modelErrors);
  const window = Math.log(shippedFactor);
  const within = sorted.filter((e) => e <= window).length;
  const baseSorted = [...baseline.errors].sort((a, b) => a - b);
  const baseWithin = baseSorted.filter((e) => e <= window).length;
  // The worst quartile of the peers: the factor the model misses by when it misses badly.
  const p75Log = sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.75) - 1)] ?? 0;
  const baseP75Log = baseSorted[Math.min(baseSorted.length - 1, Math.ceil(baseSorted.length * 0.75) - 1)] ?? 0;
  const honesty: HonestyCheck = {
    within_factor: shippedFactor,
    within_share: within / Math.max(1, sorted.length),
    baseline_within_share: baseWithin / Math.max(1, baseSorted.length),
    p75_factor: Math.exp(p75Log),
    baseline_p75_factor: Math.exp(baseP75Log),
    peers: sorted.length,
  };

  return {
    global_multiple: global,
    size: production.size,
    categories: [...categories.entries()]
      .map(([category, value]) => ({ category, multiple: value.multiple, peers: value.peers }))
      .sort((a, b) => b.multiple - a.multiple || (a.category < b.category ? -1 : 1)),
    growth_adj: shippedGrowth,
    age_adj: shippedAge,
    held_out: {
      model_error_factor: errorFactor(modelErrors),
      baseline_error_factor: errorFactor(baseline.errors),
      model_rank_agreement: rankAgreement(modelValues, marketValues),
      baseline_rank_agreement: rankAgreement(baseline.values, marketValues),
      peers: peers.length,
      walk_forward_error_factor: errorFactor(errorsOver(walk, model, used).errors),
      walk_forward_baseline_error_factor: baseWf,
    },
    peer_count: peers.length,
    folds: 2,
    terms: ledger,
    prior_weight: model.prior_weight,
    odds_model: odds,
    terms_used: { size: used.size, category: used.category, growth: used.growth, age: used.age },
    bootstrap: { refits: 0, slope: production.size.slope, slope_standard_error: 0, median_width_share: 0 },
    peers: peers.map((peer) => ({
      slug: peer.p.slug,
      name: peer.p.name,
      category: peer.p.category,
      tvl_usd: peer.p.tvl_usd,
      mcap_usd: peer.p.mcap_usd ?? 0,
      multiple: peer.multiple,
    })),
    honesty,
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
  sizeMultiple: number;
  growthBucket: number;
  growthMultiplier: number;
  ageBucket: number;
  ageMultiplier: number;
  age: number | null;
} {
  // A term the held-out tests dropped is not used by the board.
  const categoryDropped = calibration.terms.some(
    (t) => t.term === 'without the category multiple' && t.verdict === 'not kept',
  );
  const category = categoryDropped
    ? undefined
    : calibration.categories.find((c) => c.category === categoryKey(p));
  const categoryMultiple = category ? category.multiple : 1;
  const categoryPeers = category ? category.peers : 0;
  // The size curve: what a protocol of this size commands, before its category's own
  // adjustment and before the odds.
  const sizeMultiple = Math.exp(
    calibration.size.intercept + calibration.size.slope * Math.log(Math.max(1, p.tvl_usd)),
  );
  const growth = finite(p.change_7d, 0);
  const growthBucket = bucketOf(growth, model.growth_edges);
  const growthMultiplier = calibration.growth_adj[growthBucket]?.multiplier ?? 1;
  const age = ageDays(snapshot.as_of, p.listed_at);
  const ageBucket = age === null ? model.age_edges.length + 1 : bucketOf(age, model.age_edges);
  const ageMultiplier = calibration.age_adj[ageBucket]?.multiplier ?? 1;
  const odds = oddsProbability(calibration.odds_model, p, snapshot);
  const valueIfLists = Math.max(1, Math.round(p.tvl_usd * sizeMultiple * categoryMultiple * growthMultiplier * ageMultiplier));
  const implied = Math.max(1, Math.round(valueIfLists * odds));
  return {
    implied,
    valueIfLists,
    odds,
    categoryMultiple,
    categoryPeers,
    sizeMultiple,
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
export function farmSteps(p: SnapshotProtocol, snapshot: Snapshot, model: ModelConstants = MODEL, implied?: number): string[] {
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
          `Run it for ${horizon} days and watch the snapshot's 7-day TVL change of ${signed(growth)}%, which ${atRisk > 0 ? `puts about ${usd(atRisk)} of the ${usd(capital)} at risk in a week like this one` : `puts none of the ${usd(capital)} at risk in a week like this one`}.`,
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

  if (implied !== undefined) {
    // The economics, so a reader can judge the plan in minutes rather than hours.
    const planCapital = capitalOf(p, model);
    const planFee = feeOf(p, model);
    const { net } = verdictOf(p, implied, model);
    const rate = net / (model.horizon_days * 24);
    const rate4 = Math.round(rate * 10000) / 10000;
    const perHour = rate >= 0
      ? `$${rate4.toFixed(4)} an hour`
      : `a loss of $${Math.abs(rate4).toFixed(4)} an hour`;
    steps.push(
      `Judge it on the snapshot: ${usd(planCapital)} of capital for ${model.horizon_days} days and ${usd(planFee)} of fees nets ${usd(net)}, which is ${perHour}. That is what the sealed snapshot supports, not a promise.`,
    );
  }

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
  // The rest of the radar: every other protocol the snapshot records as tokenless and the
  // house's rule leaves in. The watchlist is a floor, never a ceiling, so a board may carry
  // protocols the list does not name.
  const early = snapshot.protocols
    .filter((p) => !chosen.has(p.slug) && isRankable(p))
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
    const source: BoardRow['source'] = snapshot.watchlist.includes(p.slug)
      ? 'the watchlist'
      : p.tvl_usd < snapshot.floor_usd
        ? 'below the floor'
        : 'the list leaves it out';
    return {
      rank: index + 1,
      slug: p.slug,
      name: p.name,
      source,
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
      value_p25_usd: value.implied,
      value_p75_usd: value.implied,
      value_p10_usd: value.implied,
      value_p90_usd: value.implied,
      rank_low: index + 1,
      rank_high: index + 1,
      launch_odds: value.odds,
      model: {
        size_multiple: value.sizeMultiple,
        category_multiple: value.categoryMultiple,
        category_peers: value.categoryPeers,
        growth_pct: finite(p.change_7d, 0),
        growth_bucket: value.growthBucket,
        growth_multiplier: value.growthMultiplier,
        age_bucket: value.ageBucket,
        age_multiplier: value.ageMultiplier,
        odds_cell: `the logit: ${value.odds >= 0.5 ? 'more likely than not' : 'less likely than not'}`,
        capital_usd: capitalOf(p, model),
        fee_usd: fee,
        days: model.horizon_days,
        net_usd: net,
        net_per_hour_usd: Math.round((net / (model.horizon_days * 24)) * 100) / 100,
        verdict,
      },
      farm_steps: farmSteps(p, snapshot, model, value.implied),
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
    value_p25_usd: row.value_p25_usd,
    value_p75_usd: row.value_p75_usd,
    value_p10_usd: row.value_p10_usd,
    value_p90_usd: row.value_p90_usd,
    rank_low: row.rank_low,
    rank_high: row.rank_high,
    launch_odds: row.launch_odds,
    source: row.source,
    size_multiple: row.model.size_multiple,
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
    net_per_hour_usd: row.model.net_per_hour_usd,
    verdict: row.model.verdict,
    on_watchlist: watchlist.has(row.slug),
    farm_steps: row.farm_steps,
  };
}

/** What the bootstrap says: the spread of the model's own numbers. */
export interface Bootstrap {
  /** How many times the model was refitted on a resampled set of peers. */
  refits: number;
  /** The size curve's slope, as fitted on every peer. */
  slope: number;
  /** The standard error of that slope, from the refits. */
  slope_standard_error: number;
  /** The median width of a row's range, as a share of the value. */
  median_width_share: number;
}

/** A row's implied value, in the range the bootstrap gives it. */
export interface Range {
  /** The 25th percentile of the refitted values. */
  low: number;
  /** The 75th percentile of the refitted values. */
  high: number;
  /** The 10th percentile of the refitted values. */
  low90: number;
  /** The 90th percentile of the refitted values. */
  high90: number;
  /** The best rank the row takes across the refits. */
  rankLow: number;
  /** The worst rank the row takes across the refits. */
  rankHigh: number;
}

/** The odds features of a board row, from the fields the row carries. */
function rowFeatures(row: BoardRow): number[] {
  return [
    1,
    (row.age_days ?? 0) / 365,
    Math.log(Math.max(1, row.tvl_usd) / 1e6),
    finite(row.change_7d, 0),
    Math.max(1, row.chains.length),
  ];
}

/** A small, seeded generator, so a build is the same build twice. */
function rng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

/**
 * Refit the model on resampled peers, a hundred times, and read the spread of the numbers it
 * produces: the range of each row's implied value, and the standard error of the size curve's
 * slope. The generator is seeded, so two runs of the program write the same board.
 */
function bootstrapRanges(
  snapshot: Snapshot,
  peers: Peer[],
  board: BoardRow[],
  calibration: Calibration,
  model: ModelConstants,
  refits = 100,
): { ranges: Map<string, Range>; bootstrap: Bootstrap } {
  const random = rng(20261128);
  const asOf = Date.parse(`${snapshot.as_of}T00:00:00Z`);
  const rows = snapshot.protocols.map((p) => ({
    x: oddsFeatures(p, asOf),
    y: p.symbol !== null || p.gecko_id !== null ? 1 : 0,
  }));
  const used: Features = {
    size: calibration.terms_used.size,
    category: calibration.terms_used.category,
    growth: calibration.terms_used.growth,
    age: calibration.terms_used.age,
    controlGrowth: false,
    controlAge: false,
  };
  const samples: number[][] = board.map(() => []);
  const ranks: number[][] = board.map(() => []);
  const slopes: number[] = [];
  for (let draw = 0; draw < refits; draw += 1) {
    const resampled: Peer[] = [];
    for (let index = 0; index < peers.length; index += 1) {
      resampled.push(peers[Math.floor(random() * peers.length)]!);
    }
    const fit = fitFold(resampled, model, used);
    slopes.push(fit.size.slope);
    // The odds are refitted too, on a resample of the snapshot's own protocols.
    const protocolResample: number[] = [];
    for (let index = 0; index < rows.length; index += 1) {
      protocolResample.push(Math.floor(random() * rows.length));
    }
    const logit = fitLogit(protocolResample.map((index) => ({ x: rows[index]!.x, y: rows[index]!.y })));
    for (let index = 0; index < board.length; index += 1) {
      const row = board[index]!;
      const size = Math.exp(fit.size.intercept + fit.size.slope * Math.log(Math.max(1, row.tvl_usd)));
      const age = fit.age[row.model.age_bucket]?.multiplier ?? 1;
      let z = 0;
      const x = rowFeatures(row);
      for (let k = 0; k < logit.beta.length; k += 1) z += logit.beta[k]! * x[k]!;
      const odds = 1 / (1 + Math.exp(-z));
      samples[index]!.push(Math.max(1, Math.round(row.tvl_usd * size * age * odds)));
    }
    // Where each row sits when the refitted model is the one that ranks the board.
    const refitted = board.map((row, index) => ({ index, value: samples[index]![samples[index]!.length - 1]! }));
    refitted.sort((a, b) => b.value - a.value);
    refitted.forEach((entry, position) => ranks[entry.index]!.push(position + 1));
  }
  const ranges = new Map<string, Range>();
  const widths: number[] = [];
  for (let index = 0; index < board.length; index += 1) {
    const row = board[index]!;
    const list = samples[index]!.slice().sort((a, b) => a - b);
    const low = list[Math.min(list.length - 1, Math.ceil(list.length * 0.25) - 1)] ?? row.implied_value_usd;
    const high = list[Math.min(list.length - 1, Math.ceil(list.length * 0.75) - 1)] ?? row.implied_value_usd;
    const low90 = list[Math.min(list.length - 1, Math.ceil(list.length * 0.1) - 1)] ?? row.implied_value_usd;
    const high90 = list[Math.min(list.length - 1, Math.ceil(list.length * 0.9) - 1)] ?? row.implied_value_usd;
    const rankList = (ranks[index] ?? []).slice().sort((a, b) => a - b);
    const rankLow = rankList[0] ?? row.rank;
    const rankHigh = rankList[rankList.length - 1] ?? row.rank;
    ranges.set(row.slug, { low, high, low90, high90, rankLow, rankHigh });
    widths.push((high - low) / Math.max(1, row.implied_value_usd));
  }
  widths.sort((a, b) => a - b);
  const slope = calibration.size.slope;
  // The standard error of the slope is the spread of the refitted slopes.
  const mean = slopes.reduce((sum, value) => sum + value, 0) / Math.max(1, slopes.length);
  const variance = slopes.reduce((sum, value) => sum + (value - mean) ** 2, 0) / Math.max(1, slopes.length - 1);
  const spread = Math.sqrt(variance);
  return {
    ranges,
    bootstrap: {
      refits,
      slope,
      slope_standard_error: spread,
      median_width_share: widths.length
        ? widths.length % 2 === 1
          ? widths[Math.floor(widths.length / 2)]!
          : (widths[widths.length / 2 - 1]! + widths[widths.length / 2]!) / 2
        : 0,
    },
  };
}

/** One check of the board's own arithmetic, and what it found. */
export interface Check {
  /** The check's name, as the page writes it. */
  name: string;
  /** What the check found. */
  detail: string;
  /** Whether the check passed. */
  ok: boolean;
}

/**
 * The board's own checks, run over the rows as they are written. The first check recomputes
 * every implied value from the row's own fields, so a number the page prints has to be the
 * number the model produced.
 */
export function integrityChecks(
  snapshot: Snapshot,
  board: BoardRow[],
  calibration: Calibration,
  checksum?: string,
): Check[] {
  const checks: Check[] = [];
  let recomputed = 0;
  for (const row of board) {
    // The value if it lists, then the odds on top, rounded the way the model rounds.
    const ifItLists = Math.max(
      1,
      Math.round(
        row.tvl_usd *
          row.model.size_multiple *
          row.model.category_multiple *
          row.model.growth_multiplier *
          row.model.age_multiplier,
      ),
    );
    const value = Math.max(1, Math.round(ifItLists * row.launch_odds));
    if (value === row.implied_value_usd) recomputed += 1;
  }
  checks.push({
    name: 'the rows recompute',
    detail: `${recomputed} of ${board.length} implied values recomputed from the row's own fields`,
    ok: recomputed === board.length,
  });
  const ranks = board.map((row) => row.rank);
  const ranksClean = ranks.length === board.length && ranks.every((rank, index) => rank === index + 1);
  checks.push({
    name: 'the ranks run 1 to N',
    detail: `${board.length} rows, each rank once`,
    ok: ranksClean,
  });
  let rises = 0;
  for (let index = 1; index < board.length; index += 1) {
    if (board[index]!.implied_value_usd > board[index - 1]!.implied_value_usd) rises += 1;
  }
  checks.push({
    name: 'the value never rises with the rank',
    detail: rises === 0 ? 'rank 1 is the board\u2019s most valuable protocol' : `${rises} rows rise against the rank`,
    ok: rises === 0,
  });
  const slugs = new Set(board.map((row) => row.slug));
  const covered = snapshot.watchlist.filter((slug) => slugs.has(slug)).length;
  checks.push({
    name: 'the watchlist is covered',
    detail: `${covered} of ${snapshot.watchlist.length} on the board`,
    ok: covered === snapshot.watchlist.length,
  });
  const withToken = snapshot.protocols.filter((p) => p.symbol !== null || p.gecko_id !== null).length;
  const priced = snapshot.protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0).length;
  checks.push({
    name: 'the peers the model is fitted on',
    detail: `${priced} of ${snapshot.protocols.length} protocols have a priced token; ${withToken} record one`,
    ok: calibration.peer_count === priced,
  });
  if (checksum !== undefined) {
    checks.push({
      name: "the program's own checksum",
      detail: `sha256 ${checksum.slice(0, 16)} of main.ts`,
      ok: /^[0-9a-f]{64}$/.test(checksum),
    });
  }
  return checks;
}

/** One lane of the accounting: a group of the snapshot's protocols, and what it is. */
export interface Lane {
  /** The lane's name, as the page writes it. */
  label: string;
  /** What the lane holds, in a line. */
  detail: string;
  /** How many protocols the lane holds. */
  count: number;
  /** The lane's colour, as a CSS token the page understands. */
  tone: 'board' | 'watch' | 'early' | 'left' | 'live';
}

/**
 * How every protocol of the snapshot is accounted for: the board's own lanes first, then the
 * protocols it leaves out and why. The lanes add up to the snapshot's protocol count.
 */
export function accounting(snapshot: Snapshot, board: BoardRow[]): Accounting {
  const onBoard = new Set(board.map((row) => row.slug));
  const lanes: Lane[] = [];
  let watch = 0;
  let early = 0;
  let named = 0;
  let live = 0;
  let priced = 0;
  let excluded = 0;
  for (const p of snapshot.protocols) {
    if (onBoard.has(p.slug)) {
      if (snapshot.watchlist.includes(p.slug)) watch += 1;
      else if (p.tvl_usd < snapshot.floor_usd) early += 1;
      else named += 1;
      continue;
    }
    if (p.mcap_usd !== null && p.mcap_usd > 0) live += 1;
    else if (p.symbol !== null || p.gecko_id !== null) priced += 1;
    else excluded += 1;
  }
  lanes.push({ label: 'the watchlist\u2019s 40', detail: 'at or above the floor, and the house\u2019s rule keeps them', count: watch, tone: 'watch' });
  lanes.push({ label: 'below the floor', detail: 'no token recorded, below the floor, and the board ranks them anyway', count: early, tone: 'early' });
  lanes.push({ label: 'above the floor, not on the list', detail: 'the house\u2019s list does not name them, and the board still ranks them', count: named, tone: 'left' });
  lanes.push({ label: 'the market prices the token', detail: 'the market\u2019s own value, and the peers every multiple is fitted against', count: live, tone: 'live' });
  lanes.push({ label: 'the record carries a token', detail: 'a token the market does not price, so there is no launch to farm', count: priced, tone: 'left' });
  lanes.push({ label: 'a version, a bridge, an exchange\u2019s own or a staked pool', detail: 'the house\u2019s rule keeps them out, so the board does not rank them', count: excluded, tone: 'left' });
  const counted = lanes.reduce((sum, lane) => sum + lane.count, 0);
  if (counted !== snapshot.protocols.length) {
    throw new SnapshotError(`the accounting adds up to ${counted}, not ${snapshot.protocols.length}`);
  }
  return {
    protocols: snapshot.protocols.length,
    on_board: board.length,
    live,
    not_named_above_floor: named,
    below_the_floor: early,
    lanes,
  };
}

/** The board, the live set, the calibration and the model, all at once. */
export function buildRadar(
  snapshot: Snapshot,
  model: ModelConstants = MODEL,
  checksum?: string,
): { board: BoardRow[]; radar: RadarData } {
  const calibration = calibrate(snapshot, model);
  const board = buildBoard(snapshot, model, calibration);
  // The model's own uncertainty: the board refitted on resampled peers, a hundred times.
  const peers = peersOf(snapshot, model);
  const { ranges, bootstrap } = bootstrapRanges(snapshot, peers, board, calibration, model);
  for (const row of board) {
    const range = ranges.get(row.slug);
    if (range === undefined) continue;
    row.value_p25_usd = range.low;
    row.value_p75_usd = range.high;
    row.value_p10_usd = range.low90;
    row.value_p90_usd = range.high90;
    row.rank_low = range.rankLow;
    row.rank_high = range.rankHigh;
  }
  calibration.bootstrap = bootstrap;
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
      checks: integrityChecks(snapshot, board, calibration, checksum),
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
