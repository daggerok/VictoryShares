/**
 * @file VictoryShares Watchlist Application
 * Client-side static feed viewer for api/victoryshares/** with multi-ETF Watchlist
 * aggregation. Same single-file approach as daggerok/Amplify: the paginated
 * static API and lazy sheet loading follow daggerok/iShares.
 *
 * Style note: keep to the Amplify dev
 * style — plain `byId()` instead of DOM casts, no `as` casts, no non-null
 * `!`, no interfaces or enums.
 */

/// <reference types="bun" />

// =========================================================================
// 1. Types, constants & column tooltips
// =========================================================================

type ActiveTab = string;
type SortDirection = 'asc' | 'desc';
type TableRow = Record<string, unknown> & { searchIndex?: string };
type TabInfo = { id: ActiveTab; label: string; count: number | string };

type IndexFund = {
  ticker: string;
  name: string;
  category: string;
  fundPage: string;
  dataFile: string;
  ter: string;
  terValue: number;
  nav: string;
  navValue: number;
  aum: string;
  aumValue: number;
  asOfDate: string;
  inceptionDate: string;
  exchange: string;
  closePrice: string;
  premiumDiscount: string;
  cusip?: string | null;
  isin?: string | null;
  distributions: { frequency: string; exDate: string; dividend: string };
  returns: { monthEnd: Record<string, any>; quarterEnd: Record<string, any> };
  metrics?: {
    tr1y?: number | null;
    tr3y?: number | null;
    tr5y?: number | null;
    tr10y?: number | null;
    cagr3y?: number | null;
    cagr5y?: number | null;
    cagr10y?: number | null;
    siAnn?: number | null;
    dividendYield?: number | null;
    dividendYieldText?: string | null;
    secYield?: number | null;
    secYieldText?: string | null;
  };
  holdings: number;
  history: number;
};

type FundRow = TableRow & {
  ticker: string;
  name: string;
  category: string;
  fundPage: string;
  ter: string;
  terValue: number;
  nav: string;
  navValue: number;
  aum: string;
  aumValue: number;
  asOfDate: string;
  inceptionDate: string;
  exchange: string;
  closePrice: string;
  premiumDiscount: string;
  ytd: number;
  yr1: number;
  yr3: number;
  yr5: number;
  yr10: number;
  si: number;
  tr3y?: number | null;
  tr5y?: number | null;
  tr10y?: number | null;
  cagr3y?: number | null;
  cagr5y?: number | null;
  cagr10y?: number | null;
  dividendYield?: number | null;
  dividendFrequency: string;
  secYield?: number | null;
  returnAsOf: string;
  returns?: { monthEnd: Record<string, any>; quarterEnd: Record<string, any> };
  distributions?: { frequency: string; exDate: string; dividend: string };
  holdings: number;
  history: number;
};

type WatchlistRow = TableRow & {
  key: string;
  symbol: string;
  ticker: string;
  name: string;
  funds: string[];
  fundCount: number;
  weightSum: number;
  maxWeight: number;
  cusips: string[];
  identifier: string;
};

const INDEX_URL = './api/victoryshares/index.json';
const THEME_KEY = 'victoryshares-theme';
const SELECTED_KEY = 'victoryshares-selected-etfs';
const BLACKLIST_KEY = 'victoryshares-blacklisted-etfs';
const ACTIVE_FUND_KEY = 'victoryshares-active-fund';
const FILTERS_KEY = 'victoryshares-tab-filters';
const LEGACY_FILTERS_KEY = 'victoryshares-searches'; // pre-rename key, migrated at boot
const SORTS_KEY = 'victoryshares-tab-sorts';
const SITE_STATE_KEY = 'victoryshares-site-state';
const HOLDINGS_CONCURRENCY = 6; // bounded whole-catalog aggregation workers
const WATCHLIST_CHUNK = 250; // rows per rendered Watchlist DOM chunk
const SHEET_CHUNK = 300; // rows per rendered Holdings / History DOM chunk (loaded pages beyond it mount on scroll)
let sheetChunkSig = '';
let sheetRenderedCount = 0;
let sheetShownTotal = 0; // filtered rows of the shown sheet at the last render (how far the DOM window can grow)
const DEFAULT_SELECTED_TICKERS: string[] = []; // start clean: no pre-selected funds

const DETAIL_TABS: Array<{ key: string; label: string }> = [
  { key: 'overview', label: 'Overview' },
  { key: 'holdings', label: 'Holdings' },
  { key: 'history', label: 'History' },
  { key: 'distributions', label: 'Distributions' },
];

const NUMERIC_SHEET_HEADERS = ['Weight', 'Shares Held', 'Shares Outstanding', 'Total Net Assets', 'Par Value', 'Market Value', 'Coupon', 'NAV'];

// Hover explanations for table headers. Native `title` tooltips, same pattern as daggerok/iShares.
const COLUMN_TOOLTIPS: Record<string, string> = {
  '#': 'Row number in the current table view (1, 2, 3...). Turn on Sticky # to keep each row\'s rank in the sorted table when column filters hide rows.',
  Use: 'Use / Multi-ETF Selection — Check this box to include this ETF\'s underlying holdings in the combined Watchlist tab.',
  Ticker: 'Ticker Symbol — Unique stock market identifier. For holdings: the exchange ticker resolved from public SEC / exchange data at data-build time. "—" when the position has no exchange ticker (bond, private debt) — then the Identifier is the key.',
  'Fund Name': 'Fund Name — Official legal name of the VictoryShares exchange-traded fund (ETF), as published in the official VictoryShares ETF list and fund JSON.',
  Category: 'Category — VCM groups its ETFs by asset class ("U.S. Equity", "Fixed Income Taxable", "International Equity"); the tab shows the asset class, the asset class plus benchmark is kept in meta.json.',
  Name: 'Security Name — Full registered legal name of the company or underlying financial asset.',
  Identifier: 'Identifier — Security identifier as published in the VCM daily holdings (CUSIP / ISIN when available; or taken from the N-PORT filing when that fallback supplied the sheet). Positions without an exchange ticker (bonds, cash, futures) are identified in the Watchlist by this.',
  SEDOL: 'SEDOL — Stock Exchange Daily Official List identifier.',
  TER: 'Gross Expense Ratio — Total annual fund operating expenses as a % of assets.',
  NAV: 'NAV (Net Asset Value) — Per-share dollar value of the fund.',
  '52W Range': '52W Range - where the last close sits between the 52-week low (0%) and high (100%) of the daily closes; sorts by that position. A fund with less than 52 weeks of history shows the range since its first close (amber bar).',
  '52W Low': '52W Low - lowest daily close of the last 52 weeks (or since the first close of a younger fund).',
  '52W High': '52W High - highest daily close of the last 52 weeks (or since the first close of a younger fund).',
  'Net Assets': 'Net Assets (AUM) — Total market value of all fund assets minus liabilities.',
  Weight: 'Weight — Position weight as a percentage of the fund\'s total net assets.',
  'Weight Sum': 'Weight Sum — Summed weight of this holding across all selected ETFs (%).',
  'Max Weight': 'Max Weight — Highest single-fund weight for this holding across selected ETFs (%).',
  '# ETFs': 'Number of selected ETFs that currently hold this security.',
  ETFs: 'Selected ETFs holding this security.',
  Type: 'Category — the VCM asset class (see the Category column). Same source as the category tabs.',
  Expense: 'Gross Expense Ratio — Total annual fund operating expenses as a % of assets.',
  'Dividend Yield': 'Dividend Yield — the 12-month rolling dividend yield published by VCM when present; otherwise indicated (regular distributions of a year / last close) from the published dividend schedule.',
  'SEC Yield': 'SEC Yield (30-Day) — The 30-day SEC yield as published by VCM when present; "—" when VictoryShares publishes none for the fund.',
  'YTD Return': 'YTD Return — Official VictoryShares NAV total return since the start of the year (month-end series).',
  'TR 1Y': 'TR 1Y (1-Year Total Return) — Official VictoryShares NAV total return over the past year, including reinvested distributions (month-end series).',
  'TR 3Y': 'TR 3Y (3-Year Total Return) — Cumulative NAV total return over 3 years, derived exactly from the VCM-published 3Y CAGR: (1 + CAGR 3Y)^3 - 1.',
  'TR 5Y': 'TR 5Y (5-Year Total Return) — Cumulative NAV total return over 5 years, derived exactly from the VCM-published 5Y CAGR: (1 + CAGR 5Y)^5 - 1.',
  'TR 10Y': 'TR 10Y (10-Year Total Return) — Cumulative NAV total return over 10 years, derived exactly from the VCM-published 10Y CAGR: (1 + CAGR 10Y)^10 - 1.',
  'CAGR 3Y': 'CAGR 3Y (3-Year Compound Annual Growth Rate) — Official VictoryShares annualized NAV total return over 3 years (month-end series).',
  'CAGR 5Y': 'CAGR 5Y (5-Year Compound Annual Growth Rate) — Official VictoryShares annualized NAV total return over 5 years (month-end series).',
  'CAGR 10Y': 'CAGR 10Y (10-Year Compound Annual Growth Rate) — Official VictoryShares annualized NAV total return over 10 years (month-end series).',
  YTD: 'YTD NAV total return, official VictoryShares month-end series.',
  '1Y': '1-year official VictoryShares NAV total return, month-end series.',
  '3Y': '3-year average annual NAV total return (CAGR), official VictoryShares month-end series.',
  '5Y': '5-year average annual NAV total return (CAGR), official VictoryShares month-end series.',
  '10Y': '10-year average annual NAV total return (CAGR), official VictoryShares month-end series.',
  'SI Ann.': 'Since-inception annualized NAV total return, official VictoryShares month-end series.',
  'Return As Of': 'As-of date of the month-end return series.',
  Inception: 'Fund inception date.',
  Exchange: 'Primary listing exchange.',
  Close: 'Most recent closing market price.',
  'Prem/Disc': 'Premium / Discount — Closing price versus NAV (%).',
  Holdings: 'Rows in the fund\'s latest daily holdings file.',
  History: 'Rows in the fund\'s daily market-price history file.',
  'As Of': 'NAV / AUM as-of date.',
  Frequency: 'Frequency — sortable payment cadence inferred from the VCM published distribution-date schedule: 01 - Monthly, 04 - Quarterly, 06 - Semi-annually, 12 - Annually; 00 denotes unavailable/unknown and 99 denotes irregular.',
  'Ex-Date': 'Ex-dividend date of the latest distribution.',
  Dividend: 'Latest dividend per share.',
  Coupon: 'Bond annual coupon rate (%).',
  Maturity: 'Bond maturity date.',
  'Market Value': 'Position market value in local currency.',
  Section: 'Section — Grouping of the overview metric (Fund, Cost, Price, Assets, Returns, Distributions, Holdings).',
  Metric: 'Metric — Overview metric name.',
  Value: 'Overview metric value.',
  Date: 'Daily market-price history date.',
  'Market Price': 'Closing market price on that date, as published by Yahoo Finance.',
  'Premium/Discount': 'Premium / Discount — closing market price versus NAV on that date (%), as published by VCM.',
  'Shares Outstanding': 'Fund shares outstanding on that date.',
  'Total Net Assets': 'Fund total net assets on that date (USD).',
};

// =========================================================================
// 2. DOM references, application state & lazy fund data
// =========================================================================

function byId(id: string): any {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing element #${id}`);
  return element;
}

const dropzone = document.getElementById('dropzone');
const dropzoneText = document.getElementById('dropzone-text');
const fileInput = document.getElementById('file-input');

const el = {
  themeToggle: byId('theme-toggle'),
  tickerCount: byId('ticker-count'),
  subtitle: byId('app-subtitle'),
  searchInput: byId('search-input'),
  searchClearBtn: byId('search-clear-btn'),
  tabsBar: byId('tabs-bar'),
  selectedTabsPanel: byId('selected-tabs-panel'),
  selectedTabsBar: byId('selected-tabs-bar'),
  copyBtn: byId('copy-btn'),
  exportCsvBtn: byId('export-csv-btn'),
  exportTxtBtn: byId('export-txt-btn'),
  resetBtn: byId('reset-btn'),
  blacklistBtn: byId('blacklist-btn'),
  blacklistPanel: byId('blacklist-panel'),
  blacklistInput: byId('blacklist-input'),
  blacklistAddBtn: byId('blacklist-add-btn'),
  blacklistClearBtn: byId('blacklist-clear-btn'),
  blacklistChips: byId('blacklist-chips'),
  blacklistEmpty: byId('blacklist-empty'),
  tableHead: byId('table-head'),
  tableBody: byId('table-body'),
  tableScroll: byId('table-scroll'),
  staticLoadSentinel: byId('static-load-sentinel'),
  staticLoadStatus: byId('static-load-status'),
};

type AppState = {
  funds: FundRow[];
  selected: Set<string>;
  blacklist: Set<string>;
  activeTab: ActiveTab;
  activeFundTicker: string | null;
  queryByTab: Record<string, string>;
  sortKey: string;
  sortDir: SortDirection;
  // Last sort the user explicitly chose (column-header click) per tab. Tab
  // switches restore it instead of falling back to the tab default, so an
  // All ETFs sort like "YTD Return" survives Watchlist / detail round trips.
  sortByTab: Record<string, { key: string; dir: SortDirection }>;
  generatedAt: string | null;
  counts: { funds: number; holdings: number; history: number } | null;
};

const state: AppState = {
  funds: [],
  selected: new Set(),
  blacklist: new Set(),
  activeTab: 'All',
  activeFundTicker: null,
  queryByTab: {},
  sortKey: 'aumValue',
  sortDir: 'desc',
  sortByTab: {},
  generatedAt: null,
  counts: null,
};

// Holdings pipeline bookkeeping (see docs/ui-contract.md §4–§6):
// per-ticker in-flight meta.json dedupe, one serialized page-load chain per
// ticker (the detail-view pager and the background Watchlist loader share it,
// so pages can never be fetched twice or skipped), per-ticker completion
// flags powering the Watchlist "Loading… / N+" label, and the chunked
// Watchlist rendering cursor.
const metaInFlight: Map<string, Promise<any>> = new Map();
const holdingsChains: Map<string, Promise<void>> = new Map();
const holdingsComplete = new Set<string>();
const holdingsInFlight = new Set<string>();
const holdingsFailed = new Set<string>(); // fetch failed: not complete, loaded again by Retry on the Watchlist or when the fund is selected again
const metaFailures = new Set<string>();
let watchlistChunkSig = '';
let watchlistRenderedCount = 0;
let watchlistRefreshTimer: any = null;

// Lazy per-fund data: meta.json plus accumulated sheet pages (iShares-style).
type SheetEntry = {
  headers: string[];
  rows: string[][];
  nextPage: number;
  manifest: any;
  loading: boolean;
};

const fundMetaCache: Map<string, any> = new Map();
const sheetState: Map<string, SheetEntry> = new Map();
let sheetGeneration = 0;

// =========================================================================
// 3b. Column types, auto-detection and the column filter engine (pure, no DOM)
// =========================================================================

/**
 * Every column of a table has a type that decides how its cells are compared:
 * text, number, percentage, money, date, date and time, or time of day. The type
 * is detected from a sample of the cell texts (80% of the filled cells must
 * agree) and can be overridden per column with the badge in the header.
 *
 * Filter expressions (one input under every column header):
 *   - the same grammar in every mode: space = AND, comma = OR, a leading ! = NOT,
 *     the words and, && = AND and or, || = OR between conditions (owner 2026-12-08; "or" in quotes is the word),
 *     ? = the value is empty or unavailable, !? = it has a value
 *   - text: word (contains), "two words", =exact, ^starts, ends$, /regex/
 *   - number, percentage, money: ranges 10..50 / ..50 / 10.. (both ends included; the short form of
 *     >=10 <=50), an end left out with > before the start or < before the end: >10..50, 10..<50,
 *     >10..<50 (= >10 <50), ..<50 (owner 2026-12-08); a trailing + or - is an open range with its end
 *     included: 10+ = 10.., 50- = ..50, so 10+ 50- = 10..50 (owner 2026-12-08); >10 >=10 <50 <=50 =22 !=22,
 *     K M B T suffixes (>10B), an optional $ or %
 *   - date, date and time: the same operators and ranges over dates written as 2024,
 *     2024-06, 2024-06-15 or 2024-06-15T14:30; a partial date is the whole period
 *     (=2024 is the whole year), keywords today, yesterday, tomorrow, now and relative
 *     offsets -7d, +2w, -3m, -1y
 *   - time: >09:30, 09:30..16:00, =12:00 (ranges of dates and times take > and <, + and - the same way)
 *   Values that are unavailable match only ? and negated conditions.
 */
type ColType = 'string' | 'number' | 'percent' | 'currency' | 'date' | 'datetime' | 'time';

const ALL_COL_TYPES: ColType[] = ['string', 'number', 'percent', 'currency', 'date', 'datetime', 'time'];

const COL_TYPE_LABELS: Record<ColType, string> = { string: 'ABC', number: '123', percent: '%', currency: '$', date: 'D', datetime: 'DT', time: 'T' };

const COL_TYPE_NAMES: Record<ColType, string> = { string: 'text', number: 'number', percent: 'percentage', currency: 'money', date: 'date', datetime: 'date and time', time: 'time of day' };

const COL_TYPE_CLASSES: Record<ColType, string> = {
  string: 'bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300',
  number: 'bg-blue-100 dark:bg-blue-900/50 text-blue-700 dark:text-blue-300',
  percent: 'bg-emerald-100 dark:bg-emerald-900/50 text-emerald-700 dark:text-emerald-300',
  currency: 'bg-amber-100 dark:bg-amber-900/50 text-amber-700 dark:text-amber-300',
  date: 'bg-purple-100 dark:bg-purple-900/50 text-purple-700 dark:text-purple-300',
  datetime: 'bg-fuchsia-100 dark:bg-fuchsia-900/50 text-fuchsia-700 dark:text-fuchsia-300',
  time: 'bg-sky-100 dark:bg-sky-900/50 text-sky-700 dark:text-sky-300',
};

const COL_TYPE_PLACEHOLDERS: Record<ColType, string> = {
  string: 'apple !pie', number: '10..50', percent: '5..20', currency: '>1B', date: '>2024-06', datetime: '>2024-06-01T09:30', time: '09:30..16:00',
};

/**
 * The help of a filter (the title of its input and the Guide), one example a line with what it does after " - "
 * (owner 2026-12-07: "each example we can put as a separate line in tooltip, so it will be clean that comma is not a
 * divider for filter examples"): a comma appears only inside an example, where it is part of that one filter (OR)
 */
const COL_TYPE_HELP: Record<ColType, string> = {
  string: [
    'Text filter, one example a line:',
    'apple pie - a space = AND: both words',
    'apple,pear - a comma = OR: either word',
    'apple and pie - and or && = a space (AND)',
    'apple or pear - or or || = a comma (OR)',
    '"or" - the word or itself (quoted)',
    '!apple - without the word (NOT)',
    '"apple pie" - the exact phrase',
    '=apple - exactly this text',
    '^app - starts with',
    'pie$ - ends with',
    '/^a.*e$/ - a regular expression',
    '? - empty',
    '!? - has a value',
  ].join('\n'),
  number: [
    'Number filter, one example a line:',
    '10..50 - from 10 to 50 (10 and 50 included)',
    '..50 - up to 50 (50 included)',
    '10.. - from 10 (10 included)',
    '10+ - 10 and above (same as 10..)',
    '50- - 50 and below (same as ..50)',
    '10+ 50- - a space = AND: same as 10..50',
    '>10..50 - above 10 up to 50 (10 left out)',
    '10..<50 - from 10 below 50 (50 left out)',
    '..<50 - below 50',
    '>10 - above 10 (also >= < <= =22 !=22)',
    '>1.5K - suffixes K M B T',
    '>10 <50 - a space = AND: above 10 and below 50 (10 and 50 excluded)',
    '<10,>50 - a comma = OR: below 10 or above 50',
    '>10 and <50 - and or && = a space (AND)',
    '<10 or >50 - or or || = a comma (OR)',
    '!10..50 - NOT: outside 10 to 50',
    '? - unavailable',
    '!? - available',
  ].join('\n'),
  percent: [
    'Percentage filter, one example a line:',
    '10..15 - from 10% to 15% (10% and 15% included)',
    '>10..15 - above 10% up to 15% (10% left out)',
    '5+ - 5% and above (5% included)',
    '0- - 0% and below (0% included)',
    '..<0 - below 0%',
    '>5 - above 5%',
    '=12.5 - rounds like the shown value',
    '>5 <20 - a space = AND: above 5% and below 20% (5% and 20% excluded)',
    '<0,>10 - a comma = OR: below 0% or above 10%',
    '!10..15 - NOT: outside 10% to 15%',
    '? - unavailable',
    '!? - available',
  ].join('\n'),
  currency: [
    'Money filter, one example a line:',
    '10..20 - from $10 to $20 ($10 and $20 included)',
    '>10..<20 - above $10 and below $20 (both left out)',
    '..500M - up to 500 million (500 million included)',
    '1B+ - 1 billion and above (1 billion included)',
    '500M- - 500 million and below (same as ..500M)',
    '>1B - above 1 billion (suffixes K M B T)',
    '>$1B - the same: the $ is optional',
    '>10 <50 - a space = AND: above $10 and below $50 ($10 and $50 excluded)',
    '<10,>50 - a comma = OR: below $10 or above $50',
    '!10..20 - NOT: outside $10 to $20',
    '? - unavailable',
    '!? - available',
  ].join('\n'),
  date: [
    'Date filter, one example a line:',
    '>2024-06-01 - after the day',
    '2024 - the whole year',
    '2024-06 - the whole month',
    '2024-01..2024-06 - from January to June 2024',
    '2024-01..<2024-06 - from January until June 2024 (June left out)',
    '2024-06+ - from June 2024 on (June included)',
    '2024- - up to the end of 2024',
    'today - also yesterday',
    '-7d.. - the last 7 days (d w m y = days weeks months years; + ahead)',
    '>2024-01 <2024-07 - a space = AND: both hold',
    '2024-01,2024-03 - a comma = OR: January or March',
    '!2024 - NOT: outside 2024',
    '? - empty',
  ].join('\n'),
  datetime: [
    'Date and time filter, one example a line:',
    '>2024-06-01T09:30 - after that minute',
    '2024-06-01 - the whole day',
    '2024-01..2024-06 - from January to June 2024',
    '2024-06-01+ - from that day on (the day included)',
    'today - the whole day of today',
    '-7d.. - the last 7 days',
    '>2024-06-01T09:30 <2024-06-01T16:00 - a space = AND: both hold',
    '2024-06-01,2024-06-03 - a comma = OR: either day',
    '!today - NOT: any day but today',
    '? - empty',
  ].join('\n'),
  time: [
    'Time filter, one example a line:',
    '09:30..16:00 - from 09:30 to 16:00 (both minutes included)',
    '09:30..<16:00 - from 09:30 until 16:00 (16:00 left out)',
    '16:00+ - from 16:00 on (16:00 included)',
    '09:30- - up to 09:30 (09:30 included)',
    '>09:30 - after 09:30',
    '=12:00 - the whole minute',
    '>09:30 <16:00 - a space = AND: both hold',
    '<09:30,>16:00 - a comma = OR: before 09:30 or after 16:00',
    '!12:00 - NOT: any minute but 12:00',
    '? - empty',
  ].join('\n'),
};

const FILTER_DAY_MS = 86400000;
const EMPTY_CELLS = new Set(['', '-', '--', '–', '—', 'n/a', 'na', 'null', 'none', 'nan']);
const TYPE_SAMPLE_SIZE = 60;
const TYPE_AGREEMENT = 0.8;
const MONTH_ABBR = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH_FULL = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MAGNITUDES: Record<string, number> = { k: 1e3, m: 1e6, b: 1e9, t: 1e12 };

function isEmptyCell(value: string): boolean {
  return EMPTY_CELLS.has(value.trim().toLowerCase());
}

function monthFromName(name: string): number {
  const lower = name.toLowerCase().replace(/\.$/, '');
  const abbr = MONTH_ABBR.indexOf(lower === 'sept' ? 'sep' : lower);
  return abbr >= 0 ? abbr : MONTH_FULL.indexOf(lower);
}

/** UTC milliseconds of a calendar date; NaN when the date does not exist (2024-02-30). */
function utcMs(year: number, month: number, day: number): number {
  const time = Date.UTC(year, month - 1, day);
  const date = new Date(time);
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? time : NaN;
}

/** Date in one of the common written forms, as UTC midnight milliseconds; NaN when the text is not a date. */
function parseDatePart(text: string): number {
  const value = text.trim();
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(value);
  if (m) return utcMs(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(value); // US month/day/year unless the first number cannot be a month
  if (m) {
    const first = Number(m[1]);
    const second = Number(m[2]);
    const year = m[3].length === 2 ? (Number(m[3]) < 70 ? 2000 : 1900) + Number(m[3]) : Number(m[3]);
    return first > 12 ? utcMs(year, second, first) : utcMs(year, first, second);
  }
  m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(value);
  if (m) return utcMs(Number(m[3]), Number(m[2]), Number(m[1]));
  m = /^(\d{1,2})[-\s]([A-Za-z]{3,9})\.?[-\s,]*(\d{4})$/.exec(value);
  if (m && monthFromName(m[2]) >= 0) return utcMs(Number(m[3]), monthFromName(m[2]) + 1, Number(m[1]));
  m = /^([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/.exec(value);
  if (m && monthFromName(m[1]) >= 0) return utcMs(Number(m[3]), monthFromName(m[1]) + 1, Number(m[2]));
  return NaN;
}

/** Time of day in seconds since midnight (24-hour or AM/PM); NaN when the text is not a time. */
function parseTimePart(text: string): number {
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:[.,](\d+))?)?\s*([AaPp][Mm])?$/.exec(text.trim());
  if (!m) return NaN;
  let hours = Number(m[1]);
  const minutes = Number(m[2]);
  const seconds = m[3] === undefined ? 0 : Number(m[3]);
  if (m[5]) {
    if (hours < 1 || hours > 12) return NaN;
    hours = (hours % 12) + (m[5].toLowerCase() === 'pm' ? 12 : 0);
  }
  if (hours > 23 || minutes > 59 || seconds > 59) return NaN;
  return hours * 3600 + minutes * 60 + seconds + (m[4] ? Number(`0.${m[4]}`) : 0);
}

type Temporal = { kind: 'date' | 'datetime' | 'time'; value: number };

/** A date (UTC midnight ms), a date with a time (UTC ms, an offset such as Z or +02:00 is honored) or a time of day (seconds). */
function parseTemporal(raw: string): Temporal | null {
  const text = raw.trim();
  if (!text) return null;
  const time = parseTimePart(text);
  if (Number.isFinite(time)) return { kind: 'time', value: time };
  const date = parseDatePart(text);
  if (Number.isFinite(date)) return { kind: 'date', value: date };
  const m = /^(.+?)(?:T|\s+)(\d{1,2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?(?:\s*[AaPp][Mm])?)\s*(Z|[+-]\d{2}:?\d{2})?$/.exec(text);
  if (!m) return null;
  const day = parseDatePart(m[1]);
  const clock = parseTimePart(m[2]);
  if (!Number.isFinite(day) || !Number.isFinite(clock)) return null;
  let ms = day + clock * 1000;
  if (m[3] && m[3] !== 'Z') {
    const digits = m[3].slice(1).replace(':', '');
    ms -= (m[3][0] === '-' ? -1 : 1) * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2))) * 60000;
  }
  return { kind: 'datetime', value: ms };
}

type Magnitude = { value: number; decimals: number; scale: number; percent: boolean; currency: boolean };

/** $1,234.50, (12.5), -3.2%, 5B, +1.2 pp, 12x: the number with the precision and the unit it was written with. */
function parseMagnitude(raw: string): Magnitude | null {
  let text = raw.trim();
  let negative = false;
  const paren = /^\((.*)\)$/.exec(text);
  if (paren) { negative = true; text = paren[1].trim(); }
  // scientific notation has one digit before the point and a short exponent, so a CUSIP such as 03783E100 stays text
  const m = /^([+-]?)\s*([$€£¥]?)\s*([+-]?)\s*(?:(\d(?:\.\d+)?)e([+-]?\d{1,2})|(\d[\d,]*(?:\.\d*)?|\.\d+)\s*([kmbt])?)\s*(%|pp|bp|x)?$/i.exec(text);
  if (!m) return null;
  if (m[1] === '-' || m[3] === '-') negative = !negative;
  const digits = m[4] ?? m[6].replace(/,/g, '');
  const scale = m[5] ? 10 ** Number(m[5]) : m[7] ? MAGNITUDES[m[7].toLowerCase()] : 1;
  const value = m[5] ? Number(`${digits}e${m[5]}`) : Number(digits) * scale;
  if (!Number.isFinite(value)) return null;
  return { value: negative ? -value : value, decimals: digits.includes('.') ? digits.length - digits.indexOf('.') - 1 : 0, scale, percent: m[8] === '%', currency: m[2] !== '' };
}

/** The sortable and filterable number behind a cell text for its column type; NaN when there is none. */
function parseCellValue(text: string, type: ColType): number {
  if (type === 'string') return NaN;
  if (type === 'number' || type === 'percent' || type === 'currency') {
    const magnitude = parseMagnitude(text);
    return magnitude ? magnitude.value : NaN;
  }
  const temporal = parseTemporal(text);
  if (!temporal) return NaN;
  if (type === 'time') return temporal.kind === 'time' ? temporal.value : NaN;
  if (temporal.kind === 'time') return NaN;
  if (type === 'date') return Math.floor(temporal.value / 86400000) * 86400000;
  return temporal.value;
}

/** Detects the type of a column from sample cell texts: 80% of the filled cells must agree, otherwise text. */
function detectColType(samples: string[]): ColType {
  const values = samples.map(sample => String(sample ?? '').trim()).filter(value => !isEmptyCell(value)).slice(0, TYPE_SAMPLE_SIZE);
  if (!values.length) return 'string';
  const need = Math.ceil(values.length * TYPE_AGREEMENT);
  const count = { date: 0, datetime: 0, time: 0, percent: 0, currency: 0, number: 0 };
  values.forEach(value => {
    const temporal = parseTemporal(value);
    if (temporal) { count[temporal.kind] += 1; return; }
    const magnitude = parseMagnitude(value);
    if (!magnitude) return;
    if (magnitude.percent) count.percent += 1;
    else if (magnitude.currency) count.currency += 1;
    else count.number += 1;
  });
  if (count.date + count.datetime >= need) return count.datetime > 0 ? 'datetime' : 'date';
  if (count.time >= need) return 'time';
  if (count.percent >= need) return 'percent';
  if (count.currency >= need || count.currency + count.number >= need && count.currency > 0) return 'currency';
  if (count.number >= need) return 'number';
  return 'string';
}

// ---- filter expressions ---------------------------------------------------------

/**
 * A comma inside a number of a numeric column, 1,000 or $1,234.50, is part of it, not an OR: one to three digits before, three after.
 * `5, 100` with a space is still 5 or 100, and `10..50,100..200` two ranges
 */
function isThousandsComma(before: string, rest: string): boolean {
  if (!/(^|\.\.|[^\d.,])[1-9]\d{0,2}(,\d{3})*$/.test(before) || !/^,\d{3}(?!\d)/.test(rest)) return false;
  return !(before.includes('..') && /^[\d,.]*?\.\./.test(rest));
}

type FilterToken = { op: string; text: string; neg: boolean; quoted: boolean; regex: boolean; flags: string };

/**
 * Splits an expression into AND tokens grouped by commas (OR groups); quotes keep spaces, !/>= prefixes may precede a quote.
 * A bare and or && is a space (AND), a bare or or || a comma (OR), any case (owner 2026-12-08: "instead of ' ' just
 * space ' and ' or ' && ' and instead of ', ' just ' or ' or ' || '"); quoted ("or") they are the words themselves
 */
function tokenizeFilter(input: string, type: ColType = 'string'): FilterToken[][] {
  const numeric = type === 'number' || type === 'percent' || type === 'currency';
  const groups: FilterToken[][] = [[]];
  let i = 0;
  const length = input.length;
  while (i < length) {
    const char = input[i];
    if (char === ' ' || char === '\t') { i += 1; continue; }
    if (char === ',') { groups.push([]); i += 1; continue; }
    let neg = false;
    if (char === '!') { neg = true; i += 1; }
    let prefix = '';
    const op = /^(>=|<=|!=|==|=|>|<|\^)/.exec(input.slice(i));
    if (op) { prefix = op[1]; i += prefix.length; }
    let text = '';
    let quoted = false;
    let regex = false;
    let flags = '';
    if (input[i] === '"' || input[i] === "'") {
      const quote = input[i];
      quoted = true;
      i += 1;
      while (i < length && input[i] !== quote) { text += input[i]; i += 1; }
      if (i < length) i += 1;
    } else if (input[i] === '/' && prefix === '') {
      const end = input.indexOf('/', i + 1);
      if (end > i) {
        regex = true;
        text = input.slice(i + 1, end);
        i = end + 1;
        while (i < length && /[a-z]/i.test(input[i])) { flags += input[i]; i += 1; }
      }
    }
    if (!quoted && !regex) {
      while (i < length && input[i] !== ' ' && input[i] !== '\t' && (input[i] !== ',' || numeric && isThousandsComma(text, input.slice(i)))) { text += input[i]; i += 1; }
    }
    const word = !neg && prefix === '' && !quoted && !regex ? text.toLowerCase() : '';
    if (word === 'and' || word === '&&') continue;
    if (word === 'or' || word === '||') { groups.push([]); continue; }
    const token = { op: prefix, text, neg, quoted, regex, flags };
    if (token.text !== '' || token.op !== '' || token.neg || token.quoted || token.regex) groups[groups.length - 1].push(token);
  }
  return groups.filter(group => group.length > 0);
}

type Interval = { lo: number; hi: number };
type Condition =
  | { kind: 'empty'; neg: boolean }
  | { kind: 'text'; mode: 'contains' | 'exact' | 'starts' | 'ends' | 'regex'; value: string; re: RegExp | null; neg: boolean }
  | { kind: 'cmp'; op: '=' | '>' | '>=' | '<' | '<=' | 'range'; a: Interval | null; b: Interval | null; aOpen: boolean; bOpen: boolean; temporal: boolean; neg: boolean };

type CompiledFilter = { ok: true; test: (num: number, text: string) => boolean } | { ok: false; error: string };

function startOfUtcDay(ms: number): number {
  return Math.floor(ms / FILTER_DAY_MS) * FILTER_DAY_MS;
}

/**
 * The wall clock of the browser as UTC milliseconds, the way a written date or time is read: at 20:30 in New York the
 * words today, yesterday and now mean the New York day and hour, not the UTC ones (already tomorrow there)
 */
function wallClockNow(at: Date = new Date()): number {
  return at.getTime() - at.getTimezoneOffset() * 60000;
}

/** A UTC midnight moved by whole months; a day the month does not have is its last day (March 31 minus 1 month is February 28). */
function shiftMonths(ms: number, months: number): number {
  const date = new Date(ms);
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, lastDay));
  return date.getTime();
}

/** A written date or time as the half-open interval [lo, hi) it denotes (2024 is the whole year); null when it is not valid for the column type. */
function temporalInterval(text: string, type: ColType, now: number): Interval | null {
  const word = text.trim().toLowerCase();
  if (type === 'time') {
    if (word === 'now') { const t = (now % FILTER_DAY_MS) / 1000; return { lo: t, hi: t + 1 }; }
    const t = parseTimePart(word);
    if (!Number.isFinite(t)) return null;
    return { lo: t, hi: t + (/^\d{1,2}:\d{2}(?:\s*[ap]m)?$/.test(word) ? 60 : 1) };
  }
  const today = startOfUtcDay(now);
  if (word === 'now') return { lo: now, hi: now + 1 };
  if (word === 'today') return { lo: today, hi: today + FILTER_DAY_MS };
  if (word === 'yesterday') return { lo: today - FILTER_DAY_MS, hi: today };
  if (word === 'tomorrow') return { lo: today + FILTER_DAY_MS, hi: today + 2 * FILTER_DAY_MS };
  const relative = /^([+-]?)(\d+)\s*([dwmy])$/.exec(word);
  if (relative) {
    const amount = (relative[1] === '-' ? -1 : 1) * Number(relative[2]);
    const unit = relative[3];
    const lo = unit === 'd' ? today + amount * FILTER_DAY_MS : unit === 'w' ? today + amount * 7 * FILTER_DAY_MS : shiftMonths(today, unit === 'm' ? amount : amount * 12);
    return { lo, hi: lo + FILTER_DAY_MS };
  }
  let m = /^(\d{4})$/.exec(word);
  if (m) return { lo: utcMs(Number(m[1]), 1, 1), hi: utcMs(Number(m[1]) + 1, 1, 1) };
  m = /^(\d{4})[-/.](\d{1,2})$/.exec(word);
  if (m) {
    const year = Number(m[1]);
    const month = Number(m[2]);
    if (month < 1 || month > 12) return null;
    return { lo: utcMs(year, month, 1), hi: month === 12 ? utcMs(year + 1, 1, 1) : utcMs(year, month + 1, 1) };
  }
  const temporal = parseTemporal(text);
  if (!temporal || temporal.kind === 'time') return null;
  if (temporal.kind === 'date') return { lo: temporal.value, hi: temporal.value + FILTER_DAY_MS };
  if (type === 'date') { const day = startOfUtcDay(temporal.value); return { lo: day, hi: day + FILTER_DAY_MS }; }
  return { lo: temporal.value, hi: temporal.value + (/\d{1,2}:\d{2}:\d{2}/.test(text) ? 1000 : 60000) };
}

/** A written number as an interval: [value - half, value + half) for equality (matches the precision it was written with), the exact point otherwise. */
function numericInterval(text: string): Interval | null {
  const magnitude = parseMagnitude(text);
  if (!magnitude) return null;
  const half = 0.5 * 10 ** -magnitude.decimals * magnitude.scale;
  return { lo: magnitude.value - half, hi: magnitude.value + half };
}

function pointOf(interval: Interval): number {
  return (interval.lo + interval.hi) / 2;
}

function compileCondition(token: FilterToken, type: ColType, now: number): Condition | string {
  const text = token.text;
  if (!token.quoted && !token.regex && token.op === '' && text === '?') return { kind: 'empty', neg: token.neg };
  if (type === 'string') {
    if (token.regex) {
      const flags = token.flags.replace(/[gy]/g, ''); // g and y keep a position between cells and skip matches
      try { return { kind: 'text', mode: 'regex', value: text, re: new RegExp(text, flags === '' ? 'i' : flags), neg: token.neg }; } catch { return `invalid regular expression /${text}/`; }
    }
    const lower = text.toLowerCase();
    if (token.op === '=' || token.op === '==') return { kind: 'text', mode: 'exact', value: lower, re: null, neg: token.neg };
    if (token.op === '^') return { kind: 'text', mode: 'starts', value: lower, re: null, neg: token.neg };
    if (token.op === '' && !token.quoted && lower.length > 1 && lower.endsWith('$')) return { kind: 'text', mode: 'ends', value: lower.slice(0, -1), re: null, neg: token.neg };
    return { kind: 'text', mode: 'contains', value: token.op + lower, re: null, neg: token.neg };
  }
  const temporal = type === 'date' || type === 'datetime' || type === 'time';
  const literal = (value: string): Interval | null => (temporal ? temporalInterval(value, type, now) : numericInterval(value));
  // a trailing + or - is an open range with its end included (owner 2026-12-08: "for 10.. should be 10+ and for <10
  // should be 10-", then 10- = ..10 so + and - differ only in direction): 10+ = 10.., 10- = ..10; with .. it is a range end
  const open = token.op === '' && !text.includes('..') ? /^(.+?)([+-])$/.exec(text) : null;
  if (open) {
    const end = literal(open[1]);
    if (!end) return `cannot read "${open[1]}" as ${COL_TYPE_NAMES[type]}`;
    return { kind: 'cmp', op: 'range', a: open[2] === '+' ? end : null, b: open[2] === '-' ? end : null, aOpen: false, bOpen: false, temporal, neg: token.neg };
  }
  // a range: both ends included, > before the start or < before the end leaves that end out (owner 2026-12-08:
  // ">5..9 ... more than 5 to 9 including or ..<6 ... until 6"); >= and <= are the included ends written out
  const range = token.op === '' || token.op === '>' || token.op === '>=' ? /^(.*?)\.\.(.*)$/.exec(text) : null;
  if (range && (range[1] !== '' || range[2] !== '')) {
    if (token.op !== '' && range[1] === '') return `"${token.op}" needs a start before ..`;
    const endOp = /^(<=|<)/.exec(range[2]);
    const end = endOp ? range[2].slice(endOp[1].length) : range[2];
    if (endOp && end === '') return `"${endOp[1]}" needs an end after ..`;
    const a = range[1] === '' ? null : literal(range[1]);
    const b = end === '' ? null : literal(end);
    if (range[1] !== '' && !a) return `cannot read "${range[1]}" as ${COL_TYPE_NAMES[type]}`;
    if (end !== '' && !b) return `cannot read "${end}" as ${COL_TYPE_NAMES[type]}`;
    return { kind: 'cmp', op: 'range', a, b, aOpen: token.op === '>', bOpen: endOp !== null && endOp[1] === '<', temporal, neg: token.neg };
  }
  const interval = literal(text);
  if (!interval) return `cannot read "${text}" as ${COL_TYPE_NAMES[type]}`;
  const op = token.op === '' || token.op === '==' ? '=' : token.op;
  if (op === '=' || op === '>' || op === '>=' || op === '<' || op === '<=') return { kind: 'cmp', op, a: interval, b: null, aOpen: false, bOpen: false, temporal, neg: token.neg };
  return `unknown operator "${token.op}"`;
}

function evalCondition(condition: Condition, type: ColType, num: number, text: string): boolean {
  if (condition.kind === 'empty') {
    const empty = type === 'string' ? isEmptyCell(text) : Number.isNaN(num);
    return condition.neg ? !empty : empty;
  }
  if (condition.kind === 'text') {
    let hit: boolean;
    if (condition.mode === 'exact') hit = text === condition.value;
    else if (condition.mode === 'starts') hit = text.startsWith(condition.value);
    else if (condition.mode === 'ends') hit = text.endsWith(condition.value);
    else if (condition.mode === 'regex' && condition.re) hit = condition.re.test(text);
    else hit = text.includes(condition.value);
    return condition.neg ? !hit : hit;
  }
  if (Number.isNaN(num)) return condition.neg;
  const a = condition.a;
  const b = condition.b;
  let hit = false;
  if (condition.op === 'range') {
    // a date or time end is a whole period: an included start counts from its first moment, a left out one after its last
    const afterStart = a === null || (condition.temporal ? num >= (condition.aOpen ? a.hi : a.lo) : condition.aOpen ? num > pointOf(a) : num >= pointOf(a));
    const beforeEnd = b === null || (condition.temporal ? num < (condition.bOpen ? b.lo : b.hi) : condition.bOpen ? num < pointOf(b) : num <= pointOf(b));
    hit = afterStart && beforeEnd;
  } else if (a) {
    if (condition.op === '=') hit = num >= a.lo && num < a.hi;
    else if (condition.temporal) hit = condition.op === '>' ? num >= a.hi : condition.op === '>=' ? num >= a.lo : condition.op === '<' ? num < a.lo : num < a.hi;
    else hit = condition.op === '>' ? num > pointOf(a) : condition.op === '>=' ? num >= pointOf(a) : condition.op === '<' ? num < pointOf(a) : num <= pointOf(a);
  }
  return condition.neg ? !hit : hit;
}

/** Compiles a filter expression for a column type. `text` passed to test() must be lower-case; `num` is NaN when unavailable. Null for an empty expression. */
function compileFilter(input: string, type: ColType, now: number = wallClockNow()): CompiledFilter | null {
  if (input.trim() === '') return null;
  const groups = tokenizeFilter(input, type);
  if (!groups.length) return null;
  const compiled: Condition[][] = [];
  for (const group of groups) {
    const conditions: Condition[] = [];
    for (const token of group) {
      const condition = compileCondition(token, type, now);
      if (typeof condition === 'string') return { ok: false, error: condition };
      conditions.push(condition);
    }
    compiled.push(conditions);
  }
  return { ok: true, test: (num: number, text: string) => compiled.some(group => group.every(condition => evalCondition(condition, type, num, text))) };
}


// =========================================================================
// 3c. Column filters: state, header badges, the filter row and its events
//     (the expression grammar and the type detection are in 3b above)
// =========================================================================

/**
 * One filterable column of a table. `key` is the sort key of the column header (the key passed to
 * sortHeader), `text` the cell text as the table shows it (also the sample for the type detection),
 * `value` the exact number behind a numeric cell (so a filter compares full precision, not the
 * rounded-sm text) and `extraClass` the classes of a horizontally pinned column.
 */
type FilterColumn = {
  key: string;
  label: string;
  numeric: boolean;
  text: (row: any) => string;
  value?: (row: any) => number | null | undefined;
  extraClass?: string;
};

const FILTER_STORAGE_PREFIX = 'victoryshares'; // the app's localStorage prefix: the same words that start THEME_KEY
const COLUMN_FILTERS_KEY = `${FILTER_STORAGE_PREFIX}-column-filters`;
const COLUMN_TYPES_KEY = `${FILTER_STORAGE_PREFIX}-column-types`;
const SHOW_FILTERS_KEY = `${FILTER_STORAGE_PREFIX}-show-filters`;
const STICKY_RANK_KEY = `${FILTER_STORAGE_PREFIX}-sticky-rank`;
const FILTER_DEBOUNCE_MS = 250;

/** scope (catalog, watchlist, holdings, history, distributions) -> column key -> expression / type chosen with the header badge */
const columnFilterState: { filters: Record<string, Record<string, string>>; typeOverrides: Record<string, Record<string, ColType>>; show: boolean; sticky: boolean } = { filters: {}, typeOverrides: {}, show: true, sticky: false }; // sticky: # = rank before the column filters

/** What the last render of a scope computed: the columns, the types in use and the detected types (header badges read it). */
const filterInfo: Record<string, { columns: FilterColumn[]; types: ColType[]; detected: ColType[] }> = {};

const filterTimers: Map<string, any> = new Map();
let suppressTableAnimation = false;

function filterStorageGet(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}

function filterStorageSet(key: string, value: string): void {
  try { localStorage.setItem(key, value); } catch { /* quota or private mode */ }
}

function filterStorageRemove(key: string): void {
  try { localStorage.removeItem(key); } catch { /* blocked storage */ }
}

/** Which set of filters belongs to the shown table; none for the overview and the empty states. */
function currentFilterScope(): string {
  if (state.activeTab === 'watchlist') return 'watchlist';
  if (isEtfCatalogTab(state.activeTab)) return 'catalog';
  const key = detailTabKey(state.activeTab);
  return isDetailTab(state.activeTab) && (key === 'holdings' || key === 'history' || key === 'distributions') ? key : '';
}

function filterExpressionFor(scope: string, key: string): string {
  const map = columnFilterState.filters[scope];
  return map && typeof map[key] === 'string' ? map[key] : '';
}

function typeOverrideFor(scope: string, key: string): ColType | undefined {
  const map = columnFilterState.typeOverrides[scope];
  return map ? map[key] : undefined;
}

/** Signature of a scope's filters and type overrides, for the memoized views. */
function columnFilterSig(scope: string): string {
  return JSON.stringify([columnFilterState.filters[scope] || {}, columnFilterState.typeOverrides[scope] || {}, startOfUtcDay(wallClockNow())]);
}

/**
 * Applies the column filters of a scope to rows and records the column types for the header. The
 * types are detected from `sample` (the rows before any search or filter), so a filter never changes
 * the type of its own column. A filter whose expression does not parse is ignored (the input shows why).
 */
function applyColumnFilters(scope: string, rows: any[], columns: FilterColumn[], sample: any[] = rows): any[] {
  const detected = columns.map(col => {
    const texts: string[] = [];
    for (let i = 0; i < sample.length && texts.length < TYPE_SAMPLE_SIZE; i++) {
      const text = col.text(sample[i]);
      if (!isEmptyCell(text)) texts.push(text);
    }
    return detectColType(texts);
  });
  const types = columns.map((col, i) => typeOverrideFor(scope, col.key) || detected[i]);
  filterInfo[scope] = { columns, types, detected };
  const active: Array<{ col: FilterColumn; type: ColType; test: (num: number, text: string) => boolean }> = [];
  columns.forEach((col, i) => {
    const expression = filterExpressionFor(scope, col.key);
    if (!expression.trim()) return;
    const compiled = compileFilter(expression, types[i]);
    if (compiled && compiled.ok) active.push({ col, type: types[i], test: compiled.test });
  });
  if (!active.length) return rows;
  return rows.filter(row => active.every(filter => {
    if (filter.type === 'string') return filter.test(NaN, filter.col.text(row).toLowerCase());
    const numeric = filter.type === 'number' || filter.type === 'percent' || filter.type === 'currency';
    if (numeric && filter.col.value) {
      const raw = filter.col.value(row);
      return filter.test(typeof raw === 'number' && Number.isFinite(raw) ? raw : NaN, '');
    }
    return filter.test(parseCellValue(filter.col.text(row), filter.type), '');
  }));
}

/** Columns of a header-driven sheet (holdings, history, distributions): the cells are the row's `col0..colN` strings. */
function sheetFilterColumns(headers: string[], numericHeaders: string[]): FilterColumn[] {
  return headers.map((header, index) => ({
    key: `col${index}`,
    label: header || `Col ${index + 1}`,
    numeric: numericHeaders.includes(header),
    text: (row: any) => String(row[`col${index}`] ?? ''),
  }));
}

function activeFilterCount(scope: string): number {
  const info = filterInfo[scope];
  const keys = info ? info.columns.map(col => col.key) : Object.keys(columnFilterState.filters[scope] || {});
  return keys.filter(key => filterExpressionFor(scope, key).trim() !== '').length;
}

/** Header badge with the column type (auto-detected or set by the user); click cycles the type, Shift+click returns to auto-detection. */
function typeBadgeHtml(scope: string, key: string, type: ColType, detected: ColType): string {
  const overridden = type !== detected;
  const title = `Column type: ${COL_TYPE_NAMES[type]} (${overridden ? 'set by you, detected: ' + COL_TYPE_NAMES[detected] : 'auto-detected'}). Click to cycle the type, Shift+click to return to auto-detection.`;
  return `<button type="button" data-type-col="${escapeHtml(key)}" data-filter-scope="${escapeHtml(scope)}" title="${escapeHtml(title)}" class="type-badge ${COL_TYPE_CLASSES[type]}${overridden ? ' is-override' : ''}">${COL_TYPE_LABELS[type]}</button>`;
}

/** The type badge of a column of the table being rendered (empty for tables without filters). */
function filterBadgeFor(key: string): string {
  const scope = currentFilterScope();
  const info = filterInfo[scope];
  if (!info) return '';
  const index = info.columns.findIndex(col => col.key === key);
  return index < 0 ? '' : typeBadgeHtml(scope, key, info.types[index], info.detected[index]);
}

/** The row of filter inputs under the column headers; a column whose expression does not parse shows the reason in red. */
function filterRowHtml(scope: string, info: { columns: FilterColumn[]; types: ColType[] }, leading: string): string {
  return `<tr class="filter-row">${leading}${info.columns.map((col, i) => {
    const expression = filterExpressionFor(scope, col.key);
    const active = expression.trim() !== '';
    const compiled = active ? compileFilter(expression, info.types[i]) : null;
    const error = compiled && !compiled.ok ? compiled.error : '';
    const help = `${error ? 'Cannot apply this filter: ' + error + '.\n' : ''}${COL_TYPE_HELP[info.types[i]]}`;
    return `<th class="filter-cell${col.extraClass ? ' ' + col.extraClass : ''}"><div class="filter-wrap"><input type="text" data-filter-col="${escapeHtml(col.key)}" data-filter-scope="${escapeHtml(scope)}" value="${escapeHtml(expression)}" placeholder="${escapeHtml(COL_TYPE_PLACEHOLDERS[info.types[i]])}" spellcheck="false" autocomplete="off" aria-label="Filter ${escapeHtml(col.label)}" title="${escapeHtml(help)}" class="filter-input${active ? ' is-active' : ''}${error ? ' is-invalid' : ''}" />${active ? `<button type="button" data-clear-filter="${escapeHtml(col.key)}" data-filter-scope="${escapeHtml(scope)}" class="filter-clear" title="Clear this filter" aria-label="Clear the ${escapeHtml(col.label)} filter">✕</button>` : ''}</div></th>`;
  }).join('')}</tr>`;
}

/** Called after a table head is written: adds the filter row for the shown scope (the catalog has the # and Use cells in front). */
function appendFilterRow(): void {
  const scope = currentFilterScope();
  const info = filterInfo[scope];
  if (!info || !columnFilterState.show) return;
  const leading = scope === 'catalog'
    ? '<th class="filter-cell"></th><th class="filter-cell catalog-sticky-col catalog-sticky-use"><div class="flex items-center justify-center gap-1 text-slate-400 dark:text-slate-500 text-[0.65rem] uppercase tracking-wider"><svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 4h18l-7 8v6l-4 2v-8z"/></svg>filter</div></th>'
    : '<th class="filter-cell"></th>';
  el.tableHead.insertAdjacentHTML('beforeend', filterRowHtml(scope, info, leading));
}

function renderFilterControls(): void {
  const button: any = document.getElementById('filters-btn');
  const badge: any = document.getElementById('filters-badge');
  const summary: any = document.getElementById('filters-summary');
  if (!button || !badge || !summary) return;
  const scope = currentFilterScope();
  const count = scope ? activeFilterCount(scope) : 0;
  button.disabled = !scope;
  button.setAttribute('aria-pressed', String(columnFilterState.show));
  summary.textContent = columnFilterState.show ? 'on' : 'off';
  badge.hidden = count === 0;
  badge.textContent = String(count);
  renderClearFilters();
  const rank: any = document.getElementById('rank-btn');
  const rankSummary: any = document.getElementById('rank-summary');
  if (!rank || !rankSummary) return;
  rank.disabled = !scope; // the overview has no column filters: its # is always 1..N
  rank.setAttribute('aria-pressed', String(columnFilterState.sticky));
  rankSummary.textContent = columnFilterState.sticky ? 'on' : 'off';
}

/** The filter row sticks right below the header row: tell the CSS how tall the first row is. */
function syncHeadHeight(): void {
  const first = el.tableHead.querySelector('tr');
  if (first) el.tableScroll.style.setProperty('--head-h', `${first.getBoundingClientRect().height}px`);
}

/** Re-renders after a filter change and puts the caret back into the filter input that was being edited. */
function rerenderKeepingFilterFocus(): void {
  withBusy('Applying the filter…', () => {
    const active: any = document.activeElement; // read when the work runs, so a key typed meanwhile keeps its caret
    const key = active && active.dataset ? active.dataset.filterCol : undefined;
    const scope = active && active.dataset ? active.dataset.filterScope : undefined;
    const caret = key !== undefined && typeof active.selectionStart === 'number' ? active.selectionStart : 0;
    suppressTableAnimation = true;
    render();
    suppressTableAnimation = false;
    if (key === undefined) return;
    const next: any = Array.from(el.tableHead.querySelectorAll('input[data-filter-col]')).find((node: any) => node.dataset.filterCol === key && node.dataset.filterScope === scope);
    if (next) { next.focus(); try { next.setSelectionRange(caret, caret); } catch { /* not a text input */ } }
  });
}

function persistColumnFilters(): void {
  const clean: Record<string, Record<string, string>> = {};
  Object.keys(columnFilterState.filters).forEach(scope => {
    const map = columnFilterState.filters[scope] || {};
    const keys = Object.keys(map).filter(key => typeof map[key] === 'string' && map[key].trim() !== '');
    if (keys.length) clean[scope] = Object.fromEntries(keys.map(key => [key, map[key]]));
  });
  if (Object.keys(clean).length) filterStorageSet(COLUMN_FILTERS_KEY, JSON.stringify(clean));
  else filterStorageRemove(COLUMN_FILTERS_KEY);
}

function persistColumnTypes(): void {
  const clean: Record<string, Record<string, ColType>> = {};
  Object.keys(columnFilterState.typeOverrides).forEach(scope => { if (Object.keys(columnFilterState.typeOverrides[scope] || {}).length) clean[scope] = columnFilterState.typeOverrides[scope]; });
  if (Object.keys(clean).length) filterStorageSet(COLUMN_TYPES_KEY, JSON.stringify(clean));
  else filterStorageRemove(COLUMN_TYPES_KEY);
}

function restoreColumnFilters(): void {
  const parse = (key: string): any => { try { return JSON.parse(filterStorageGet(key) || '{}') || {}; } catch { return {}; } };
  const saved = parse(COLUMN_FILTERS_KEY);
  const filters: Record<string, Record<string, string>> = {};
  if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
    Object.keys(saved).forEach(scope => {
      const map = saved[scope];
      if (!map || typeof map !== 'object' || Array.isArray(map)) return;
      const clean: Record<string, string> = {};
      Object.keys(map).forEach(key => { if (typeof map[key] === 'string' && map[key].trim() !== '') clean[key] = map[key]; });
      if (Object.keys(clean).length) filters[scope] = clean;
    });
  }
  columnFilterState.filters = filters;
  const savedTypes = parse(COLUMN_TYPES_KEY);
  const overrides: Record<string, Record<string, ColType>> = {};
  if (savedTypes && typeof savedTypes === 'object' && !Array.isArray(savedTypes)) {
    Object.keys(savedTypes).forEach(scope => {
      const map = savedTypes[scope];
      if (!map || typeof map !== 'object' || Array.isArray(map)) return;
      const clean: Record<string, ColType> = {};
      Object.keys(map).forEach(key => { if (ALL_COL_TYPES.includes(map[key])) clean[key] = map[key]; });
      if (Object.keys(clean).length) overrides[scope] = clean;
    });
  }
  columnFilterState.typeOverrides = overrides;
  columnFilterState.show = filterStorageGet(SHOW_FILTERS_KEY) !== 'false';
  columnFilterState.sticky = filterStorageGet(STICKY_RANK_KEY) === 'true'; // off unless chosen: anything else stored reads as off
}

function setFilter(scope: string, key: string, value: string): void {
  const next = { ...(columnFilterState.filters[scope] || {}) };
  if (value.trim() === '') delete next[key];
  else next[key] = value;
  columnFilterState.filters[scope] = next;
  persistColumnFilters();
  rerenderKeepingFilterFocus();
}

/** Typing applies the filter after a short pause (FILTER_DEBOUNCE_MS), also when the input loses focus meanwhile; Enter applies it at once (a re-render on blur-sm would swallow the click on a header). */
function scheduleFilter(scope: string, key: string, value: string): void {
  const id = `${scope}:${key}`;
  const pending = filterTimers.get(id);
  if (pending !== undefined) clearTimeout(pending);
  filterTimers.set(id, setTimeout(() => { filterTimers.delete(id); if (filterExpressionFor(scope, key) !== value) setFilter(scope, key, value); }, FILTER_DEBOUNCE_MS));
}

function flushFilter(scope: string, key: string, value: string): void {
  const id = `${scope}:${key}`;
  const pending = filterTimers.get(id);
  if (pending !== undefined) { clearTimeout(pending); filterTimers.delete(id); }
  if (filterExpressionFor(scope, key) !== value) setFilter(scope, key, value);
}

// ---- ui-std clear-filters: start (ui-std clear-filters-block.tsx, ported by clear-filters.ts) ----
// The Clear Filters pill (the pill of the ETFs hub and Stocks, after accounts ui/ClearFilters.tsx): it floats in the gap above the table
// box, takes no layout room, and shows while column filters (of hidden columns too) or the search narrow the shown table
const CLEAR_FILTERS_FADE_MS = 160;
let clearFiltersPill: { update(count: number): void } | null = null;

/** What the pill counts and clearShownFilters() takes out: the column header filters of the shown table and the search of the shown tab. */
function countFilters(columns: number, search: string): number {
  return columns + (search.trim() ? 1 : 0);
}

/** `button` starts hidden; with a count of 0 the label stays, so the fading pill keeps its number in the tooltip. */
function createClearFiltersPill(button: HTMLButtonElement, onClear: () => void): { update(count: number): void } {
  let leaving: ReturnType<typeof setTimeout> | undefined;
  button.addEventListener('click', onClear);
  return {
    update(count) {
      button.textContent = 'Clear Filters';
      const on = count > 0;
      if (on) button.title = `Clear all ${count} filters`;
      button.toggleAttribute('data-leaving', !on);
      button.tabIndex = on ? 0 : -1;
      if (on) button.removeAttribute('aria-hidden');
      else button.setAttribute('aria-hidden', 'true');
      if (on) {
        clearTimeout(leaving);
        leaving = undefined;
        button.hidden = false;
      } else if (!button.hidden && leaving === undefined) {
        leaving = setTimeout(() => { leaving = undefined; button.hidden = true; }, CLEAR_FILTERS_FADE_MS);
      }
    },
  };
}

function renderClearFilters(): void {
  const scope = currentFilterScope();
  clearFiltersPill?.update(countFilters(scope ? activeFilterCount(scope) : 0, currentQuery()));
}

/** Column filters of the shown table and the tab's search. Categories, sort, columns, the blacklist and the selection stay. */
function clearShownFilters(): void {
  filterTimers.forEach(timer => clearTimeout(timer));
  filterTimers.clear();
  const scope = currentFilterScope();
  if (scope) {
    columnFilterState.filters[scope] = {};
    persistColumnFilters();
  }
  el.searchInput.value = '';
  setCurrentQuery('');
  updateSearchClearBtn();
  renderBusy();
}

function bindClearFilters(): void {
  const button: any = document.getElementById('clear-filters-btn');
  if (button) clearFiltersPill = createClearFiltersPill(button, clearShownFilters);
}
// ---- ui-std clear-filters: end ----

/** Header badge click: next type in the cycle; Shift+click returns to auto-detection. */
function cycleColumnType(scope: string, key: string, reset: boolean): void {
  const info = filterInfo[scope];
  const index = info ? info.columns.findIndex(col => col.key === key) : -1;
  const detected: ColType = info && index >= 0 ? info.detected[index] : 'string';
  const current = typeOverrideFor(scope, key) || detected;
  const next = reset ? detected : ALL_COL_TYPES[(ALL_COL_TYPES.indexOf(current) + 1) % ALL_COL_TYPES.length];
  const map = { ...(columnFilterState.typeOverrides[scope] || {}) };
  if (next === detected) delete map[key];
  else map[key] = next;
  columnFilterState.typeOverrides[scope] = map;
  persistColumnTypes();
  renderBusy();
}

/** Filter inputs and type badges live in the table header (delegated: the header is rebuilt on every render). */
function bindColumnFilterEvents(): void {
  const filtersBtn: any = document.getElementById('filters-btn');
  if (filtersBtn) {
    filtersBtn.addEventListener('click', () => {
      columnFilterState.show = !columnFilterState.show;
      filterStorageSet(SHOW_FILTERS_KEY, String(columnFilterState.show));
      renderBusy();
    });
  }
  const rankBtn: any = document.getElementById('rank-btn');
  if (rankBtn) {
    rankBtn.addEventListener('click', () => {
      columnFilterState.sticky = !columnFilterState.sticky;
      filterStorageSet(STICKY_RANK_KEY, String(columnFilterState.sticky));
      renderBusy();
    });
  }
  bindClearFilters();
  el.tableHead.addEventListener('input', (event: any) => {
    const target = event.target;
    if (target && target.dataset && target.dataset.filterCol !== undefined) scheduleFilter(target.dataset.filterScope, target.dataset.filterCol, target.value);
  });
  el.tableHead.addEventListener('keydown', (event: any) => {
    const target = event.target;
    if (!target || !target.dataset || target.dataset.filterCol === undefined) return;
    if (event.key === 'Enter') { event.preventDefault(); flushFilter(target.dataset.filterScope, target.dataset.filterCol, target.value); }
    else if (event.key === 'Escape' && target.value !== '') { event.preventDefault(); event.stopPropagation(); flushFilter(target.dataset.filterScope, target.dataset.filterCol, ''); }
  });
  el.tableHead.addEventListener('click', (event: any) => {
    const target = event.target;
    if (!target || typeof target.closest !== 'function') return;
    const clear = target.closest('button[data-clear-filter]');
    if (clear) { event.stopPropagation(); flushFilter(clear.dataset.filterScope, clear.dataset.clearFilter, ''); return; }
    const badge = target.closest('button[data-type-col]');
    if (badge) { event.stopPropagation(); cycleColumnType(badge.dataset.filterScope, badge.dataset.typeCol, Boolean(event.shiftKey)); }
  });
}


// =========================================================================
// 3d. Column filters of this app's tables (the keys are the sort keys of the column headers)
// =========================================================================

const FUND_FILTER_COLUMNS: FilterColumn[] = [
  { key: 'ticker', label: 'Ticker', numeric: false, text: (fund: any) => String((fund.ticker) ?? ''), extraClass: 'catalog-sticky-col catalog-sticky-ticker' },
  { key: 'name', label: 'Fund Name', numeric: false, text: (fund: any) => fundNameText(fund.name, fund) },
  { key: 'category', label: 'Type', numeric: false, text: (fund: any) => String((categoryLabel(fund.category)) ?? '') },
  { key: 'navValue', label: 'NAV', numeric: true, text: (fund: any) => String((fund.nav || '—') ?? ''), value: (fund: any) => fund.navValue },
  { key: 'range52w', label: '52W Range', numeric: true, text: (fund: any) => range52wText(fund.range52w), value: (fund: any) => fund.range52w },
  { key: 'week52Low', label: '52W Low', numeric: true, text: (fund: any) => range52wPriceText(fund.week52Low), value: (fund: any) => fund.week52Low },
  { key: 'week52High', label: '52W High', numeric: true, text: (fund: any) => range52wPriceText(fund.week52High), value: (fund: any) => fund.week52High },
  { key: 'aumValue', label: 'Net Assets', numeric: true, text: (fund: any) => String((formatMoney(fund.aumValue)) ?? ''), value: (fund: any) => fund.aumValue },
  { key: 'terValue', label: 'Expense', numeric: true, text: (fund: any) => String((fund.ter || '—') ?? ''), value: (fund: any) => fund.terValue },
  { key: 'dividendYield', label: 'Dividend Yield', numeric: true, text: (fund: any) => String((formatPercent(fund.dividendYield)) ?? ''), value: (fund: any) => fund.dividendYield },
  { key: 'secYield', label: 'SEC Yield', numeric: true, text: (fund: any) => String((formatPercent(fund.secYield)) ?? ''), value: (fund: any) => fund.secYield },
  { key: 'dividendFrequency', label: 'Frequency', numeric: false, text: (fund: any) => String((fund.dividendFrequency || '—') ?? '') },
  { key: 'ytd', label: 'YTD Return', numeric: true, text: (fund: any) => String((formatPercent(fund.ytd)) ?? ''), value: (fund: any) => fund.ytd },
  { key: 'yr1', label: 'TR 1Y', numeric: true, text: (fund: any) => String((formatPercent(fund.yr1)) ?? ''), value: (fund: any) => fund.yr1 },
  { key: 'tr3y', label: 'TR 3Y', numeric: true, text: (fund: any) => String((formatPercent(fund.tr3y)) ?? ''), value: (fund: any) => fund.tr3y },
  { key: 'tr5y', label: 'TR 5Y', numeric: true, text: (fund: any) => String((formatPercent(fund.tr5y)) ?? ''), value: (fund: any) => fund.tr5y },
  { key: 'tr10y', label: 'TR 10Y', numeric: true, text: (fund: any) => String((formatPercent(fund.tr10y)) ?? ''), value: (fund: any) => fund.tr10y },
  { key: 'cagr3y', label: 'CAGR 3Y', numeric: true, text: (fund: any) => String((formatPercent(fund.cagr3y)) ?? ''), value: (fund: any) => fund.cagr3y },
  { key: 'cagr5y', label: 'CAGR 5Y', numeric: true, text: (fund: any) => String((formatPercent(fund.cagr5y)) ?? ''), value: (fund: any) => fund.cagr5y },
  { key: 'cagr10y', label: 'CAGR 10Y', numeric: true, text: (fund: any) => String((formatPercent(fund.cagr10y)) ?? ''), value: (fund: any) => fund.cagr10y },
  { key: 'si', label: 'SI Ann.', numeric: true, text: (fund: any) => String((formatPercent(fund.si)) ?? ''), value: (fund: any) => fund.si },
  { key: 'returnAsOf', label: 'Return As Of', numeric: false, text: (fund: any) => String((fund.returnAsOf || '—') ?? '') },
  { key: 'inceptionDate', label: 'Inception', numeric: false, text: (fund: any) => String((fund.inceptionDate || '—') ?? '') },
  { key: 'holdings', label: 'Holdings', numeric: true, text: (fund: any) => String((formatInteger(fund.holdings)) ?? ''), value: (fund: any) => fund.holdings },
  { key: 'history', label: 'History', numeric: true, text: (fund: any) => String((formatInteger(fund.history)) ?? ''), value: (fund: any) => fund.history },
  { key: 'asOfDate', label: 'As Of', numeric: false, text: (fund: any) => String((fund.asOfDate || '—') ?? '') },
];

const WATCHLIST_FILTER_COLUMNS: FilterColumn[] = [
  { key: 'symbol', label: 'Ticker', numeric: false, text: (row: any) => String(row.symbol ?? ''), extraClass: 'watchlist-sticky-col watchlist-sticky-ticker' },
  { key: 'name', label: 'Name', numeric: false, text: (row: any) => String(row.name ?? '') },
  { key: 'funds', label: 'ETFs', numeric: false, text: (row: any) => (Array.isArray(row.funds) ? row.funds.join(' ') : '') },
  { key: 'fundCount', label: '# ETFs', numeric: true, text: (row: any) => String(row.fundCount ?? ''), value: (row: any) => row.fundCount },
  { key: 'weightSum', label: 'Weight Sum', numeric: true, text: (row: any) => (typeof row.weightSum === 'number' ? `${row.weightSum.toFixed(3)}%` : ''), value: (row: any) => row.weightSum },
  { key: 'maxWeight', label: 'Max Weight', numeric: true, text: (row: any) => (typeof row.maxWeight === 'number' ? `${row.maxWeight.toFixed(3)}%` : ''), value: (row: any) => row.maxWeight },
  { key: 'identifier', label: 'Identifier', numeric: false, text: (row: any) => String(row.identifier ?? '') },
];

/**
 * ONE cached baseline of the shown table for the sticky rank: its rows after the top panel and the search, sorted,
 * before the column filters, with the rank of each row. Rebuilt only when the data, the search or the sort change.
 */
let baselineCache: { sig: string; source: unknown[]; all: any[]; rows: any[]; rank: Map<any, number> } | null = null;

/** Rows of a table as shown: the column filters only drop rows from the sorted baseline (order kept, no re-sort). */
function tableView(scope: string, columns: FilterColumn[], source: unknown[], extraSig: string, build: () => any[]): any[] {
  const sig = [scope, extraSig, state.sortKey, state.sortDir, currentQuery(), source.length].join('|');
  let cache = baselineCache;
  if (!cache || cache.sig !== sig || cache.source !== source) {
    const all = build();
    const rows = sortRows(filterRows(all));
    const rank = new Map<any, number>();
    rows.forEach((row, index) => rank.set(row, index + 1));
    cache = baselineCache = { sig, source, all, rows, rank };
  }
  return applyColumnFilters(scope, cache.rows, columns, cache.all);
}

/** Status suffix while the sticky rank is on. */
function rankHint(shown: number): string {
  return columnFilterState.sticky && shown && baselineCache ? ` # = rank among ${baselineCache.rows.length.toLocaleString('en-US')} before the column filters.` : '';
}

/** Number shown in the # column: the sticky rank, or the row number of the shown rows. */
function rowNumber(row: any, index: number): number {
  const rank = columnFilterState.sticky && baselineCache ? baselineCache.rank.get(row) : undefined;
  return rank === undefined ? index + 1 : rank;
}

/** Catalog rows as shown: the tab, the blacklist, the search, the sort and the column filters. */
function filteredCatalogFunds(): FundRow[] {
  return tableView('catalog', FUND_FILTER_COLUMNS, state.funds, `${Array.from(hiddenCategories).join(',')}#${Array.from(state.blacklist).join(',')}`, visibleFunds);
}

/** Sheet rows (holdings, history, distributions) as objects with the cells in col0..colN, as shown (search, sort, column filters). */
/** Row objects of a sheet are built once per source row and reused while pages are appended in place (see fetchNextSheetPage). */
const sheetRowObjects: WeakMap<string[][], any[]> = new WeakMap();

function sheetView(scope: string, headers: string[], sourceRows: string[][], numericHeaders: string[]): any[] {
  return tableView(scope, sheetFilterColumns(headers, numericHeaders), sourceRows, '', () => {
    let built = sheetRowObjects.get(sourceRows);
    if (!built || built.length > sourceRows.length) { built = []; sheetRowObjects.set(sourceRows, built); }
    for (let sourceIndex = built.length; sourceIndex < sourceRows.length; sourceIndex++) {
      const row = sourceRows[sourceIndex];
      const cells: Record<string, unknown> = { values: row, searchIndex: row.join(' ').toLowerCase(), rank: sourceIndex };
      for (let index = 0; index < headers.length; index++) cells[`col${index}`] = row[index] ?? '';
      built.push(cells);
    }
    return built.slice();
  });
}

// =========================================================================
// 3e. Columns menu: show or hide the columns of the ETF catalog table (the choice is remembered in localStorage)
// =========================================================================

// ---- one reusable multi-select popover (same component as the Stocks app) ----

type DropdownItem = { id: string; label: string; count: number; selected: boolean; badges?: string; locked?: boolean }; // locked: always selected, cannot be toggled

type Dropdown = { refresh(): void; open(query?: string): void; close(restoreFocus?: boolean): void; isOpen(): boolean };

type DropdownConfig = {
  trigger: any;
  panel: any;
  title: string; // "Exchanges"
  noun: string; // "exchanges", used in the search placeholder and the empty state
  unit: string; // what the row number counts: "stocks" or "columns"
  getItems(): DropdownItem[];
  /** Receives the complete new selection; the owner persists it and re-renders. */
  onChange(selected: Set<string>): void;
};

const DD_TICK = '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3.5 8.5 3 3 6-7"/></svg>';

/**
 * Accessible multi-select popover. Layout, top to bottom: search field (first
 * line, autofocused), bulk actions (All / Clear / Toggle / Reset),
 * counts + "Selected only", the scrollable option list. The selection lives in
 * the owner's state and is independent of the search text: the search only
 * decides which rows are visible, bulk actions touch only the visible rows and
 * merge with the rest, Reset restores "everything selected".
 * Keyboard (focus stays in the search input; combobox + aria-activedescendant):
 * Up/Down/PageUp/PageDown move, Enter toggles the active row (Shift+Enter =
 * Only), Space toggles while the search is empty, Ctrl/Cmd+A selects all visible,
 * Esc clears the search, then closes and refocuses the trigger. Typing on the
 * closed trigger opens the list with that text as the query. Under 640px the
 * panel is a bottom sheet with a backdrop (see .dd-panel in index.html).
 */
function createDropdown(cfg: DropdownConfig): Dropdown {
  const { trigger, panel } = cfg;
  const uid = panel.id;
  const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', cfg.title);
  panel.innerHTML = `
    <div class="dd-search">
      <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="9" cy="9" r="5.5"/><path d="m13.5 13.5 3.5 3.5"/></svg>
      <input type="text" class="dd-input" role="combobox" aria-expanded="true" aria-autocomplete="list" aria-controls="${uid}-list" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Search ${escapeHtml(cfg.noun)}..." aria-label="Search ${escapeHtml(cfg.noun)}" />
      <button type="button" class="dd-qclear" hidden aria-label="Clear search" tabindex="-1">✕</button>
      <button type="button" class="dd-close" aria-label="Close ${escapeHtml(cfg.title)}">✕</button>
    </div>
    <div class="dd-actions" role="group" aria-label="Bulk actions for the shown ${escapeHtml(cfg.noun)}">
      <button type="button" class="dd-act" data-act="all" title="Select every shown row (Ctrl/Cmd+A)">All</button>
      <button type="button" class="dd-act" data-act="none" title="Deselect every shown row">Clear</button>
      <button type="button" class="dd-act" data-act="toggle" title="Invert the selection of the shown rows">Toggle</button>
      <button type="button" class="dd-act" data-act="reset" title="Back to the default: everything selected, whatever the search">Reset</button>
    </div>
    <div class="dd-meta">
      <span class="dd-count" aria-live="polite"></span>
      <button type="button" class="dd-seltoggle" aria-pressed="false" title="Show only the rows selected so far">Selected only</button>
    </div>
    <div class="dd-list themed-scroll" id="${uid}-list" tabindex="-1" role="listbox" aria-multiselectable="true" aria-label="${escapeHtml(cfg.title)}"></div>`;
  const backdrop = document.createElement('div');
  backdrop.className = 'dd-backdrop';
  // Portal both to <body>: no ancestor stacking context or overflow can cover or clip the popover.
  document.body.appendChild(backdrop);
  document.body.appendChild(panel);
  const input: any = panel.querySelector('.dd-input');
  const list: any = panel.querySelector('.dd-list');
  const count: any = panel.querySelector('.dd-count');
  const qClear: any = panel.querySelector('.dd-qclear');
  const selToggle: any = panel.querySelector('.dd-seltoggle');

  let isOpen = false;
  let query = '';
  let selectedOnly = false;
  let activeId: string | null = null;
  let shown: DropdownItem[] = [];
  let closeTimer: any = 0;

  const optionId = (index: number) => `${uid}-o${index}`;
  const inRoot = (node: any) => Boolean(node && (panel.contains(node) || trigger.contains(node) || backdrop.contains(node)));

  function matches(item: DropdownItem): boolean {
    if (selectedOnly && !item.selected) return false;
    const tokens = normalizeSearchText(query).split(/\s+/).filter(Boolean);
    if (!tokens.length) return true;
    const text = normalizeSearchText(item.label);
    return tokens.every(token => text.includes(token));
  }

  function paintActive(scroll: boolean): void {
    const rows: any[] = Array.from(list.querySelectorAll('.dd-opt'));
    let activeEl: any = null;
    rows.forEach(row => {
      const on = row.dataset.id === activeId;
      row.classList.toggle('is-active', on);
      if (on) activeEl = row;
    });
    if (activeEl) input.setAttribute('aria-activedescendant', activeEl.id);
    else input.removeAttribute('aria-activedescendant');
    if (scroll && activeEl) {
      const top = activeEl.offsetTop - list.offsetTop;
      if (top < list.scrollTop) list.scrollTop = top - 6;
      else if (top + activeEl.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = top + activeEl.offsetHeight - list.clientHeight + 6;
    }
  }

  function refresh(): void {
    const all = cfg.getItems();
    shown = all.filter(matches);
    if (!shown.some(item => item.id === activeId)) activeId = shown.length ? shown[0].id : null;
    const keepScroll = list.scrollTop;
    list.innerHTML = shown.length
      ? shown.map((item, i) => `
        <div class="dd-opt${item.count === 0 ? ' dd-zero' : ''}${item.locked ? ' dd-locked' : ''}" role="option" id="${optionId(i)}" data-id="${escapeHtml(item.id)}" aria-selected="${item.selected}"${item.locked ? ' aria-disabled="true" title="Always shown"' : ''}>
          <span class="dd-check">${DD_TICK}</span>
          <span class="dd-name" title="${escapeHtml(item.label)}">${escapeHtml(item.label)}</span>
          ${item.badges || ''}
          <span class="dd-num" title="${escapeHtml(cfg.unit)}">${item.count}</span>
          ${item.locked ? `<span class="dd-only dd-only-ghost" aria-hidden="true">Only</span>` : `<button type="button" class="dd-only" data-only tabindex="-1" aria-label="Only ${escapeHtml(item.label)}">Only</button>`}
        </div>`).join('')
      : `<div class="dd-empty">${selectedOnly && !query.trim() ? `Nothing selected` : `No ${escapeHtml(cfg.noun)} match “${escapeHtml(query.trim())}”`}</div>`;
    list.scrollTop = keepScroll;
    const selectedTotal = all.filter(item => item.selected).length;
    const narrowed = Boolean(query.trim()) || selectedOnly;
    count.textContent = `${selectedTotal} of ${all.length} selected${narrowed ? ` · ${shown.filter(item => item.selected).length} of ${shown.length} shown` : ''}`;
    qClear.hidden = !query;
    selToggle.setAttribute('aria-pressed', String(selectedOnly));
    selToggle.classList.toggle('is-on', selectedOnly);
    paintActive(false);
  }

  function apply(op: 'all' | 'none' | 'toggle' | 'reset' | 'flip' | 'only', id = ''): void {
    const all = cfg.getItems();
    let next = new Set(all.filter(item => item.selected).map(item => item.id));
    const visible = shown.map(item => item.id);
    if (op === 'all') visible.forEach(v => next.add(v));
    else if (op === 'none') visible.forEach(v => next.delete(v));
    else if (op === 'toggle') visible.forEach(v => { if (next.has(v)) next.delete(v); else next.add(v); });
    else if (op === 'reset') next = new Set(all.map(item => item.id));
    else if (op === 'flip') { if (next.has(id)) next.delete(id); else next.add(id); }
    else if (op === 'only') next = new Set([id]);
    all.forEach(item => { if (item.locked) next.add(item.id); }); // locked rows stay selected whatever the operation
    cfg.onChange(next);
    refresh();
  }

  function place(): void {
    panel.style.left = '';
    panel.style.top = '';
    panel.style.bottom = '';
    panel.style.maxHeight = '';
    if (window.matchMedia('(max-width: 639px)').matches) return; // bottom sheet, positioned by CSS
    const rect = trigger.getBoundingClientRect();
    const width = panel.offsetWidth;
    const natural = panel.offsetHeight;
    const below = window.innerHeight - rect.bottom - 16;
    const above = rect.top - 16;
    const flip = below < Math.min(natural, 360) && above > below;
    panel.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))}px`;
    panel.style.maxHeight = `${Math.max(180, flip ? above : below) - 8}px`;
    if (flip) {
      panel.style.top = 'auto';
      panel.style.bottom = `${window.innerHeight - rect.top + 8}px`;
      panel.style.transformOrigin = 'bottom left';
    } else {
      panel.style.top = `${rect.bottom + 8}px`;
      panel.style.transformOrigin = 'top left';
    }
  }

  function open(initialQuery = ''): void {
    if (isOpen) return;
    isOpen = true;
    clearTimeout(closeTimer);
    query = initialQuery;
    selectedOnly = false;
    input.value = initialQuery;
    const firstSelected = cfg.getItems().find(item => item.selected && matches(item));
    activeId = firstSelected ? firstSelected.id : null;
    refresh();
    panel.hidden = false;
    place();
    void panel.offsetWidth; // reflow so the transition starts from the closed state
    panel.classList.add('is-open');
    backdrop.classList.add('is-open');
    trigger.setAttribute('aria-expanded', 'true');
    input.focus({ preventScroll: true });
    input.setSelectionRange(input.value.length, input.value.length);
    const row: any = Array.from(list.querySelectorAll('.dd-opt')).find((r: any) => r.dataset.id === activeId);
    if (row) list.scrollTop = Math.max(0, row.offsetTop - list.offsetTop - list.clientHeight / 3);
    paintActive(false);
  }

  function close(restoreFocus = false): void {
    if (!isOpen) return;
    isOpen = false;
    panel.classList.remove('is-open');
    backdrop.classList.remove('is-open');
    trigger.setAttribute('aria-expanded', 'false');
    if (restoreFocus) trigger.focus({ preventScroll: true });
    clearTimeout(closeTimer);
    closeTimer = setTimeout(() => { if (!isOpen) panel.hidden = true; }, reduceMotion() ? 0 : 200);
  }

  function move(delta: number): void {
    if (!shown.length) return;
    const index = shown.findIndex(item => item.id === activeId);
    const next = index < 0 ? (delta > 0 ? 0 : shown.length - 1) : (index + delta + shown.length) % shown.length;
    activeId = shown[next].id;
    paintActive(true);
  }

  function setQuery(value: string): void {
    query = value;
    list.scrollTop = 0;
    refresh();
  }

  trigger.addEventListener('click', () => { if (isOpen) close(); else open(); });
  trigger.addEventListener('keydown', (event: any) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); open(); }
    else if (event.key.length === 1 && event.key !== ' ') { event.preventDefault(); open(event.key); }
  });
  input.addEventListener('input', () => setQuery(input.value));
  input.addEventListener('keydown', (event: any) => {
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'a') {
      event.preventDefault();
      apply('all');
      return;
    }
    switch (event.key) {
      case 'ArrowDown': event.preventDefault(); move(1); break;
      case 'ArrowUp': event.preventDefault(); move(-1); break;
      case 'PageDown': event.preventDefault(); move(8); break;
      case 'PageUp': event.preventDefault(); move(-8); break;
      case 'Enter':
        event.preventDefault();
        if (activeId !== null && shown.some(item => item.id === activeId)) apply(event.shiftKey ? 'only' : 'flip', activeId);
        break;
      case ' ':
        if (!input.value && activeId !== null) { event.preventDefault(); apply('flip', activeId); }
        break;
      case 'Escape':
        event.preventDefault();
        event.stopPropagation();
        if (input.value) { input.value = ''; setQuery(''); } else close(true);
        break;
      default:
    }
  });
  panel.addEventListener('keydown', (event: any) => {
    if (event.key === 'Escape' && event.target !== input) { event.preventDefault(); event.stopPropagation(); close(true); }
  });
  list.addEventListener('mousedown', (event: any) => event.preventDefault()); // keep focus in the search field
  list.addEventListener('pointermove', (event: any) => {
    const row = event.target.closest && event.target.closest('.dd-opt');
    if (row && row.dataset.id !== activeId) { activeId = row.dataset.id; paintActive(false); }
  });
  list.addEventListener('click', (event: any) => {
    const row = event.target.closest && event.target.closest('.dd-opt');
    if (!row) return;
    apply(event.target.closest('[data-only]') ? 'only' : 'flip', row.dataset.id);
  });
  qClear.addEventListener('mousedown', (event: any) => event.preventDefault());
  qClear.addEventListener('click', () => { input.value = ''; setQuery(''); input.focus(); });
  panel.querySelector('.dd-close').addEventListener('click', () => close(true));
  backdrop.addEventListener('click', () => close());
  selToggle.addEventListener('click', () => { selectedOnly = !selectedOnly; list.scrollTop = 0; refresh(); input.focus({ preventScroll: true }); });
  panel.querySelectorAll('[data-act]').forEach((button: any) => {
    button.addEventListener('click', () => apply(button.dataset.act));
  });
  panel.addEventListener('focusout', (event: any) => {
    if (isOpen && event.relatedTarget && !inRoot(event.relatedTarget)) close();
  });
  document.addEventListener('pointerdown', (event: any) => {
    if (isOpen && !inRoot(event.target)) close();
  });
  window.addEventListener('resize', () => { if (isOpen) place(); });
  window.addEventListener('scroll', () => { if (isOpen) place(); }, { passive: true, capture: true });
  // The panel lives at the end of <body>, so Tab at its edges hands focus back to the page order around the trigger.
  panel.addEventListener('keydown', (event: any) => {
    if (event.key !== 'Tab') return;
    const focusable = Array.from(panel.querySelectorAll('input, button')).filter((node: any) => node.tabIndex >= 0 && node.offsetParent !== null);
    if (!focusable.length) return;
    const edge = event.shiftKey ? focusable[0] : focusable[focusable.length - 1];
    if (event.target !== edge) return;
    event.preventDefault();
    close();
    if (event.shiftKey) { trigger.focus({ preventScroll: true }); return; }
    const page = Array.from(document.querySelectorAll('a[href], button, input, select, textarea, [tabindex]'))
      .filter((node: any) => !panel.contains(node) && node.tabIndex >= 0 && !node.disabled && (node.offsetParent !== null || node === trigger));
    const next: any = page[page.indexOf(trigger) + 1];
    if (next) next.focus();
  });

  return { refresh, open, close, isOpen: () => isOpen };
}

// ---- the Columns menu: Use and Ticker are listed but locked, everything else is optional ----

const COLUMN_VISIBILITY_KEY = `${FILTER_STORAGE_PREFIX}-hidden-columns`;
const CATALOG_LEADING_CELLS = 2; // the # cell and the Use cell stand in front of FUND_FILTER_COLUMNS

let hiddenColumns: Set<string> = new Set();
let columnsDd: Dropdown | null = null;
let columnsRoot: any = null;
let columnsStyle: any = null;

/** One row per column, first to last as in the table. */
function menuColumns(): Array<{ key: string; label: string; locked: boolean }> {
  return [{ key: 'use', label: 'Use', locked: true }]
    .concat(FUND_FILTER_COLUMNS.map(col => ({ key: col.key, label: col.label, locked: col.key === 'ticker' })));
}

function loadHiddenColumns(): void {
  try {
    const saved = JSON.parse(localStorage.getItem(COLUMN_VISIBILITY_KEY) || '[]');
    if (Array.isArray(saved)) hiddenColumns = new Set(saved.filter(key => typeof key === 'string' && menuColumns().some(col => col.key === key && !col.locked)));
  } catch {
    hiddenColumns = new Set();
  }
}

function persistHiddenColumns(): void {
  try {
    localStorage.setItem(COLUMN_VISIBILITY_KEY, JSON.stringify(Array.from(hiddenColumns)));
  } catch {
    // Storage is blocked: the choice lasts for this page only.
  }
}

/** Hidden cells are removed with CSS (header, filter row and body share the same cell positions), so sorting, filters, exports and Copy Tickers never change. */
function hiddenColumnsCss(): string {
  const selectors: string[] = [];
  FUND_FILTER_COLUMNS.forEach((col, index) => {
    if (col.key === 'ticker' || !hiddenColumns.has(col.key)) return;
    const position = index + CATALOG_LEADING_CELLS + 1;
    selectors.push(`#table-head > tr > :nth-child(${position}), #table-body > tr > :nth-child(${position})`);
  });
  return selectors.length ? `${selectors.join(',')}{display:none}` : '';
}

function columnMenuItems(): DropdownItem[] {
  return menuColumns().map((col, index) => ({ id: col.key, label: col.label, count: index + 1, selected: col.locked || !hiddenColumns.has(col.key), locked: col.locked }));
}

function renderColumnsButton(): void {
  const total = menuColumns().length;
  const shown = total - hiddenColumns.size;
  const summary: any = document.getElementById('columns-summary');
  const badge: any = document.getElementById('columns-badge');
  const button: any = document.getElementById('columns-btn');
  if (!summary || !badge || !button) return;
  summary.textContent = shown === total ? `${shown} of ${total}` : `${shown} selected`;
  badge.hidden = shown === total;
  badge.textContent = `${shown}/${total}`;
  button.classList.toggle('is-filtered', shown < total);
}

function applyColumnSelection(selected: Set<string>): void {
  hiddenColumns = new Set(menuColumns().filter(col => !col.locked && !selected.has(col.key)).map(col => col.key));
  persistHiddenColumns();
  withBusy('Updating the columns…', () => { if (columnsStyle) columnsStyle.textContent = hiddenColumnsCss(); });
  renderColumnsButton();
}

/** Builds the Columns button, its panel and the style element once, in front of the Filters button. */
function ensureColumnsMenu(): void {
  if (columnsRoot) return;
  const anchor: any = document.getElementById('filters-btn');
  if (!anchor || !anchor.parentNode) return;
  columnsStyle = document.createElement('style');
  columnsStyle.id = 'column-visibility-style';
  document.head.appendChild(columnsStyle);
  columnsRoot = document.createElement('div');
  columnsRoot.className = 'dd-root';
  columnsRoot.hidden = true;
  columnsRoot.innerHTML = `<button type="button" id="columns-btn" class="dd-trigger" aria-haspopup="dialog" aria-expanded="false" aria-controls="columns-panel" title="Choose the columns of the table"><span class="dd-label">Columns:</span><span class="dd-value" id="columns-summary">...</span><span class="dd-badge" id="columns-badge" hidden></span><svg class="dd-chev" viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 8 5 5 5-5"/></svg></button><div id="columns-panel" class="dd-panel" hidden></div>`;
  anchor.parentNode.insertBefore(columnsRoot, anchor);
  columnsDd = createDropdown({
    trigger: document.getElementById('columns-btn'),
    panel: document.getElementById('columns-panel'),
    title: 'Columns',
    noun: 'columns',
    unit: 'column position',
    getItems: columnMenuItems,
    onChange: applyColumnSelection,
  });
  renderColumnsButton();
}

/** on = the catalog table is shown: apply the hidden columns and show the menu; off = Watchlist or a detail tab, every cell is visible. */
function setCatalogColumnStyle(on: boolean): void {
  ensureColumnsMenu();
  if (columnsStyle) columnsStyle.textContent = on ? hiddenColumnsCss() : '';
  if (columnsRoot) columnsRoot.hidden = !on;
  if (!on && columnsDd) columnsDd.close();
}

loadHiddenColumns();

// =========================================================================
// 3f. Categories dropdown: replaces the category tabs; every category is selected by default (= All ETFs)
// =========================================================================

const HIDDEN_CATEGORIES_KEY = `${FILTER_STORAGE_PREFIX}-hidden-categories`;

let hiddenCategories: Set<string> = new Set();
let categoriesDd: Dropdown | null = null;
let categoriesRoot: any = null;

function loadHiddenCategories(): void {
  try {
    const saved = JSON.parse(localStorage.getItem(HIDDEN_CATEGORIES_KEY) || '[]');
    if (Array.isArray(saved)) hiddenCategories = new Set(saved.filter(name => typeof name === 'string'));
  } catch {
    hiddenCategories = new Set();
  }
}

function persistHiddenCategories(): void {
  try {
    localStorage.setItem(HIDDEN_CATEGORIES_KEY, JSON.stringify(Array.from(hiddenCategories)));
  } catch {
    // Storage is blocked: the choice lasts for this page only.
  }
}

/** True while some, but not all, asset classes are checked: only then the table is narrowed (all or none checked = All ETFs). */
function categoryFilterActive(): boolean {
  const all = uniqueCategories();
  const shown = all.filter(category => !hiddenCategories.has(category)).length;
  return shown > 0 && shown < all.length;
}

function categoryAllowed(category: string): boolean {
  return !categoryFilterActive() || !hiddenCategories.has(category);
}

function categoryItems(): DropdownItem[] {
  return uniqueCategories().map(category => ({
    id: category,
    label: categoryLabel(category),
    count: state.funds.filter(fund => fund.category === category && !state.blacklist.has(fund.ticker)).length,
    selected: !hiddenCategories.has(category),
  }));
}

function applyCategorySelection(selected: Set<string>): void {
  hiddenCategories = new Set(uniqueCategories().filter(category => !selected.has(category)));
  persistHiddenCategories();
  renderBusy();
}

function renderCategoriesButton(): void {
  const summary: any = document.getElementById('categories-summary');
  const badge: any = document.getElementById('categories-badge');
  const button: any = document.getElementById('categories-btn');
  if (!summary || !badge || !button) return;
  const all = uniqueCategories();
  const shown = all.filter(category => !hiddenCategories.has(category));
  const filtered = categoryFilterActive();
  summary.textContent = !filtered ? 'All' : shown.length === 1 ? categoryLabel(shown[0]) : `${shown.length} selected`;
  badge.hidden = !filtered;
  badge.textContent = `${shown.length}/${all.length}`;
  button.classList.toggle('is-filtered', filtered);
  if (categoriesRoot) categoriesRoot.hidden = all.length < 2;
}

/** Builds the Categories button and its panel once, right after the All ETFs pill. */
function ensureCategoriesMenu(): void {
  if (categoriesRoot) return;
  const anchor: any = document.getElementById('tabs-bar');
  if (!anchor || !anchor.parentNode) return;
  categoriesRoot = document.createElement('div');
  categoriesRoot.className = 'dd-root';
  categoriesRoot.hidden = true;
  categoriesRoot.innerHTML = `<button type="button" id="categories-btn" class="dd-trigger" aria-haspopup="dialog" aria-expanded="false" aria-controls="categories-panel" title="Show only some asset classes (All = every ETF)"><span class="dd-label">Asset classes:</span><span class="dd-value" id="categories-summary">...</span><span class="dd-badge" id="categories-badge" hidden></span><svg class="dd-chev" viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 8 5 5 5-5"/></svg></button><div id="categories-panel" class="dd-panel dd-panel-wide" hidden></div>`;
  anchor.parentNode.insertBefore(categoriesRoot, anchor.nextSibling);
  categoriesDd = createDropdown({
    trigger: document.getElementById('categories-btn'),
    panel: document.getElementById('categories-panel'),
    title: 'Asset classes',
    noun: 'asset classes',
    unit: 'ETFs',
    getItems: categoryItems,
    onChange: applyCategorySelection,
  });
}

loadHiddenCategories();


// ---- busy overlay: spinner over the table while heavy work blocks the page (same block in every app) ----

let busyCount = 0;

function setBusy(on: boolean, label = ''): void {
  busyCount = Math.max(0, busyCount + (on ? 1 : -1));
  const overlay: any = document.getElementById('busy-overlay');
  const text: any = document.getElementById('busy-label');
  if (on && label && text) text.textContent = label;
  if (overlay) overlay.hidden = busyCount === 0;
}

/** Shows the spinner (CSS delays it ~150 ms, so quick work never flashes it), lets it paint, then runs the blocking work. */
function withBusy(label: string, work: () => void): void {
  setBusy(true, label);
  requestAnimationFrame(() => setTimeout(() => {
    try {
      work();
      const scroller: any = document.getElementById('table-scroll');
      if (scroller) void scroller.offsetHeight; // layout of the new rows happens now, under the spinner
    } finally {
      requestAnimationFrame(() => setTimeout(() => setBusy(false), 0));
    }
  }, 0));
}

/** A user action that re-renders the whole table: the spinner shows while it runs (only if it takes longer than a blink). */
function renderBusy(keepRows = true, after?: () => void): void {
  withBusy('Updating the table…', () => {
    render(keepRows);
    if (after) after();
  });
}

// ---- 52-week range (owner 2026-10-29): index.json metrics week52Low, week52High, range52w, range52wClose, range52wAsOf, range52wSince, range52wBasis ----
// Shared block of .claude/tools/etfs/ui-std/range52w-block.tsx: never edit it in one repo. CSS: range52w.css.

/** A finite number or null (local copy, so the block needs nothing else from the app). */
function range52wNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = typeof value === 'number' ? value : Number(String(value).replace(/[$,%\s]/g, ''));
  return Number.isFinite(parsed) ? parsed : null;
}

/** The three sortable row fields from a row's metrics: spread them into the flattened table row. */
function range52wRowFields(metrics: any): { range52w: number | null; week52Low: number | null; week52High: number | null } {
  const m = metrics && typeof metrics === 'object' ? metrics : {};
  return { range52w: range52wNumber(m.range52w), week52Low: range52wNumber(m.week52Low), week52High: range52wNumber(m.week52High) };
}

/** `42.25%` (the `%` type of the column filters), or an em dash. */
function range52wText(value: unknown): string {
  const parsed = range52wNumber(value);
  return parsed === null ? '—' : `${parsed.toFixed(2)}%`;
}

/** A 52-week low or high as a share price: `$25.29`, `$1,234.50`, or an em dash. */
function range52wPriceText(value: unknown): string {
  const parsed = range52wNumber(value);
  return parsed === null ? '—' : `$${parsed.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** Tooltip: what the percent means, the close it is measured on, the range, the basis, and the note for a young fund. */
function range52wTitle(metrics: any): string {
  const m = metrics && typeof metrics === 'object' ? metrics : {};
  const position = range52wNumber(m.range52w);
  if (position === null) return '52-week range: not available (no price history, or the price did not move)';
  const lines = [
    `52-week range: ${range52wText(position)} (0% = at the 52-week low, 100% = at the 52-week high)`,
    `Close ${range52wPriceText(m.range52wClose)}${m.range52wAsOf ? ` on ${m.range52wAsOf}` : ''}`,
    `Low ${range52wPriceText(m.week52Low)}, high ${range52wPriceText(m.week52High)} (daily ${m.range52wBasis ? String(m.range52wBasis).toLowerCase() : 'close'} prices)`,
  ];
  if (m.range52wSince) lines.push(`Less than 52 weeks of history: range since ${m.range52wSince}`);
  return lines.join('\n');
}

/** The table cell: the percent as text (so sorting, filters and exports keep working) over a thin bar of the same value. */
function range52wCellHtml(metrics: any, tdClass: string): string {
  const m = metrics && typeof metrics === 'object' ? metrics : {};
  const position = range52wNumber(m.range52w);
  // a fund with less than 52 weeks of history gets an amber bar instead of a blue one; the text stays the bare percent
  const young = position !== null && m.range52wSince ? ' range52w-young' : '';
  const bar = position === null ? '' : ` range52w-cell${young}" style="--range52w:${Math.min(100, Math.max(0, position))}%`;
  return `<td class="${tdClass}${bar}" title="${escapeHtml(range52wTitle(m))}">${range52wText(position)}</td>`;
}
// ---- end of 52-week range ----

/**
 * Actions menu (owner 2026-11-14): the action buttons of the toolbar (Copy Tickers, Upload / Drop N-PORT XML where the app has it,
 * Export .csv, Export .txt, Clear, Blacklist) live in one ☰ menu at the right end of the toolbar (owner 2026-11-15; right of the
 * search on a phone). The buttons keep their ids
 * and their own click handlers: the menu only moves them into its panel, so Clear still opens its dialog, Export still downloads
 * and the file input still opens. Enter, Space or ArrowDown on ☰ opens the menu and focuses the first enabled item, the arrows,
 * Home and End move, Esc or Tab closes it (Esc returns focus to ☰), a click outside closes it. An item closes the menu when
 * clicked, except Copy Tickers (`data-am-keep`) so its "Copied!" feedback stays visible. Dragging a file over ☰ opens the menu
 * so the file can be dropped on the upload item. The panel moves to <body> (position: fixed under ☰, like the dropdown panels),
 * so no card or sticky wrapper clips it; its right edge lines up with the right edge of ☰ and it never leaves the window.
 */
function setupActionsMenu(): void {
  const trigger = document.getElementById('actions-btn');
  const panel = document.getElementById('actions-panel');
  if (!trigger || !panel || panel.dataset.amReady) return;
  panel.dataset.amReady = '1';
  document.body.appendChild(panel);
  const items = (): HTMLElement[] => Array.from(panel.querySelectorAll<HTMLElement>('[role="menuitem"]'));
  const enabled = (): HTMLElement[] => items().filter(item => !item.hasAttribute('disabled') && item.getAttribute('aria-disabled') !== 'true');
  const isOpen = (): boolean => !panel.hidden;
  const place = (): void => {
    const rect = trigger.getBoundingClientRect();
    const width = panel.offsetWidth;
    const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8));
    panel.style.left = `${Math.round(left)}px`;
    panel.style.top = `${Math.round(rect.bottom + 6)}px`;
    panel.style.maxHeight = `${Math.max(160, Math.round(window.innerHeight - rect.bottom - 16))}px`;
  };
  const focusItem = (index: number): void => {
    const list = enabled();
    if (!list.length) return;
    const i = ((index % list.length) + list.length) % list.length;
    list[i].focus();
  };
  const open = (focusFirst: boolean): void => {
    if (isOpen()) return;
    panel.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    place();
    requestAnimationFrame(() => panel.classList.add('is-open'));
    if (focusFirst) focusItem(0);
  };
  const close = (returnFocus: boolean): void => {
    if (!isOpen()) return;
    panel.classList.remove('is-open');
    panel.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    if (returnFocus) trigger.focus();
  };
  items().forEach(item => { item.tabIndex = -1; });
  trigger.addEventListener('click', () => { if (isOpen()) close(false); else open(false); });
  trigger.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowDown') {
      event.preventDefault();
      if (isOpen()) focusItem(0); else open(true);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      open(false);
      focusItem(-1);
    } else if (event.key === 'Escape' && isOpen()) {
      event.preventDefault();
      close(true);
    }
  });
  trigger.addEventListener('dragenter', () => open(false));
  panel.addEventListener('keydown', (event: KeyboardEvent) => {
    const list = enabled();
    const current = document.activeElement instanceof HTMLElement ? list.indexOf(document.activeElement) : -1;
    if (event.key === 'ArrowDown') { event.preventDefault(); focusItem(current + 1); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); focusItem(current < 0 ? -1 : current - 1); }
    else if (event.key === 'Home') { event.preventDefault(); focusItem(0); }
    else if (event.key === 'End') { event.preventDefault(); focusItem(-1); }
    else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(true); }
    else if (event.key === 'Tab') close(true);
    else if ((event.key === 'Enter' || event.key === ' ') && event.target instanceof HTMLElement && event.target.tagName !== 'BUTTON') {
      event.preventDefault();
      event.target.click(); // the upload item is a div: Enter and Space press it like a button
    }
  });
  // capture: the menu closes (focus back on ☰) before the item's own handler runs, so a dialog it opens returns focus to ☰
  panel.addEventListener('click', (event: MouseEvent) => {
    const item = event.target instanceof Element ? event.target.closest<HTMLElement>('[role="menuitem"]') : null;
    if (!item || item.hasAttribute('data-am-keep')) return;
    close(true);
  }, true);
  document.addEventListener('mousedown', (event: MouseEvent) => {
    const target = event.target instanceof Node ? event.target : null;
    if (isOpen() && target && !panel.contains(target) && !trigger.contains(target)) close(false);
  });
  window.addEventListener('resize', () => { if (isOpen()) place(); });
  window.addEventListener('scroll', () => { if (isOpen()) place(); }, true);
}
setupActionsMenu();

// =========================================================================
// 3. Theme & small helpers
// =========================================================================

// ---- ui-std theme: start (ui-std theme-block.tsx, ported by theme.ts) ----
// Pattern theme-toggle (.claude/docs/patterns/theme-toggle): one button cycles light -> dark -> system -> light.
// system follows the OS setting live and carries an "A" on the icon; the icon is the theme in use (sun = light, moon = dark).
// ?theme=dark|light in the address wins until the first click and is never saved (a page shown in a frame takes its host's theme).
// The boot script in index.html repeats themeIsDark() before the first paint; ui-std theme.test.ts keeps both in step
const DEFAULT_THEME_MODE = 'system';
const DARK_QUERY = '(prefers-color-scheme: dark)';

function isThemeMode(value: unknown): boolean {
  return value === 'light' || value === 'dark' || value === 'system';
}

function nextThemeMode(mode: string): string {
  return mode === 'light' ? 'dark' : mode === 'dark' ? 'system' : 'light';
}

function isDarkTheme(mode: string, systemDark: boolean): boolean {
  return mode === 'system' ? systemDark : mode === 'dark';
}

function themeIcon(mode: string, systemDark: boolean): { icon: string; auto: boolean } {
  return { icon: isDarkTheme(mode, systemDark) ? '🌙' : '☀️', auto: mode === 'system' };
}

function themeTitle(mode: string, systemDark: boolean): string {
  if (mode === 'light') return 'Light theme. Click: dark theme';
  if (mode === 'dark') return 'Dark theme. Click: system theme';
  return systemDark ? 'System theme, now dark. Click: light theme' : 'System theme, now light. Click: light theme';
}

function forcedTheme(search: string): string | null {
  let value: string | null = null;
  try { value = new URLSearchParams(search).get('theme'); } catch { value = null; }
  return value === 'dark' || value === 'light' ? value : null;
}

function readThemeMode(): string {
  try {
    const value = localStorage.getItem(THEME_KEY);
    return isThemeMode(value) ? String(value) : DEFAULT_THEME_MODE;
  } catch {
    return DEFAULT_THEME_MODE;
  }
}

function saveThemeMode(mode: string): void {
  try { localStorage.setItem(THEME_KEY, mode); } catch { /* blocked storage: the choice lives until reload */ }
}

const themeState = { mode: DEFAULT_THEME_MODE, systemDark: false, forced: forcedTheme(location.search) };
// called with the new look after it changed (Stocks redraws its ticker page and the frame inside it)
const themeListeners: Array<(dark: boolean) => void> = [];
// an app with translations replaces it (Stocks: text => t(text)); the English title is the key
let themeWords: (text: string) => string = text => text;

function themeIsDark(): boolean {
  return themeState.forced ? themeState.forced === 'dark' : isDarkTheme(themeState.mode, themeState.systemDark);
}

function paintTheme(dark: boolean): void {
  const root = document.documentElement;
  root.classList.toggle('dark', dark);
  root.style.backgroundColor = dark ? '#0f172a' : '#f8fafc';
  root.style.colorScheme = dark ? 'dark' : 'light';
}

function applyTheme(): void {
  const dark = themeIsDark();
  const root = document.documentElement;
  const changed = root.classList.contains('dark') !== dark;
  paintTheme(dark);
  root.dataset.themeMode = themeState.mode;
  const button = el.themeToggle;
  const icon = themeState.forced ? { icon: dark ? '🌙' : '☀️', auto: false } : themeIcon(themeState.mode, themeState.systemDark);
  const title = themeWords(themeState.forced ? (dark ? 'Dark theme. Click: system theme' : 'Light theme. Click: dark theme') : themeTitle(themeState.mode, themeState.systemDark));
  button.textContent = icon.icon;
  if (icon.auto) {
    const badge = document.createElement('span');
    badge.className = 'theme-auto';
    badge.setAttribute('aria-hidden', 'true');
    badge.setAttribute('data-auto', '');
    badge.textContent = 'A';
    button.appendChild(badge);
  }
  button.title = title;
  button.setAttribute('aria-label', title);
  button.setAttribute('data-theme-button', themeState.forced ? themeState.forced : themeState.mode);
  if (changed) themeListeners.forEach(listener => listener(dark));
}

function cycleTheme(): void {
  themeState.mode = themeState.forced ? nextThemeMode(themeState.forced) : nextThemeMode(themeState.mode);
  themeState.forced = null;
  saveThemeMode(themeState.mode);
  applyTheme();
}

function setupTheme(): void {
  themeState.mode = readThemeMode();
  let query: MediaQueryList | null = null;
  try { query = window.matchMedia(DARK_QUERY); } catch { query = null; }
  if (query) {
    themeState.systemDark = query.matches;
    query.addEventListener('change', event => { themeState.systemDark = event.matches; applyTheme(); });
  }
  // another tab of this app, or the investments shell, saved a mode under this app's key: follow it, write nothing
  window.addEventListener('storage', event => {
    if (event.key !== THEME_KEY || themeState.forced) return;
    themeState.mode = isThemeMode(event.newValue) ? String(event.newValue) : DEFAULT_THEME_MODE;
    applyTheme();
  });
  // paper is always light
  window.addEventListener('beforeprint', () => paintTheme(false));
  window.addEventListener('afterprint', () => applyTheme());
  el.themeToggle.addEventListener('click', cycleTheme);
  applyTheme();
}
// ---- ui-std theme: end ----

function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;',
  }[char] || char));
}

function numberOrNull(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string' || value.trim() === '' || value.trim() === '-') return null;
  const parsed = Number(value.replace(/[$,%\s,]/g, ''));
  return Number.isFinite(parsed) ? parsed : null;
}

function numberCell(value: unknown): string {
  const parsed = numberOrNull(value);
  return parsed === null ? '' : String(parsed);
}

function formatPercent(value: unknown): string {
  const parsed = numberOrNull(value);
  return parsed === null ? '—' : `${parsed.toFixed(2)}%`;
}

function formatDividendFrequency(value: unknown): string {
  const raw = String(value ?? '').trim();
  const normalized = raw.toLowerCase().replace(/[‐‑‒–—]/g, '-').replace(/\s+/g, ' ');
  if (!normalized || normalized === '-') return '00 - None';
  if (normalized === 'monthly') return '01 - Monthly';
  if (normalized === 'quarterly') return '04 - Quarterly';
  if (normalized === 'semi-annual' || normalized === 'semi-annually' || normalized === 'semiannual' || normalized === 'semiannually') return '06 - Semi-annually';
  if (normalized === 'annual' || normalized === 'annually') return '12 - Annually';
  if (normalized === 'none') return '00 - None';
  if (normalized === 'unknown') return '00 - Unknown';
  if (normalized === 'irregular') return '99 - Irregular';
  return raw;
}

function formatInteger(value: unknown): string {
  const parsed = numberOrNull(value);
  return parsed === null || parsed === 0 ? '—' : parsed.toLocaleString('en-US');
}

function formatMoney(value: unknown): string {
  const parsed = numberOrNull(value);
  if (parsed === null) return '—';
  if (Math.abs(parsed) >= 1e12) return `$${(parsed / 1e12).toFixed(2)}T`;
  if (Math.abs(parsed) >= 1e9) return `$${(parsed / 1e9).toFixed(2)}B`;
  if (Math.abs(parsed) >= 1e6) return `$${(parsed / 1e6).toFixed(2)}M`;
  if (Math.abs(parsed) >= 1e3) return `$${(parsed / 1e3).toFixed(2)}K`;
  return `$${parsed.toFixed(2)}`;
}

function sanitizeTicker(value: unknown): string {
  return String(value ?? '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
}

function normalizeSearchText(value: string): string {
  return value.trim().toLowerCase();
}

function getHeaderTooltip(header: string): string {
  if (!header) return '';
  if (COLUMN_TOOLTIPS[header]) return COLUMN_TOOLTIPS[header];
  const clean = String(header).trim();
  const keys = Object.keys(COLUMN_TOOLTIPS);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    if (key.toLowerCase() === clean.toLowerCase()) return COLUMN_TOOLTIPS[key];
  }
  return clean;
}

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {
    // Fall through to the legacy path.
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.focus();
  textarea.select();
  document.execCommand('copy');
  textarea.remove();
}

function downloadText(text: string, fileName: string, mime: string): void {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

const PLAIN_NUMBER = /^[+-]?[$€£¥]?(\d[\d,]*\.?\d*|\.\d+)(e[+-]?\d+)?[%x]?$/i; // -5, -1,234.50, -$1,234.50, -9.28E-7, +1.2%, -2x

/** Spreadsheet formula injection guard: a text cell that starts with = + - @ TAB or CR gets a leading apostrophe (plain numbers and the - or -- of an empty cell are left alone). */
function neutralizeFormula(value: string): string {
  return /^[=+\-@\t\r]/.test(value) && !/^--?$/.test(value) && !PLAIN_NUMBER.test(value) ? `'${value}` : value;
}

function toCsv(rows: string[][]): string {
  return rows
    .map(row => row.map(cell => {
      const value = neutralizeFormula(String(cell ?? ''));
      return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
    }).join(','))
    .join('\n');
}

function exportFileName(scope: string, extension: string): string {
  const stamp = new Date(wallClockNow()).toISOString().slice(0, 10); // the day of the browser clock
  return `victoryshares-${scope.toLowerCase().replace(/\s+/g, '-')}-${stamp}.${extension}`;
}

function setStatus(message: string, tone: 'info' | 'success' | 'error'): void {
  console.debug(`[${tone}] ${message}`);
}

// =========================================================================
// 4. Static API loading & paginated sheets (api/victoryshares/**, iShares-style)
// =========================================================================

const FETCH_TIMEOUT_MS = 30000; // index.json, meta.json and sheet pages (headers and body)

async function fetchJson(url: string, timeoutMs = FETCH_TIMEOUT_MS): Promise<any> {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller && timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const response = await fetch(url, { headers: { Accept: 'application/json' }, cache: 'no-cache', signal: controller ? controller.signal : undefined });
    if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
    return await response.json();
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

/** Flattens index.json month-end metrics onto the row so sorting works. */
function normalizeFundRow(fund: IndexFund): FundRow {
  const monthEnd = (fund.returns && fund.returns.monthEnd) || {};
  const metrics = fund.metrics || {};
  const row: any = {
    ...fund,
    ytd: monthEnd.ytd ?? null,
    yr1: metrics.tr1y ?? monthEnd.yr1 ?? null,
    yr3: monthEnd.yr3 ?? null,
    yr5: monthEnd.yr5 ?? null,
    yr10: monthEnd.yr10 ?? null,
    si: metrics.siAnn ?? monthEnd.sinceInception ?? null,
    tr3y: metrics.tr3y ?? null,
    tr5y: metrics.tr5y ?? null,
    tr10y: metrics.tr10y ?? null,
    cagr3y: metrics.cagr3y ?? monthEnd.yr3 ?? null,
    cagr5y: metrics.cagr5y ?? monthEnd.yr5 ?? null,
    cagr10y: metrics.cagr10y ?? monthEnd.yr10 ?? null,
    dividendYield: metrics.dividendYield ?? null,
    ...range52wRowFields(metrics),
    dividendFrequency: formatDividendFrequency(fund.distributions && fund.distributions.frequency ? fund.distributions.frequency : '—'),
    secYield: metrics.secYield ?? null, // VCM publishes it for nearly every fund.
    returnAsOf: monthEnd.asOfDate ?? null,
    searchIndex: '',
  };
  row.searchIndex = [
    fund.ticker, fund.name, fund.category, fund.ter, fund.nav, fund.aum,
    fund.exchange, fund.inceptionDate, fund.asOfDate, monthEnd.asOfDate,
    fund.distributions && fund.distributions.frequency, metrics.dividendYieldText, metrics.secYieldText,
    fund.cusip, fund.isin,
    closedFundText(row),
  ].map(value => String(value ?? '').toLowerCase()).join(' ');
  return row;
}

async function loadCatalog(): Promise<void> {
  setStatus('Loading VictoryShares ETF data from api/victoryshares/index.json…', 'info');
  const data = await fetchJson(INDEX_URL);
  state.funds = (data.funds || [])
    .map((fund: IndexFund) => normalizeFundRow(fund))
    .sort((a: FundRow, b: FundRow) => a.ticker.localeCompare(b.ticker));
  state.generatedAt = data.generatedAt || null;
  state.counts = data.counts || null;

  // A restored selection/blacklist must reference known funds only.
  state.blacklist = new Set(Array.from(state.blacklist).filter(ticker => state.funds.some(fund => fund.ticker === ticker)));
  state.selected = new Set(Array.from(state.selected).filter(ticker => state.funds.some(fund => fund.ticker === ticker) && !state.blacklist.has(ticker)));
  if (!state.activeFundTicker && state.selected.size) state.activeFundTicker = Array.from(state.selected)[0] || null;
  if (state.activeFundTicker && !state.selected.has(state.activeFundTicker)) {
    state.activeFundTicker = Array.from(state.selected)[0] || null;
  }

  el.searchInput.disabled = false;
  [el.copyBtn, el.exportCsvBtn, el.exportTxtBtn, el.resetBtn].forEach(button => { button.disabled = false; });
  applyRestoredTab();
  applySortForTab(state.activeTab);
  render();
  void ensureHoldingsForSelection();
  const activeTicker = state.activeFundTicker;
  if (activeTicker) {
    void loadFundMeta(activeTicker).then(meta => {
      if (meta && state.activeTab === 'detail:holdings') void ensureSheet('holdings', meta.holdings);
    });
  }
}

/**
 * meta.json requests are deduplicated per ticker while in flight: the
 * detail view and the background Watchlist loader share one request.
 * Catalog-only funds (no holdings, no history) short-circuit to null and
 * are cached as such; failed fetches are not cached so they can retry.
 */
async function loadFundMeta(ticker: string): Promise<any> {
  const cached = fundMetaCache.get(ticker);
  if (cached !== undefined) return cached;
  const inflight = metaInFlight.get(ticker);
  if (inflight) return inflight;
  const known = state.funds.find(fund => fund.ticker === ticker);
  if (known && !known.holdings && !known.history) {
    fundMetaCache.set(ticker, null); // catalog-only fund: no workbook exists
    return null;
  }
  const request = (async () => {
    try {
      const meta = await fetchJson(`./api/victoryshares/funds/${encodeURIComponent(ticker)}/meta.json`);
      metaFailures.delete(ticker);
      fundMetaCache.set(ticker, meta);
      return meta;
    } catch (error) {
      metaFailures.add(ticker);
      console.warn(`Failed to load meta.json for ${ticker}:`, error);
      return null;
    }
  })();
  metaInFlight.set(ticker, request.finally(() => metaInFlight.delete(ticker)));
  return metaInFlight.get(ticker);
}

function sheetKey(sheet: string): string {
  return `${state.activeFundTicker}:${sheet}`;
}

function resetSheetPaging(): void {
  sheetGeneration += 1;
}

async function fetchPage(ticker: string, pagePath: string): Promise<{ headers: string[]; rows: string[][] }> {
  const path = String(pagePath).replace(/^\.?\//, '');
  const page = await fetchJson(`./api/victoryshares/funds/${encodeURIComponent(ticker)}/${path}`);
  const headers: string[] = Array.isArray(page.headers) ? page.headers : [];
  const rows: any[] = Array.isArray(page.rows) ? page.rows : [];
  return { headers, rows: rows.map(row => headers.map((header, index) => String((Array.isArray(row) ? row[index] : row && row[header]) ?? ''))) }; // objects keyed by the header, or arrays in header order (iShares)
}

/** Loads the first page of a paginated sheet and prepares lazy appending. */
async function ensureSheet(sheet: 'holdings' | 'history', manifest: any): Promise<void> {
  const key = sheetKey(sheet);
  if (sheetState.has(key) || !manifest || !Array.isArray(manifest.pages) || !manifest.pages.length) return;
  sheetState.set(key, { headers: [], rows: [], nextPage: 0, manifest, loading: false });
  await loadNextSheetPage(sheet);
}

/**
 * Serializes page-load work per ticker: the detail-view pager and the
 * background Watchlist loader enqueue onto the same chain, and each unit of
 * work re-checks `nextPage` while holding the chain — so two rapid selection
 * updates can never fetch the same holdings page twice or skip one.
 */
function withTickerChain<T>(ticker: string, fn: () => Promise<T>): Promise<T> {
  const previous = holdingsChains.get(ticker) ?? Promise.resolve();
  const work = previous.then(fn, fn);
  holdingsChains.set(ticker, work.then(() => undefined, () => undefined));
  return work;
}

/** Fetches the next page of `entry`. The caller must already hold the
 *  per-ticker chain (loadAllHoldingsForTicker) or use appendSheetPage. */
async function fetchNextSheetPage(ticker: string, entry: SheetEntry): Promise<void> {
  if (entry.nextPage >= entry.manifest.pages.length) return;
  const page = await fetchPage(ticker, entry.manifest.pages[entry.nextPage]);
  if (!entry.headers.length && page.headers.length) entry.headers = page.headers;
  for (let i = 0; i < page.rows.length; i++) entry.rows.push(page.rows[i]); // in place: no O(n) copy per page, same array identity for the memoized views
  entry.nextPage += 1;
}

/** Enqueues the next page fetch of `entry` under the per-ticker chain (no-op when the manifest is exhausted). */
function appendSheetPage(ticker: string, entry: SheetEntry): Promise<void> {
  return withTickerChain(ticker, () => fetchNextSheetPage(ticker, entry));
}

async function loadNextSheetPage(sheet: 'holdings' | 'history'): Promise<void> {
  const key = sheetKey(sheet);
  const entry = sheetState.get(key);
  const ticker = state.activeFundTicker;
  if (!entry || !ticker || entry.loading || entry.nextPage >= entry.manifest.pages.length) return;
  entry.loading = true;
  renderStaticLoadSentinel();
  try {
    const generation = sheetGeneration;
    await appendSheetPage(ticker, entry);
    if (generation !== sheetGeneration) return;
    if (state.activeTab === `detail:${sheet}`) render();
  } catch (error) {
    console.error(`Failed to load ${ticker} ${sheet} page:`, error);
  } finally {
    entry.loading = false;
    renderStaticLoadSentinel();
  }
}

/** True while any selected ETF's holdings have not finished loading. */
function isHoldingsLoading(): boolean {
  for (const ticker of Array.from(state.selected)) {
    if (!holdingsComplete.has(ticker) && !holdingsFailed.has(ticker)) return true;
  }
  return false;
}

/**
 * Loads every holdings page of one ticker. Runs inside the per-ticker chain,
 * so it composes safely with the detail-view pager (shared cache entry, no
 * duplicate or skipped pages). Queued work for an ETF that was deselected in
 * the meantime is skipped; in-flight loads finish into the cache and are
 * ignored by the aggregation, which only reads the current selection.
 */
async function loadAllHoldingsForTicker(ticker: string): Promise<boolean> {
  return withTickerChain(ticker, async () => {
    if (!state.selected.has(ticker)) return false; // deselected while queued: resume on the next selection
    const meta = await loadFundMeta(ticker);
    if (!meta) {
      if (metaFailures.has(ticker)) throw new Error('meta.json unavailable');
      return true; // catalog-only fund: no holdings published
    }
    if (!meta.holdings || !Array.isArray(meta.holdings.pages) || !meta.holdings.pages.length) return true;
    const key = `${ticker}:holdings`;
    let entry = sheetState.get(key);
    if (!entry) {
      entry = { headers: [], rows: [], nextPage: 0, manifest: meta.holdings, loading: false };
      sheetState.set(key, entry);
    }
    while (entry.nextPage < entry.manifest.pages.length) {
      if (!state.selected.has(ticker)) return false; // deselected mid-load: the partial entry is kept and resumed later
      await fetchNextSheetPage(ticker, entry); // chain already held: no re-queue
    }
    return true;
  });
}

/**
 * Watchlist aggregation needs every holdings page of every selected ETF
 * (same pipeline as daggerok/iShares). Runs with bounded concurrency (6
 * funds at a time) so a whole-catalog selection cannot overload the static
 * feed; Watchlist holdings are cached under each fund's own key,
 * independent of the active fund.
 */
async function ensureHoldingsForSelection(): Promise<void> {
  holdingsFailed.forEach(ticker => { if (!state.selected.has(ticker)) holdingsFailed.delete(ticker); }); // deselect clears a failure: re-select retries
  const queue = Array.from(state.selected).filter(ticker => !holdingsComplete.has(ticker) && !holdingsInFlight.has(ticker) && !holdingsFailed.has(ticker));
  if (!queue.length) return;
  queue.forEach(ticker => holdingsInFlight.add(ticker));
  const workers = Array.from({ length: Math.min(HOLDINGS_CONCURRENCY, queue.length) }, async () => {
    for (;;) {
      const ticker = queue.shift();
      if (!ticker) break;
      try {
        if (await loadAllHoldingsForTicker(ticker)) holdingsComplete.add(ticker);
      } catch (error) {
        console.error(`Failed to load ${ticker} holdings:`, error);
        holdingsFailed.add(ticker);
      } finally {
        holdingsInFlight.delete(ticker);
        if (state.selected.size > 0) {
          // Keep the Watchlist tab label honest (Loading… -> N+ -> exact)
          // even while the user stays on another tab.
          if (state.activeTab === 'watchlist') scheduleWatchlistRefresh();
          else renderTabs();
        }
      }
    }
  });
  await Promise.all(workers);
  if (state.selected.size > 0) {
    if (state.activeTab === 'watchlist') renderWatchlistTable();
    renderTabs();
  }
}

/** Progressive Watchlist rerenders are throttled (~150 ms) while rows stream in. */
function scheduleWatchlistRefresh(): void {
  if (state.activeTab !== 'watchlist') return;
  if (watchlistRefreshTimer !== null) return;
  watchlistRefreshTimer = setTimeout(() => {
    watchlistRefreshTimer = null;
    if (state.activeTab === 'watchlist') { renderWatchlistTable(); renderTabs(); }
  }, 500);
}

function activeSheetTab(): 'holdings' | 'history' | null {
  if (state.activeTab === 'detail:holdings') return 'holdings';
  if (state.activeTab === 'detail:history') return 'history';
  return null;
}

function maybeLoadMoreRows(): void {
  const sheet = activeSheetTab();
  if (!sheet) return;
  if (growSheetChunk()) return; // loaded rows first, the network second
  void loadNextSheetPage(sheet);
}

/** Mounts the next SHEET_CHUNK of already loaded sheet rows; false when every filtered row is in the DOM. */
function growSheetChunk(): boolean {
  const sheet = activeSheetTab();
  if (!sheet || sheetRenderedCount + SHEET_CHUNK >= sheetShownTotal) return false;
  sheetRenderedCount += SHEET_CHUNK;
  renderDetailTable(sheet);
  renderStaticLoadSentinel();
  return true;
}

function renderStaticLoadSentinel(): void {
  const sheet = activeSheetTab();
  if (!sheet || !state.activeFundTicker) {
    el.staticLoadSentinel.classList.add('hidden');
    return;
  }
  const entry = sheetState.get(sheetKey(sheet));
  if (!entry) {
    el.staticLoadSentinel.classList.add('hidden');
    return;
  }
  const more = entry.nextPage < entry.manifest.pages.length || sheetRenderedCount + SHEET_CHUNK < sheetShownTotal;
  el.staticLoadSentinel.classList.toggle('hidden', !more);
  el.staticLoadStatus.textContent = entry.loading ? 'Loading more rows…' : more ? 'Scroll or click to load more rows…' : '';
}

// =========================================================================
// 5. Navigation tabs & tab switching
// =========================================================================

function categoryLabel(category: string): string {
  return category || 'ETF';
}

function uniqueCategories(): string[] {
  const categories = Array.from(new Set(state.funds.map(fund => fund.category).filter(Boolean)));
  return categories.sort((a, b) => b.length - a.length || a.localeCompare(b));
}

function visibleFunds(): FundRow[] {
  return state.funds.filter(fund => categoryAllowed(fund.category) && !state.blacklist.has(fund.ticker));
}

function getTabs(): TabInfo[] {
  const tabs: TabInfo[] = [];
  // The asset classes are a multi-select dropdown (3f), not tabs: All ETFs is the only catalog tab.
  tabs.push({ id: 'All', label: 'All ETFs', count: state.funds.filter(fund => categoryAllowed(fund.category) && !state.blacklist.has(fund.ticker)).length });
  return tabs;
}

function getSelectedTabs(): TabInfo[] {
  const tabs: TabInfo[] = [];
  const activeFund = getActiveFund();

  if (activeFund) {
    DETAIL_TABS.forEach(tab => {
      tabs.push({
        id: `detail:${tab.key}`,
        label: tab.key === 'overview' ? `${activeFund.ticker} ${tab.label}` : tab.label,
        count: getDetailCount(tab.key),
      });
    });
  }

  if (state.selected.size > 0) {
    const rowCount = watchlistTabCount();
    // While holdings are still loading, never show a misleading exact count:
    // "Loading…" (nothing aggregated yet) or "N+" (partial aggregation that
    // can only grow). The exact deduplicated count appears on completion.
    const count = isHoldingsLoading() ? (rowCount ? `${rowCount}+` : 'Loading…') : rowCount;
    tabs.push({ id: 'watchlist', label: 'Watchlist', count });
  }

  return tabs;
}

function getAllTabIds(): ActiveTab[] {
  return [...getTabs(), ...getSelectedTabs()].map(tab => tab.id);
}

function getActiveFund(): FundRow | null {
  if (!state.activeFundTicker || !state.selected.has(state.activeFundTicker)) return null;
  return state.funds.find(fund => fund.ticker === state.activeFundTicker) || null;
}

function getDetailCount(key: string): number {
  const activeFund = getActiveFund();
  if (!activeFund) return 0;
  if (key === 'holdings') return activeFund.holdings || 0;
  if (key === 'history') return activeFund.history || 0;
  if (key === 'distributions') {
    const meta = fundMetaCache.get(activeFund.ticker);
    return meta && meta.distributions && Array.isArray(meta.distributions.rows) ? meta.distributions.rows.length : 0;
  }
  return 0;
}

function ensureValidTab(): void {
  const tabIds = getAllTabIds();
  if (!tabIds.includes(state.activeTab)) {
    state.activeTab = 'All';
    applySortForTab(state.activeTab);
  }
}

function applyRestoredTab(): void {
  const tabIds = getAllTabIds();
  if (!tabIds.includes(state.activeTab)) state.activeTab = 'All';
  syncSearchInput();
}

/** The markup each tabs bar was last drawn with and the first element it made: renderTabButtons skips a bar whose markup did not change. */
const drawnTabs = new WeakMap<any, { html: string; first: any }>();
function renderTabs(): void {
  renderTabButtons(el.tabsBar, getTabs(), 0);
  ensureCategoriesMenu();
  renderCategoriesButton();
  categoriesDd?.refresh();
  const selectedTabs = getSelectedTabs();
  // The panel is always there, with the same buttons greyed out while nothing is selected, so the page does not jump when the first ETF is selected or the last one cleared.
  if (selectedTabs.length) renderTabButtons(el.selectedTabsBar, selectedTabs, 0);
  else {
    el.selectedTabsBar.classList.remove('hidden');
    el.selectedTabsBar.innerHTML = [...DETAIL_TABS.map(tab => tab.label), 'Watchlist'].map(label =>
      `<button type="button" disabled title="Select an ETF with Use to open this tab" class="ui-chip">${label}</button>`).join('');
  }
}

// ---- ui-std switch: start (ui-std switch-block.tsx, ported by switch.ts) ----
// Pattern switch-toggle (.claude/docs/patterns/switch-toggle): the All pill holds a switch (input role="switch" class="ui-switch").
// Some but not all selected -> mixed: the native indeterminate property puts the knob in the middle; a click turns it on (selects all).
// role="switch" has no mixed value, so the accessible name carries the count. allSwitchLabel is replaced by an app with its own words (Stocks)
type AllState = 'on' | 'mixed' | 'off';
/** The state of a "select all" switch from the number of selected items out of total. */
function allState(selected: number, total: number): AllState {
  if (total <= 0 || selected <= 0) return 'off';
  return selected >= total ? 'on' : 'mixed';
}
let allSwitchLabel: (label: string, selected: number, total: number) => string = (label, selected, total) => `${label}, ${selected} of ${total} selected`;
/** After the pills are drawn: mixed state and accessible name of #select-all-toggle in container (nothing when it has none). */
function syncAllSwitch(container: any, selected: number, total: number): void {
  const input = container.querySelector('#select-all-toggle');
  if (!input) return;
  const button = container.querySelector('button[data-tab="All"]');
  const label = String(button ? button.textContent : '').replace(/\s*\(\d[\d,.]*\)\s*$/, '').replace(/\s+/g, ' ').trim();
  input.indeterminate = allState(selected, total) === 'mixed';
  input.setAttribute('aria-label', allSwitchLabel(label, selected, total));
}
// ---- ui-std switch: end ----
function renderTabButtons(container: any, tabs: TabInfo[], minTabs = 1): void {
  container.classList.toggle('hidden', tabs.length <= minTabs);
  // All ETFs pill switch: on iff EVERY non-blacklisted catalog ETF is
  // selected (.every over the whole catalog, never a size comparison).
  const catalogFunds = state.funds.filter(fund => !state.blacklist.has(fund.ticker));
  const allSelected = catalogFunds.length > 0 && catalogFunds.every(fund => state.selected.has(fund.ticker));
  const html = tabs.map(tab => {
    // The All ETFs pill is lit only while no asset class narrows the table
    const isActive = tab.id === state.activeTab && (tab.id !== 'All' || !categoryFilterActive());
    const activeClasses = 'is-current';
    const inactiveClasses = '';
    if (tab.id === 'All') {
      return `
        <div class="ui-chip ${isActive ? activeClasses : inactiveClasses}">
          <input type="checkbox" role="switch" id="select-all-toggle" ${allSelected ? 'checked' : ''} class="ui-switch" title="Select / Deselect all ETFs" />
          <button data-tab="All" class="font-medium hover:underline focus:outline-hidden">
            ${escapeHtml(tab.label)} (${tab.count})
          </button>
        </div>
      `;
    }
    return `
      <button
        data-tab="${escapeHtml(tab.id)}"
        class="ui-chip ${isActive ? activeClasses : inactiveClasses}">
        ${escapeHtml(tab.label)}<span${container === el.selectedTabsBar ? ' class="lg:max-xl:hidden"' : ''}> (${tab.count})</span>
      </button>
    `;
  }).join('');
  // The holdings loader calls renderTabs() once per selected fund whose data arrives (330 times in 1.5 s after a select-all on First-Trust):
  // a pill replaced between mouse down and up lost the click, so an unchanged bar keeps its nodes. A changed markup or content written by
  // someone else (the first element is not the one drawn) redraws it
  const drawn = drawnTabs.get(container);
  const redraw = !drawn || drawn.html !== html || drawn.first !== container.firstElementChild;
  if (redraw) {
    container.innerHTML = html;
    drawnTabs.set(container, { html, first: container.firstElementChild });
  }
  const allToggle = container.querySelector('#select-all-toggle');
  if (allToggle) allToggle.checked = allSelected;
  syncAllSwitch(container, catalogFunds.filter(fund => state.selected.has(fund.ticker)).length, catalogFunds.length);
  if (!redraw) return;

  container.querySelectorAll('button[data-tab]').forEach((button: any) => {
    button.addEventListener('click', () => {
      const next = button.dataset.tab || 'All';
      // Transition guard: leave the current tab's search query saved before
      // the destination tab restores its own (never overwrite when staying
      // on the same tab, e.g. at boot before DOM hydration).
      if (state.activeTab && state.activeTab !== next) saveActiveTabQuery();
      state.activeTab = next;
      if (next === 'All' && hiddenCategories.size) { hiddenCategories = new Set(); persistHiddenCategories(); } // All ETFs clears the asset class selection
      // Coming back to a tab (e.g. All ETFs after visiting Watchlist) must
      // show the sort the user last chose there, not the tab default.
      applySortForTab(state.activeTab);
      resetSheetPaging();
      syncSearchInput();
      persistSiteState();
      render();
      maybeLoadMoreRows();
    });
  });

  const selectAllToggle = container.querySelector('#select-all-toggle');
  if (selectAllToggle) {
    selectAllToggle.addEventListener('change', (event: any) => {
      event.stopPropagation();
      // All ETFs pill: whole non-blacklisted catalog from any tab, no navigation.
      toggleAllCatalogEfts(Boolean(event.target.checked));
    });
    selectAllToggle.addEventListener('click', (event: any) => event.stopPropagation());
  }
}

function applyDefaultSortForTab(tab: ActiveTab): void {
  if (tab === 'watchlist') {
    state.sortKey = 'weightSum';
    state.sortDir = 'desc';
  } else if (tab === 'detail:overview') {
    state.sortKey = 'section';
    state.sortDir = 'asc';
  } else if (isEtfCatalogTab(tab)) {
    // Load order means nothing in the catalog: largest funds first.
    state.sortKey = 'aumValue';
    state.sortDir = 'desc';
  } else {
    // Holdings, History and Distributions arrive already ordered by the
    // source workbook (weight / date); keep the source order by default.
    state.sortKey = 'rank';
    state.sortDir = 'asc';
  }
}

/**
 * Restores the sort the user last chose on this tab (recorded on every
 * column-header click, persisted in localStorage) or falls back to the tab
 * default when the tab was never explicitly sorted.
 */
function applySortForTab(tab: ActiveTab): void {
  const remembered = state.sortByTab[tab];
  // a stored catalog sort on a column that no longer exists falls back to the default
  if (remembered && (!isEtfCatalogTab(tab) || FUND_FILTER_COLUMNS.some(col => col.key === remembered.key))) {
    state.sortKey = remembered.key;
    state.sortDir = remembered.dir;
    return;
  }
  applyDefaultSortForTab(tab);
}

/** Records the current sort as this tab's remembered sort. */
function rememberSortForCurrentTab(): void {
  state.sortByTab[state.activeTab] = { key: state.sortKey, dir: state.sortDir };
  persistTabSorts();
}

function tabLabel(tab: ActiveTab): string {
  const match = /^detail:(.+)$/.exec(tab);
  if (match) {
    const found = DETAIL_TABS.find(item => item.key === match[1]);
    return found ? found.label : tab;
  }
  return tab === 'watchlist' ? 'Watchlist' : categoryLabel(tab);
}

function isEtfCatalogTab(tab: ActiveTab): boolean {
  return tab === 'All' || uniqueCategories().includes(tab);
}

function isDetailTab(tab: ActiveTab): boolean {
  return /^detail:(overview|holdings|history|distributions)$/.test(tab);
}

function detailTabKey(tab: ActiveTab): string {
  const match = /^detail:(.+)$/.exec(tab);
  return match ? match[1] : 'overview';
}

// =========================================================================
// 6. Table rendering, sorting & tooltips
// =========================================================================

function render(keepRows = true): void {
  const anchor = captureViewAnchor();
  setCatalogColumnStyle(false);
  ensureValidTab();
  updateSearchClearBtn();
  renderTabs();
  renderBlacklistPanel();
  animateTableUpdate();
  if (state.activeTab === 'watchlist') renderWatchlistTable();
  else if (isDetailTab(state.activeTab)) renderDetailTable(detailTabKey(state.activeTab));
  else renderFundsTable();
  fitTableHeight();
  renderStaticLoadSentinel();
  renderFilterControls();
  syncHeadHeight();
  restoreViewAnchor(anchor, keepRows);
  applySavedView();
  renderTableActions();
  lastRenderedTab = state.activeTab;
}

function animateTableUpdate(): void {
  if (suppressTableAnimation) return;
  el.tableBody.classList.remove('table-content-enter');
  void el.tableBody.offsetWidth; // reflow to restart the animation
  el.tableBody.classList.add('table-content-enter');
}

// ---- keep the view where it was across re-renders (filter or search removed, columns changed) ----

type ViewAnchor = { tab: string; top: number; left: number; cols: number; col: number; colOffset: number; rows: { key: string; offset: number }[] };
let lastRenderedTab = '';

/** Right edge of the sticky leading columns: the first horizontally scrolling column starts here. */
/** The refresh animation of the table body moves every row by a few px for a moment: measure without it. */
function tbodyShift(): number {
  try { return new DOMMatrix(getComputedStyle(el.tableBody).transform).m42; } catch { return 0; }
}

function stickyEdge(): number {
  const box = el.tableScroll;
  const origin = box.getBoundingClientRect().left + box.clientLeft;
  let edge = origin;
  // from the CSS offset and width, not from the rect: a cell that has not stuck yet sits further right
  el.tableHead.querySelectorAll('tr:first-child th[class*="sticky-col"]').forEach((th: any) => {
    const left = parseFloat(getComputedStyle(th).left);
    if (Number.isFinite(left)) edge = Math.max(edge, origin + left + th.offsetWidth);
  });
  return edge;
}

/** Remembers the rows visible under the sticky header (with their offsets) and the first visible scrolling column. */
function captureViewAnchor(): ViewAnchor {
  const box = el.tableScroll;
  const boxRect = box.getBoundingClientRect();
  const headBottom = el.tableHead.getBoundingClientRect().bottom;
  const anchor: ViewAnchor = { tab: lastRenderedTab, top: box.scrollTop, left: box.scrollLeft, cols: 0, col: -1, colOffset: 0, rows: [] };
  for (const tr of Array.from(el.tableBody.rows) as any[]) {
    const rect = tr.getBoundingClientRect();
    if (rect.bottom <= headBottom) continue;
    if (rect.top >= boxRect.bottom || anchor.rows.length >= 40) break;
    const key = tr.dataset.key || tr.dataset.ticker;
    if (key) anchor.rows.push({ key, offset: rect.top - tbodyShift() - headBottom });
  }
  const cells = Array.from(el.tableHead.querySelectorAll('tr:first-child th')) as any[];
  const edge = stickyEdge();
  anchor.cols = cells.length;
  anchor.col = cells.findIndex(th => !/sticky-col/.test(th.className) && th.getBoundingClientRect().right > edge + 1);
  if (anchor.col >= 0) anchor.colOffset = cells[anchor.col].getBoundingClientRect().left - edge;
  return anchor;
}

/** Puts the first remembered row that still exists back at its old offset and the same column at its old place; falls back to the top when none of the visible rows survived. */
function restoreViewAnchor(anchor: ViewAnchor, keepRows: boolean): void {
  if (anchor.tab !== state.activeTab) return;
  const box = el.tableScroll;
  const headBottom = el.tableHead.getBoundingClientRect().bottom;
  if (keepRows && anchor.rows.length) {
    const byKey = new Map<string, any>();
    for (const tr of Array.from(el.tableBody.rows) as any[]) {
      const key = tr.dataset.key || tr.dataset.ticker;
      if (key) byKey.set(key, tr);
    }
    const hit = anchor.rows.find(row => byKey.has(row.key));
    box.scrollTop = hit ? box.scrollTop + byKey.get(hit.key).getBoundingClientRect().top - tbodyShift() - headBottom - hit.offset : 0;
  } else if (!keepRows) box.scrollTop = anchor.top;
  const cells = Array.from(el.tableHead.querySelectorAll('tr:first-child th')) as any[];
  if (anchor.col >= 0 && cells.length === anchor.cols) box.scrollLeft += cells[anchor.col].getBoundingClientRect().left - stickyEdge() - anchor.colOffset;
  else box.scrollLeft = anchor.left;
}

// ---- remember the view per tab across page loads and tab switches ----

const VIEW_KEY = THEME_KEY.replace(/-theme$/, '') + '-view';
type SavedView = Pick<ViewAnchor, 'rows' | 'col' | 'colOffset' | 'cols'>;
let savedViews: Record<string, SavedView> = {};
try {
  const stored = JSON.parse(localStorage.getItem(VIEW_KEY) || '{}');
  if (stored && typeof stored === 'object') savedViews = stored;
} catch { /* unreadable storage: start from the top */ }
const settledViewTabs = new Set<string>();
let saveViewTimer: any = 0;

/**
 * A tab is restored once its rows exist (in the hub: once every feed is loaded, otherwise rows keep arriving above the saved one)
 * and their height has stopped changing for a few frames: right after the first render the CDN styles are not applied yet,
 * so positions measured then would be wrong.
 */
const restoringViewTabs = new Set<string>();

function applySavedView(): void {
  const tab = state.activeTab;
  if (!el.tableBody.querySelector('tr[data-key], tr[data-ticker]')) return;
  const first = !settledViewTabs.has(tab);
  if (!first && lastRenderedTab === tab) return;
  if (restoringViewTabs.has(tab)) return;
  const saved = savedViews[tab];
  if (!saved || !Array.isArray(saved.rows)) { settledViewTabs.add(tab); return; }
  restoringViewTabs.add(tab);
  let lastHeight = -1;
  let stable = 0;
  let frames = 0;
  const step = (): void => {
    if (state.activeTab !== tab) { restoringViewTabs.delete(tab); return; }
    const row: any = el.tableBody.querySelector('tr[data-key], tr[data-ticker]');
    const height = row ? row.getBoundingClientRect().height : -1;
    stable = height === lastHeight ? stable + 1 : 0;
    lastHeight = height;
    if (stable < 3 && ++frames < 120) { requestAnimationFrame(step); return; }
    restoringViewTabs.delete(tab);
    settledViewTabs.add(tab);
    restoreViewAnchor({ tab, top: 1, left: 0, cols: saved.cols, col: saved.col, colOffset: saved.colOffset, rows: saved.rows }, true); // top > 0: a saved view is restored by its rows, only a live view at the very top stays there
  };
  requestAnimationFrame(step);
}

function saveView(): void {
  const tab = state.activeTab;
  if (!settledViewTabs.has(tab)) return;
  const anchor = captureViewAnchor();
  if (!anchor.rows.length) return;
  savedViews[tab] = { cols: anchor.cols, col: anchor.col, colOffset: anchor.colOffset, rows: anchor.rows.slice(0, 5) };
  try { localStorage.setItem(VIEW_KEY, JSON.stringify(savedViews)); } catch { /* quota or private mode */ }
}

el.tableScroll.addEventListener('scroll', () => { clearTimeout(saveViewTimer); saveViewTimer = setTimeout(saveView, 250); }, { passive: true });
window.addEventListener('pagehide', saveView);

function currentQuery(): string {
  return state.queryByTab[state.activeTab] || '';
}

function setCurrentQuery(value: string): void {
  if (value) state.queryByTab[state.activeTab] = value;
  else delete state.queryByTab[state.activeTab];
  persistSearches();
}

/** Transition guard: stores the current input text under the tab being left. */
function saveActiveTabQuery(): void {
  const query = (el.searchInput.value || '').trim();
  if (query) state.queryByTab[state.activeTab] = query;
  else delete state.queryByTab[state.activeTab];
  persistSearches();
}

/** 1-click clear button visibility: shown iff the input has text. */
function updateSearchClearBtn(): void {
  el.searchClearBtn.classList.toggle('hidden', !el.searchInput.value);
}

function syncSearchInput(): void {
  const query = currentQuery();
  if (document.activeElement !== el.searchInput && el.searchInput.value !== query) {
    el.searchInput.value = query;
  }
  syncSearchPlaceholder(isEtfCatalogTab(state.activeTab) ? '' : tabLabel(state.activeTab));
  updateSearchClearBtn();
}

function filterRows(rows: any[]): any[] {
  const query = normalizeSearchText(currentQuery());
  if (!query) return rows;
  return rows.filter(row => String(row.searchIndex || '').includes(query));
}

function sortValue(row: Record<string, unknown>, key: string): unknown {
  return row[key];
}

const SORT_COLLATOR = new Intl.Collator(undefined, { numeric: true });

type SortKeys = { empty: boolean; num: number | null; text: string; date: number };
type SortKeyed = SortKeys & { row: any };

/** The comparison keys of one cell, computed once per row (not once per comparison). */
function sortKeyOf(value: unknown): SortKeys {
  if (isEmptySortValue(value)) return { empty: true, num: null, text: '', date: NaN };
  const num = numberOrNull(value);
  const text = String(value ?? '');
  const date = num === null ? parseDatePart(text) : NaN;
  return { empty: false, num, text, date };
}

function sortRows(rows: any[]): any[] {
  if (state.sortKey === 'rank') return rows;
  const direction = state.sortDir === 'asc' ? 1 : -1;
  const key = state.sortKey;
  const keyed: SortKeyed[] = new Array(rows.length);
  for (let i = 0; i < rows.length; i++) keyed[i] = { row: rows[i], ...sortKeyOf(sortValue(rows[i], key)) };
  keyed.sort((a, b) => {
    if (a.empty || b.empty) return a.empty && b.empty ? 0 : a.empty ? 1 : -1; // unavailable values last in both directions
    let order: number;
    if (a.num !== null && b.num !== null) order = a.num - b.num;
    else if (!Number.isNaN(a.date) && !Number.isNaN(b.date)) order = a.date - b.date; // dates in any written form chronologically
    else order = SORT_COLLATOR.compare(a.text, b.text);
    return order * direction;
  });
  const out: any[] = new Array(keyed.length);
  for (let i = 0; i < keyed.length; i++) out[i] = keyed[i].row;
  return out;
}

function isEmptySortValue(value: unknown): boolean {
  return value === null || value === undefined || value === '' || value === '—' || value === '-' || (typeof value === 'number' && !Number.isFinite(value));
}

// `extraClass` is opt-in and only used by the All ETFs catalog for its
// horizontally pinned columns (`Use` + `Ticker`). Every other call site
// (Watchlist, Overview, Distributions, generic sheet views) omits it and
// renders exactly as before. See the `catalog-sticky-*` rules in index.html.
function sortHeader(label: string, key: string, numeric = false, extraClass = ''): string {
  const active = state.sortKey === key;
  const arrow = active ? (state.sortDir === 'asc' ? ' ↑' : ' ↓') : '';
  const align = numeric ? ' text-right' : '';
  const tooltip = getHeaderTooltip(label);
  return `<th class="py-3.5 px-4${align}${extraClass ? ' ' + extraClass : ''}" title="${escapeHtml(tooltip)}"><div class="flex items-center gap-1.5${numeric ? ' justify-end' : ''}"><button data-sort="${escapeHtml(key)}" title="${escapeHtml(tooltip)}" class="uppercase tracking-wider hover:text-blue-600 dark:hover:text-blue-400 focus:outline-hidden focus:text-blue-600 dark:focus:text-blue-400">${escapeHtml(label)}${arrow}</button>${filterBadgeFor(key)}</div></th>`;
}

const STICKY_RANK_TIP = 'Sticky rank: the position of the row in the table sorted by the current column, before the column filters. Column filters only hide rows, so the numbers keep gaps (1, 4, 7...); the sort, the search and the top panel (categories, blacklist) rank again. Sticky # off: 1..N of the shown rows.';

function indexHeader(): string {
  return `<th class="py-3.5 px-4 w-12 text-center" title="${escapeHtml(columnFilterState.sticky && currentFilterScope() ? STICKY_RANK_TIP : getHeaderTooltip('#'))}">#</th>`;
}

/**
 * The rows the catalog table actually renders: catalog tab + active search
 * filter + blacklist exclusion. This is the exact scope of the header Use
 * checkbox (checked state is `.every(...)` over these rows, never a
 * selection-size comparison).
 */
function visibleCatalogRows(): FundRow[] {
  return filteredCatalogFunds();
}

// Only the All ETFs catalog uses this header (single call site), so the
// horizontal pin is hard-coded here rather than parameterized.
function useHeader(): string {
  const rows = visibleCatalogRows();
  const allSelected = rows.length > 0 && rows.every(fund => state.selected.has(fund.ticker));
  return `<th class="catalog-sticky-col catalog-sticky-use py-3.5 px-4 w-20 text-center" title="${escapeHtml(getHeaderTooltip('Use'))}">
    <div class="inline-flex items-center justify-center gap-1">
      <input type="checkbox" id="select-all-checkbox" ${allSelected ? 'checked' : ''} class="ui-check" title="Select / Deselect all visible ETFs" />
      <span>Use</span>
    </div>
  </th>`;
}

function bindSortHeaders(): void {
  appendFilterRow();
  el.tableHead.querySelectorAll('button[data-sort]').forEach((button: any) => {
    button.addEventListener('click', () => {
      const key = button.dataset.sort || 'rank';
      if (state.sortKey === key) state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
      else {
        state.sortKey = key;
        state.sortDir = ['ticker', 'name', 'category', 'symbol', 'section', 'metric', 'identifier', 'label'].includes(key) ? 'asc' : 'desc';
      }
      rememberSortForCurrentTab();
      renderBusy(false);
    });
  });
}

function bindSelectAllCheckbox(): void {
  const checkbox = el.tableHead.querySelector('#select-all-checkbox');
  if (!checkbox) return;
  checkbox.addEventListener('change', (event: any) => {
    event.stopPropagation();
    // Header Use checkbox: strictly the visible (filtered) catalog rows.
    toggleVisibleSelection(Boolean(event.target.checked));
  });
  checkbox.addEventListener('click', (event: any) => event.stopPropagation());
}

function renderFundsTable(): void {
  setCatalogColumnStyle(true);
  const rows = filteredCatalogFunds();
  el.tableHead.innerHTML = `
    <tr>
      ${indexHeader()}
      ${useHeader()}
      ${sortHeader('Ticker', 'ticker', false, 'catalog-sticky-col catalog-sticky-ticker')}
      ${sortHeader('Fund Name', 'name')}
      ${sortHeader('Type', 'category')}
      ${sortHeader('NAV', 'navValue', true)}
      ${sortHeader('52W Range', 'range52w', true)}
      ${sortHeader('52W Low', 'week52Low', true)}
      ${sortHeader('52W High', 'week52High', true)}
      ${sortHeader('Net Assets', 'aumValue', true)}
      ${sortHeader('Expense', 'terValue', true)}
      ${sortHeader('Dividend Yield', 'dividendYield', true)}
      ${sortHeader('SEC Yield', 'secYield', true)}
      ${sortHeader('Frequency', 'dividendFrequency')}
      ${sortHeader('YTD Return', 'ytd', true)}
      ${sortHeader('TR 1Y', 'yr1', true)}
      ${sortHeader('TR 3Y', 'tr3y', true)}
      ${sortHeader('TR 5Y', 'tr5y', true)}
      ${sortHeader('TR 10Y', 'tr10y', true)}
      ${sortHeader('CAGR 3Y', 'cagr3y', true)}
      ${sortHeader('CAGR 5Y', 'cagr5y', true)}
      ${sortHeader('CAGR 10Y', 'cagr10y', true)}
      ${sortHeader('SI Ann.', 'si', true)}
      ${sortHeader('Return As Of', 'returnAsOf')}
      ${sortHeader('Inception', 'inceptionDate')}
      ${sortHeader('Holdings', 'holdings', true)}
      ${sortHeader('History', 'history', true)}
      ${sortHeader('As Of', 'asOfDate')}
    </tr>
  `;
  bindSortHeaders();
  bindSelectAllCheckbox();

  if (!rows.length) {
    el.tableBody.innerHTML = `<tr><td colspan="25" class="py-12 text-center text-slate-400 dark:text-slate-500">No ETFs match your search.</td></tr>`;
  } else {
    el.tableBody.innerHTML = rows.map((fund, index) => {
      const selected = state.selected.has(fund.ticker);
      return `
        <tr data-ticker="${escapeHtml(fund.ticker)}" class="hover:bg-slate-50 dark:hover:bg-slate-700/30 transition border-b border-slate-100 dark:border-slate-700/30 ${selected ? 'selected-row' : ''}">
          <td class="py-2.5 px-4 text-slate-400 dark:text-slate-500 text-xs text-center font-mono">${rowNumber(fund, index)}</td>
          <td class="catalog-sticky-col catalog-sticky-use py-2.5 px-4 text-center">
            <div class="inline-flex items-center justify-center gap-1.5">
              <input data-checkbox="${escapeHtml(fund.ticker)}" type="checkbox" ${selected ? 'checked' : ''} class="ui-check" aria-label="Use ${escapeHtml(fund.ticker)}" />
              <button data-blacklist="${escapeHtml(fund.ticker)}" class="w-4 h-4 rounded-sm text-slate-300 dark:text-slate-600 hover:text-rose-500 dark:hover:text-rose-400 leading-none transition" title="Blacklist ${escapeHtml(fund.ticker)} — hide it from All ETFs">✕</button>
            </div>
          </td>
          <td class="catalog-sticky-col catalog-sticky-ticker py-2.5 px-4 font-mono font-semibold text-blue-600 dark:text-blue-400">${escapeHtml(fund.ticker)}</td>
          <td class="py-2.5 px-4 text-slate-700 dark:text-slate-300 font-medium" title="${escapeHtml(fund.name)}">${escapeHtml(fund.name)}${closedBadgeHtml(fund)}</td>
          <td class="py-2.5 px-4 text-slate-600 dark:text-slate-300">${escapeHtml(categoryLabel(fund.category))}</td>
          <td class="py-2.5 px-4 text-right font-mono text-slate-700 dark:text-slate-300">${escapeHtml(fund.nav || '—')}</td>
          ${range52wCellHtml(fund.metrics, 'py-2.5 px-4 text-right font-mono text-slate-700 dark:text-slate-300')}
          <td class="py-2.5 px-4 text-right font-mono text-slate-700 dark:text-slate-300">${range52wPriceText(fund.week52Low)}</td>
          <td class="py-2.5 px-4 text-right font-mono text-slate-700 dark:text-slate-300">${range52wPriceText(fund.week52High)}</td>
          <td class="py-2.5 px-4 text-right font-mono text-slate-700 dark:text-slate-300">${formatMoney(fund.aumValue)}</td>
          <td class="py-2.5 px-4 text-right font-mono text-slate-700 dark:text-slate-300">${escapeHtml(fund.ter || '—')}</td>
          <td class="py-2.5 px-4 text-right font-mono text-slate-700 dark:text-slate-300">${formatPercent(fund.dividendYield)}</td>
          <td class="py-2.5 px-4 text-right font-mono text-slate-700 dark:text-slate-300">${formatPercent(fund.secYield)}</td>
          <td class="py-2.5 px-4 text-slate-700 dark:text-slate-300">${escapeHtml(fund.dividendFrequency || '—')}</td>
          <td class="py-2.5 px-4 text-right font-mono text-slate-700 dark:text-slate-300">${formatPercent(fund.ytd)}</td>
          <td class="py-2.5 px-4 text-right font-mono text-slate-700 dark:text-slate-300">${formatPercent(fund.yr1)}</td>
          <td class="py-2.5 px-4 text-right font-mono text-slate-700 dark:text-slate-300">${formatPercent(fund.tr3y)}</td>
          <td class="py-2.5 px-4 text-right font-mono text-slate-700 dark:text-slate-300">${formatPercent(fund.tr5y)}</td>
          <td class="py-2.5 px-4 text-right font-mono text-slate-700 dark:text-slate-300">${formatPercent(fund.tr10y)}</td>
          <td class="py-2.5 px-4 text-right font-mono text-slate-700 dark:text-slate-300">${formatPercent(fund.cagr3y)}</td>
          <td class="py-2.5 px-4 text-right font-mono text-slate-700 dark:text-slate-300">${formatPercent(fund.cagr5y)}</td>
          <td class="py-2.5 px-4 text-right font-mono text-slate-700 dark:text-slate-300">${formatPercent(fund.cagr10y)}</td>
          <td class="py-2.5 px-4 text-right font-mono text-slate-700 dark:text-slate-300">${formatPercent(fund.si)}</td>
          <td class="py-2.5 px-4 font-mono text-slate-600 dark:text-slate-400">${escapeHtml(fund.returnAsOf || '—')}</td>
          <td class="py-2.5 px-4 font-mono text-slate-600 dark:text-slate-400">${escapeHtml(fund.inceptionDate || '—')}</td>
          <td class="py-2.5 px-4 text-right font-mono text-slate-700 dark:text-slate-300">${formatInteger(fund.holdings)}</td>
          <td class="py-2.5 px-4 text-right font-mono text-slate-700 dark:text-slate-300">${formatInteger(fund.history)}</td>
          <td class="py-2.5 px-4 font-mono text-slate-600 dark:text-slate-400">${escapeHtml(fund.asOfDate || '—')}</td>
        </tr>
      `;
    }).join('');
  }


  renderCatalogStatus(rows);
}

/** Status line, ETF counter and subtitle of the catalog table: the part of the render that follows the selection. */
function renderCatalogStatus(rows: FundRow[]): void {
  const selected = state.selected.size;
  const queryText = currentQuery() ? ` matching “${currentQuery()}”` : '';
  const activeText = state.activeFundTicker ? ` Active ETF detail tabs are for ${state.activeFundTicker}.` : '';
  setStatus(`Showing ${rows.length} ETF${rows.length === 1 ? '' : 's'}${queryText}. Use the checkboxes in the “Use” column to select ETFs.${selected ? ` ${selected} selected.` : ' No ETFs selected yet.'}${activeText}${rankHint(rows.length)}`, selected ? 'success' : 'info');
  el.tickerCount.textContent = `${rows.length} ETFs`;
  renderSubtitle();
}

// - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - -

type HoldingPosition = { fund: string; name: string; identifier: string; weight: number; cells: Record<string, unknown> };

const MISSING_TOKENS = new Set(['', '-', '--', '—', '–', 'N/A', 'NA', 'NONE', 'NULL']);

/**
 * Treats blank / dash / N/A-style placeholders as missing. All-zero CUSIPs
 * (published as `000000000` verbatim by some EDGAR N-PORT filings) also count
 * as missing, so identifier-less rows fall through to the name instead of
 * collapsing into one garbage key.
 */
function cleanKeyPart(value: unknown): string {
  const text = String(value ?? '').trim();
  if (!text || MISSING_TOKENS.has(text.toUpperCase())) return '';
  if (/^0+$/.test(text)) return '';
  return text.toUpperCase();
}

// ---- security identity of a holding (ETF-C3): the Watchlist merges rows of one security, never rows that only share a ticker ----

/** Value of an identifier character: 0-9, then A-Z as 10..35, then the CUSIP extras * @ # (-1 for anything else). */
function idCharValue(c: string): number {
  return '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ*@#'.indexOf(c);
}

/** A 9-character CUSIP (or CINS) with a valid check digit. */
function isCusip(text: string): boolean {
  if (!/^[0-9A-Z*@#]{8}[0-9]$/.test(text)) return false;
  let sum = 0;
  for (let i = 0; i < 8; i++) {
    const value = idCharValue(text.charAt(i)) * (i % 2 ? 2 : 1);
    sum += Math.floor(value / 10) + (value % 10);
  }
  return (10 - (sum % 10)) % 10 === Number(text.charAt(8));
}

/** A 12-character ISIN: country, 9-character national code, Luhn check digit over the letters expanded to numbers. */
function isIsin(text: string): boolean {
  if (!/^[A-Z]{2}[0-9A-Z]{9}[0-9]$/.test(text)) return false;
  let digits = '';
  for (let i = 0; i < text.length; i++) digits += String(idCharValue(text.charAt(i)));
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let digit = Number(digits.charAt(digits.length - 1 - i));
    if (i % 2) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
  }
  return sum % 10 === 0;
}

/** A 7-character SEDOL (no vowels) with a valid check digit. */
function isSedol(text: string): boolean {
  if (!/^[0-9B-DF-HJ-NP-TV-Z]{6}[0-9]$/.test(text)) return false;
  const weights = [1, 3, 1, 7, 3, 9, 1];
  let sum = 0;
  for (let i = 0; i < 7; i++) sum += idCharValue(text.charAt(i)) * weights[i];
  return sum % 10 === 0;
}

/** A 12-character FIGI (BBG prefix, no vowels). */
function isFigi(text: string): boolean {
  return /^BBG[0-9B-DF-HJ-NP-TV-Z]{8}[0-9]$/.test(text);
}

const identifierKeyCache: Map<string, string[]> = new Map();

/**
 * Namespaced keys of one identifier cell (already cleaned and upper case), recognized by format and check digit whatever
 * column it came from (Vanguard's CUSIP column also holds SEDOLs and ISINs): `C:` CUSIP, `I:` ISIN, `F:` FIGI, `S:` SEDOL.
 * A U.S. or Canadian ISIN, or one built on a CINS, also gives its CUSIP, a British or Irish one its SEDOL, so brands that
 * publish different identifiers of one security still meet. All-digit CUSIPs and SEDOLs that lost a leading zero in a
 * spreadsheet are padded back. Anything else (cash lines, option symbols, swaps, internal codes) gives none.
 */
function identifierKeys(text: string): string[] {
  const cached = identifierKeyCache.get(text);
  if (cached) return cached;
  let keys: string[] = [];
  if (isFigi(text)) keys = [`F:${text}`];
  else if (isIsin(text)) {
    keys = [`I:${text}`];
    const national = text.slice(2, 11);
    if ((/^(US|CA)/.test(text) || /^[A-Z]/.test(national)) && isCusip(national)) keys.push(`C:${national}`);
    if (/^(GB|IE|GG|JE|IM)00/.test(text) && isSedol(text.slice(4, 11))) keys.push(`S:${text.slice(4, 11)}`);
  } else if (isCusip(text)) keys = [`C:${text}`];
  else if (/^\d{8}$/.test(text) && isCusip(`0${text}`)) keys = [`C:0${text}`];
  else if (isSedol(text)) keys = [`S:${text}`];
  else if (/^\d{6}$/.test(text) && isSedol(`0${text}`)) keys = [`S:0${text}`];
  identifierKeyCache.set(text, keys);
  return keys;
}

/** Cells that may hold a security identifier, in the order their values are tried. */
const SECURITY_ID_COLUMNS = ['CUSIP', 'ISIN', 'FIGI', 'SEDOL', 'Identifier', 'Security ID'];

/** Legal-form and share-class words dropped from a name before the ticker+name match. */
const NAME_NOISE_WORDS = ['INC', 'INCORPORATED', 'CORP', 'CORPORATION', 'CO', 'COMPANY', 'LTD', 'LIMITED', 'PLC', 'LLC', 'THE', 'CL', 'CLASS', 'COM', 'COMMON', 'STOCK', 'SHS', 'SHARES', 'ORD', 'NPV'];

const securityNameCache: Map<string, string> = new Map();

/** Name in one spelling for the ticker+name match: upper case, no punctuation or legal-form words (Apple Inc. = APPLE INC). */
function securityNameKey(name: string): string {
  const cached = securityNameCache.get(name);
  if (cached !== undefined) return cached;
  const key = name.toUpperCase().replace(/&/g, ' AND ').split(/[^A-Z0-9]+/).filter(word => word && NAME_NOISE_WORDS.indexOf(word) < 0).join(' ');
  securityNameCache.set(name, key);
  return key;
}

/** Asset classes of debt (bonds, notes, bills, loans, mortgage and asset-backed) in the brands' Asset Class or Asset Category cells, N-PORT codes included. */
const DEBT_CLASS = /\b(fixed income|bonds?|treasur\w*|debt|dbt|notes?|bills?|govt|government|municipal|muni|loans?|lon|mbs|abs|cmo|remic|agency|sovereign|yankee|mortgage|asset backed|fnma|fhlmc|gnma|umbs)\b/i;

const debtClassCache: Map<string, boolean> = new Map();

/** True for a debt row: a debt asset class, a coupon or a maturity date. Its ticker is the issuer's, so it never meets the issuer's stock by ticker and name. */
function isDebtRow(cells: Record<string, unknown>): boolean {
  const classes = [cells['Asset Class'], cells['Asset Category'], cells['Security Type'], cells.Type];
  for (let i = 0; i < classes.length; i++) {
    const text = String(classes[i] ?? '');
    if (!text) continue;
    let debt = debtClassCache.get(text);
    if (debt === undefined) {
      debt = DEBT_CLASS.test(text);
      debtClassCache.set(text, debt);
    }
    if (debt) return true;
  }
  const coupon = cleanKeyPart(cells.Coupon) || cleanKeyPart(cells['Coupon (%)']);
  if (coupon && Number.isFinite(Number(coupon.replace(/[%,\s]/g, '')))) return true;
  return /\d/.test(cleanKeyPart(cells.Maturity) || cleanKeyPart(cells['Maturity Date']));
}

/** Ticker in one spelling for the ticker+name match: BRK/B, BRK.B, BRK-B are one; U.S. exchange codes (AAPL UW, NVDA.O) are dropped. */
function securityTickerKey(ticker: string): string {
  return ticker.replace(/\.(O|N|OQ)$/, '').replace(/[\s./-]+/g, ' ').replace(/ (US|UN|UW|UQ|UR|UA|UP|UF|UV)$/, '').trim();
}

/** Watchlist identity of one holding row: `key` merges rows, `shown` is the Ticker cell, `ticker` the real ticker for Copy Tickers ('' when none). */
type SecurityKey = { key: string; shown: string; ticker: string };

/**
 * Groups holding rows (header -> cell, from object and array pages alike) into securities and returns each row's key.
 * Rows are one security when they share a CUSIP, ISIN, FIGI or SEDOL (`identifierKeys`). A row without one of those
 * is matched by its other identifier text (cash lines, option symbols), or else by ticker and name.
 * Ticker and name (plus debt or not: a bond carries its issuer's ticker) also join identified groups that publish
 * different identifier kinds (one brand only SEDOLs, another only CUSIPs), but only when no two groups of that ticker
 * and name disagree on a CUSIP, ISIN or SEDOL (FIGIs are not compared: VanEck publishes the composite FIGI of a stock,
 * Schwab another level of it), and a row without identifiers joins an identified group only when exactly one group has
 * its ticker and name. A ticker alone never merges anything: Vanguard's `T` on Treasuries stays apart from AT&T,
 * MRK GY from MRK, 000100 of Yuhan from 000100 of TCL. The key is the group's first identifier (CUSIP, else ISIN,
 * FIGI, SEDOL), the shown text its first ticker (else the identifier, else the name).
 */
function securityKeys(rows: Array<Record<string, unknown>>): SecurityKey[] {
  const count = rows.length;
  const parent: number[] = new Array(count);
  // per group root: the first CUSIP, ISIN, SEDOL and FIGI key seen in the group ('' = none)
  const cusip: string[] = new Array(count);
  const isin: string[] = new Array(count);
  const sedol: string[] = new Array(count);
  const figi: string[] = new Array(count);
  const strong: boolean[] = new Array(count);
  const primary: string[] = new Array(count);
  const pairs: string[] = new Array(count);
  const tickers: string[] = new Array(count);
  const names: string[] = new Array(count);
  const find = (index: number): number => {
    let root = index;
    while (parent[root] !== root) root = parent[root];
    let at = index;
    while (parent[at] !== root) {
      const next = parent[at];
      parent[at] = root;
      at = next;
    }
    return root;
  };
  const identified = (root: number): boolean => !!(cusip[root] || isin[root] || sedol[root] || figi[root]);
  const union = (a: number, b: number): void => {
    const rootA = find(a);
    const rootB = find(b);
    if (rootA === rootB) return;
    const low = rootA < rootB ? rootA : rootB;
    const high = rootA < rootB ? rootB : rootA;
    parent[high] = low;
    if (!cusip[low]) cusip[low] = cusip[high];
    if (!isin[low]) isin[low] = isin[high];
    if (!sedol[low]) sedol[low] = sedol[high];
    if (!figi[low]) figi[low] = figi[high];
  };
  const firstByLink: Map<string, number> = new Map();
  const link = (key: string, index: number): void => {
    const first = firstByLink.get(key);
    if (first === undefined) firstByLink.set(key, index);
    else union(first, index);
  };
  for (let i = 0; i < count; i++) {
    const cells = rows[i];
    parent[i] = i;
    cusip[i] = '';
    isin[i] = '';
    sedol[i] = '';
    figi[i] = '';
    let other = '';
    for (let c = 0; c < SECURITY_ID_COLUMNS.length; c++) {
      const raw = cells[SECURITY_ID_COLUMNS[c]];
      if (raw === undefined || raw === null || raw === '') continue;
      const value = cleanKeyPart(raw);
      if (!value) continue;
      const keys = identifierKeys(value);
      if (!keys.length && !other) other = value;
      for (let k = 0; k < keys.length; k++) {
        const key = keys[k];
        const kind = key.charAt(0);
        if (kind === 'C' && !cusip[i]) cusip[i] = key;
        else if (kind === 'I' && !isin[i]) isin[i] = key;
        else if (kind === 'S' && !sedol[i]) sedol[i] = key;
        else if (kind === 'F' && !figi[i]) figi[i] = key;
      }
    }
    const ticker = cleanKeyPart(cells.Ticker) || cleanKeyPart(cells.Symbol);
    const name = String(cells.Name || cells['Security Name'] || cells.Description || '').trim();
    const nameKey = securityNameKey(name);
    strong[i] = identified(i);
    tickers[i] = ticker;
    names[i] = name;
    pairs[i] = ticker ? `P:${securityTickerKey(ticker)}|${nameKey}|${isDebtRow(cells) ? 'debt' : ''}` : '';
    primary[i] = strong[i] ? '' : other ? `D:${other}` : ticker ? '' : nameKey ? `N:${nameKey}` : '';
    if (cusip[i]) link(cusip[i], i);
    if (isin[i]) link(isin[i], i);
    if (sedol[i]) link(sedol[i], i);
    if (figi[i]) link(figi[i], i);
    if (primary[i]) link(primary[i], i);
  }
  // ticker and name join identified groups of different identifier kinds, unless two of them disagree (then none join)
  const groupsByPair: Map<string, number[]> = new Map();
  for (let i = 0; i < count; i++) {
    if (!pairs[i] || !strong[i]) continue;
    const list = groupsByPair.get(pairs[i]);
    if (list) list.push(i);
    else groupsByPair.set(pairs[i], [i]);
  }
  groupsByPair.forEach(list => {
    if (list.length < 2) return;
    let seenCusip = '';
    let seenIsin = '';
    let seenSedol = '';
    for (let n = 0; n < list.length; n++) {
      const root = find(list[n]);
      if (cusip[root] && seenCusip && cusip[root] !== seenCusip) return;
      if (isin[root] && seenIsin && isin[root] !== seenIsin) return;
      if (sedol[root] && seenSedol && sedol[root] !== seenSedol) return;
      seenCusip = seenCusip || cusip[root];
      seenIsin = seenIsin || isin[root];
      seenSedol = seenSedol || sedol[root];
    }
    for (let n = 1; n < list.length; n++) union(list[0], list[n]);
  });
  // a row without identifiers joins the one identified group of its ticker and name, else the other such rows
  const firstWeakByPair: Map<string, number> = new Map();
  for (let i = 0; i < count; i++) {
    if (!pairs[i] || strong[i] || identified(find(i))) continue; // its group may already have joined an identified one
    const list = groupsByPair.get(pairs[i]);
    const target = list ? find(list[0]) : -1;
    let unique = target >= 0;
    for (let n = 1; unique && list && n < list.length; n++) unique = find(list[n]) === target;
    if (unique) {
      union(target, i);
      continue;
    }
    const first = firstWeakByPair.get(pairs[i]);
    if (first === undefined) firstWeakByPair.set(pairs[i], i);
    else union(first, i);
  }
  const byRoot: Array<SecurityKey | undefined> = new Array(count);
  const groupTicker: string[] = new Array(count);
  for (let i = 0; i < count; i++) {
    const root = find(i);
    if (tickers[i] && !groupTicker[root]) groupTicker[root] = tickers[i];
  }
  const out: SecurityKey[] = new Array(count);
  for (let i = 0; i < count; i++) {
    const root = find(i);
    let resolved = byRoot[root];
    if (!resolved) {
      const id = cusip[root] || isin[root] || figi[root] || sedol[root] || primary[root];
      const ticker = groupTicker[root] || '';
      resolved = { key: id || pairs[root] || `R:${root}`, shown: ticker || id.replace(/^[A-Z]:/, '') || names[root], ticker };
      byRoot[root] = resolved;
    }
    out[i] = resolved;
  }
  return out;
}

/** Copy Tickers of the Watchlist: the real tickers of the shown rows, each once (two securities may show one ticker), never a CUSIP or name stand-in. */
function watchlistTickers(rows: Array<{ ticker: string }>): string[] {
  const seen: Record<string, boolean> = {};
  return rows.map(row => row.ticker).filter(ticker => {
    if (!ticker || seen[ticker]) return false;
    seen[ticker] = true;
    return true;
  });
}

// ---- closed funds (Q21): index rows with `status: closed`, `closedDate` and `closedSource` stay listed with a badge ----

/** `Closed <date>` for a closed fund's index row, '' for any other fund. */
function closedFundText(fund: Record<string, unknown> | null | undefined): string {
  if (!fund || fund.status !== 'closed') return '';
  const date = String(fund.closedDate ?? '').trim();
  return date ? `Closed ${date}` : 'Closed';
}

/** Fund Name text for the column filter and the search: the name plus `Closed <date>`, so `closed` finds the closed funds and `!closed` hides them. */
function fundNameText(name: unknown, fund: Record<string, unknown> | null | undefined): string {
  const closed = closedFundText(fund);
  const text = String(name ?? '');
  return closed ? `${text} ${closed}` : text;
}

/** Badge after the fund name: links the SEC filing or issuer notice of the closing (`closedSource`, https only). */
function closedBadgeHtml(fund: Record<string, unknown> | null | undefined): string {
  const text = closedFundText(fund);
  if (!text || !fund) return '';
  const source = String(fund.closedSource ?? '').trim();
  const tip = 'The fund is closed (liquidated): it keeps its last published data';
  if (/^https:\/\//i.test(source)) return ` <a class="closed-badge" href="${escapeHtml(source)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(`${tip}. Source: ${source}`)}">${escapeHtml(text)}</a>`;
  return ` <span class="closed-badge" title="${escapeHtml(tip)}">${escapeHtml(text)}</span>`;
}

function sheetPositions(ticker: string): HoldingPosition[] {
  const entry = sheetState.get(`${ticker}:holdings`);
  if (!entry || !entry.headers.length) return [];
  return entry.rows.map(row => {
    // Holding rows carry the exchange ticker resolved at data-build time;
    // bond / private positions have no ticker ("-") and the key falls back
    // through the identifier chain to the published name.
    const cells: Record<string, unknown> = {};
    entry.headers.forEach((header, index) => {
      if (header) cells[header] = row[index] ?? '';
    });
    const weight = numberOrNull(cells.Weight);
    const rawIdentifier = String(cells.Identifier ?? '').trim();
    return {
      fund: ticker,
      name: String(cells.Name ?? '').trim(),
      identifier: cleanKeyPart(rawIdentifier) ? rawIdentifier : '',
      weight: weight === null ? 0 : weight,
      cells,
    };
  });
}

function getSelectedPositions(): HoldingPosition[] {
  return Array.from(state.selected).flatMap(ticker => sheetPositions(ticker));
}

let watchlistCache: { signature: string; rows: WatchlistRow[] } | null = null;

function watchlistSignature(tickers: string[]): string {
  return tickers.join('|') + '#' + tickers.map(ticker => (sheetState.get(`${ticker}:holdings`)?.rows.length ?? 0)).join(',');
}

let watchlistCountShown = 0;
let watchlistCountTimer: any = null;

/**
 * Row count for the Watchlist tab label. The dedupe over every holding of every selected ETF is the heaviest
 * computation of the page, so it never runs on the click path: a stale count is shown until it is rebuilt
 * once (under the spinner) after holdings stopped loading. On the Watchlist tab itself the table needs the rows anyway.
 */
function watchlistTabCount(): number {
  if (state.activeTab === 'watchlist') return (watchlistCountShown = getDedupedWatchlistRows().length);
  const tickers = Array.from(state.selected).sort();
  if (watchlistCache && watchlistCache.signature === watchlistSignature(tickers)) return (watchlistCountShown = watchlistCache.rows.length);
  if (watchlistCountTimer === null) {
    watchlistCountTimer = setTimeout(() => {
      watchlistCountTimer = null;
      if (isHoldingsLoading()) return; // ensureHoldingsForSelection renders the tabs again when it is done
      withBusy('Counting watchlist rows…', () => { getDedupedWatchlistRows(); renderTabs(); });
    }, 400);
  }
  return watchlistCountShown;
}

function getDedupedWatchlistRows(): WatchlistRow[] {
  // Memoized: the aggregation is recomputed only when the selection or the
  // loaded row counts change (progressive streaming and tab label updates
  // otherwise re-render many times per second on large selections).
  const tickers = Array.from(state.selected).sort();
  const signature = watchlistSignature(tickers);
  if (watchlistCache && watchlistCache.signature === signature) return watchlistCache.rows;

  const map: Map<string, WatchlistRow> = new Map();
  const positions = getSelectedPositions();
  const resolvedKeys = securityKeys(positions.map(position => position.cells));
  positions.forEach((position, index) => {
    const resolved = resolvedKeys[index];
    let row = map.get(resolved.key);
    if (!row) {
      row = {
        key: resolved.key,
        symbol: resolved.shown,
        ticker: resolved.ticker,
        name: position.name,
        funds: [],
        fundCount: 0,
        weightSum: 0,
        maxWeight: 0,
        cusips: [],
        identifier: '',
        searchIndex: '',
      };
      map.set(resolved.key, row);
    }
    if (!row.funds.includes(position.fund)) row.funds.push(position.fund);
    row.weightSum += position.weight;
    row.maxWeight = Math.max(row.maxWeight, position.weight);
    if (position.identifier && !row.cusips.includes(position.identifier)) row.cusips.push(position.identifier);
    if (position.name) row.name = position.name;
  });
  map.forEach(row => {
    row.fundCount = row.funds.length;
    row.funds.sort();
    row.cusips.sort();
    row.identifier = row.cusips[0] || '';
    row.searchIndex = [row.symbol, row.name, row.cusips.join(' '), row.funds.join(' ')].join(' ').toLowerCase();
  });
  const rows = Array.from(map.values());
  watchlistCache = { signature, rows };
  return rows;
}

function getVisibleWatchlistRows(): WatchlistRow[] {
  const base = getDedupedWatchlistRows();
  return tableView('watchlist', WATCHLIST_FILTER_COLUMNS, base, '', () => base);
}

function watchlistChunkSignature(rows: WatchlistRow[]): string {
  return [state.sortKey, state.sortDir, currentQuery(), columnFilterSig('watchlist'), rows.length, rows.length ? rows[0].key : ''].join('|');
}

/** Scroll/click extension of the rendered Watchlist chunk (bounded DOM). */
function growWatchlistChunk(): void {
  const rows = getVisibleWatchlistRows();
  if (watchlistRenderedCount + WATCHLIST_CHUNK >= rows.length) return;
  const from = watchlistRenderedCount + WATCHLIST_CHUNK;
  watchlistRenderedCount += WATCHLIST_CHUNK;
  const moreRow = el.tableBody.querySelector('#watchlist-more-row');
  if (!moreRow || watchlistChunkSignature(rows) !== watchlistChunkSig) { renderWatchlistTable(); return; } // rows changed: full render
  const to = Math.min(rows.length, watchlistRenderedCount + WATCHLIST_CHUNK);
  moreRow.insertAdjacentHTML('beforebegin', rows.slice(from, to).map((row, i) => watchlistRowHtml(row, from + i)).join(''));
  const moreCell = moreRow.querySelector('td');
  if (to >= rows.length) moreRow.remove();
  else if (moreCell) moreCell.textContent = `Scroll or click to load more rows… (${rows.length - to} remaining)`;
}

/** One Watchlist row; shared by the full render and the append-only growWatchlistChunk. */
function watchlistRowHtml(row: WatchlistRow, index: number): string {
  return `
      <tr class="hover:bg-slate-50 dark:hover:bg-slate-700/30 transition border-b border-slate-100 dark:border-slate-700/30">
        <td class="py-2.5 px-4 text-slate-400 dark:text-slate-500 text-xs text-center font-mono">${rowNumber(row, index)}</td>
        <td class="watchlist-sticky-col watchlist-sticky-ticker py-2.5 px-4 font-mono font-semibold text-blue-600 dark:text-blue-400">${escapeHtml(row.symbol)}</td>
        <td class="py-2.5 px-4 text-slate-700 dark:text-slate-300 font-medium" title="${escapeHtml(row.name)}">${escapeHtml(row.name || '—')}</td>
        <td class="py-2.5 px-4 text-slate-700 dark:text-slate-300">
          <div class="flex flex-wrap gap-1 max-w-md">
            ${row.funds.map((ticker: string) => `<a href="javascript:void(0)" data-activate-fund="${escapeHtml(ticker)}" title="Open ${escapeHtml(ticker)} detail tabs" class="ui-badge is-accent font-mono hover:underline">${escapeHtml(ticker)}</a>`).join('')}
          </div>
        </td>
        <td class="py-2.5 px-4 text-right font-mono text-slate-700 dark:text-slate-300">${row.fundCount}</td>
        <td class="py-2.5 px-4 text-right font-mono text-slate-700 dark:text-slate-300">${row.weightSum.toFixed(3)}%</td>
        <td class="py-2.5 px-4 text-right font-mono text-slate-700 dark:text-slate-300">${row.maxWeight.toFixed(3)}%</td>
        <td class="py-2.5 px-4 font-mono text-slate-600 dark:text-slate-400 text-xs">${escapeHtml(row.identifier || '—')}</td>
      </tr>
    `;
}

// ---- ui-std watchlist-notes: start ----
const OLD_HOLDINGS_DAYS = 10; // daily holdings are never this old, those of SEC reports are 60 to 240 days
const NAMED_FUNDS = 5;

/** Selected funds whose holdings are older than OLD_HOLDINGS_DAYS, the oldest first. */
function oldHoldings(): Array<{ ticker: string; day: number }> {
  const limit = startOfUtcDay(wallClockNow()) - OLD_HOLDINGS_DAYS * FILTER_DAY_MS;
  return Array.from(state.selected).sort().map(ticker => {
    const meta = fundMetaCache.get(ticker);
    return { ticker, day: parseDatePart(String((meta && meta.holdings && meta.holdings.asOfDate) || '')) };
  }).filter(fund => fund.day < limit).sort((a, b) => a.day - b.day);
}

function watchlistNoteHtml(id: string, text: string, columns: number, button: string): string {
  return `<tr id="${id}"><td colspan="${columns}" class="py-2.5 px-4 text-sm text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-900/20"><div class="sticky left-4 flex flex-wrap items-center gap-3 w-fit max-w-[min(80vw,64rem)]" role="status"><span class="min-w-0 whitespace-normal">${escapeHtml(text)}</span>${button}</div></td></tr>`;
}

/** First rows of the Watchlist when its numbers are not exact: funds whose holdings did not load (with Retry) and funds with old holdings. */
function watchlistNotesHtml(columns: number): string {
  const selected = `${state.selected.size} selected ETF${state.selected.size === 1 ? '' : 's'}`;
  const failed = Array.from(state.selected).filter(ticker => holdingsFailed.has(ticker)).sort();
  const old = oldHoldings();
  let html = '';
  if (failed.length) {
    const named = failed.slice(0, NAMED_FUNDS).join(', ') + (failed.length > NAMED_FUNDS ? ` and ${failed.length - NAMED_FUNDS} more` : '');
    html += watchlistNoteHtml('watchlist-failed-row', `Holdings of ${failed.length} of ${selected} did not load completely: ${named}. The numbers below may be too low.`, columns, '<button type="button" data-retry-holdings class="ui-btn shrink-0">Retry</button>');
  }
  if (old.length) {
    html += watchlistNoteHtml('watchlist-old-row', `Holdings of ${old.length} of ${selected} are more than ${OLD_HOLDINGS_DAYS} days old, the oldest are of ${new Date(old[0].day).toISOString().slice(0, 10)} (${old[0].ticker}). The date of each fund is on its Overview tab.`, columns, '');
  }
  return html;
}

/** Retry on the Watchlist: every failed fund goes on from the page that failed. */
function retryFailedHoldings(): void {
  holdingsFailed.clear();
  void ensureHoldingsForSelection();
  renderTabs();
  renderWatchlistTable();
}
// ---- ui-std watchlist-notes: end ----

function renderWatchlistTable(): void {
  const rows = getVisibleWatchlistRows();
  const signature = watchlistChunkSignature(rows);
  if (signature !== watchlistChunkSig) {
    watchlistChunkSig = signature;
    watchlistRenderedCount = 0;
  }
  // The complete filtered result drives the counts, Copy Tickers and both
  // exports; only the DOM is chunked. Scrolling grows the mounted slice.
  const visibleRows = rows.slice(0, watchlistRenderedCount + WATCHLIST_CHUNK);
  const hasMore = rows.length > visibleRows.length;
  const loading = state.selected.size > 0 && isHoldingsLoading();
  const notes = watchlistNotesHtml(8);

  el.tableHead.innerHTML = `
    <tr>
      ${indexHeader()}
      ${sortHeader('Ticker', 'symbol', false, 'watchlist-sticky-col watchlist-sticky-ticker')}
      ${sortHeader('Name', 'name')}
      ${sortHeader('ETFs', 'funds')}
      ${sortHeader('# ETFs', 'fundCount', true)}
      ${sortHeader('Weight Sum', 'weightSum', true)}
      ${sortHeader('Max Weight', 'maxWeight', true)}
      ${sortHeader('Identifier', 'identifier')}
    </tr>
  `;
  bindSortHeaders();

  if (!state.selected.size) {
    el.tableBody.innerHTML = `<tr><td colspan="8" class="py-12 text-center text-slate-400 dark:text-slate-500">Select ETFs in All ETFs to build the aggregated Watchlist.</td></tr>`;
  } else if (!rows.length) {
    el.tableBody.innerHTML = `${notes}<tr><td colspan="8" class="py-12 text-center text-slate-400 dark:text-slate-500">${
      loading
        ? `Loading holdings of ${state.selected.size} selected ETF${state.selected.size === 1 ? '' : 's'}…`
        : 'Holdings data is not available yet. Run bun ./scripts/update-data.ts to refresh the VictoryShares feed.'
    }${currentQuery() ? ' No rows match your search.' : ''}</td></tr>`;
  } else {
    let html = notes + visibleRows.map((row, index) => watchlistRowHtml(row, index)).join('');
    if (loading) {
      html += `<tr><td colspan="8" class="py-3 text-center text-xs text-slate-400 dark:text-slate-500">Loading holdings of the remaining selected ETFs…</td></tr>`;
    }
    if (hasMore) {
      html += `<tr id="watchlist-more-row" class="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-700/30 transition"><td colspan="8" class="py-3 text-center text-xs text-slate-400 dark:text-slate-500">Scroll or click to load more rows… (${rows.length - visibleRows.length} remaining)</td></tr>`;
    }
    el.tableBody.innerHTML = html;
  }


  const queryText = currentQuery() ? ` matching “${currentQuery()}”` : '';
  setStatus(`Watchlist built from ${state.selected.size} selected ETF${state.selected.size === 1 ? '' : 's'}: ${rows.length} ticker${rows.length === 1 ? '' : 's'}${queryText}. One row per security (CUSIP, ISIN, FIGI or SEDOL, else ticker and name), never merged by ticker alone.${rankHint(rows.length)}`, 'success');
  el.tickerCount.textContent = `${rows.length} tickers`;
  renderSubtitle();
}

// - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - -

function renderDetailTable(key: string): void {
  const activeFund = getActiveFund();
  if (!activeFund) {
    renderEmptyDetail('Select an ETF row to see ETF details.');
    return;
  }

  if (key === 'overview') return renderOverviewTable(activeFund);
  if (key === 'distributions') return renderDistributionsTable(activeFund);
  return renderSheetTable(activeFund, key === 'history' ? 'history' : 'holdings');
}

function renderEmptyDetail(message: string): void {
  el.tableHead.innerHTML = `<tr>${indexHeader()}<th class="py-3.5 px-4">Details</th></tr>`;
  el.tableBody.innerHTML = `<tr><td colspan="2" class="py-12 text-center text-slate-400 dark:text-slate-500">${escapeHtml(message)}</td></tr>`;
  el.tickerCount.textContent = activeDetailTickerText();
}

function activeDetailTickerText(): string {
  return state.activeFundTicker ? `${state.activeFundTicker}` : '0 ETFs';
}

function renderSheetTable(fund: FundRow, sheet: 'holdings' | 'history'): void {
  const catalogCount = sheet === 'holdings' ? fund.holdings : fund.history;
  const entry = sheetState.get(sheetKey(sheet));

  if (!catalogCount) {
    el.tableHead.innerHTML = `<tr>${indexHeader()}<th class="py-3.5 px-4">${escapeHtml(fund.ticker)}</th></tr>`;
    el.tableBody.innerHTML = `<tr><td colspan="2" class="py-12 text-center text-slate-400 dark:text-slate-500">${escapeHtml(fund.ticker)} publishes no ${sheet === 'holdings' ? 'holdings workbook' : 'NAV history workbook'} (catalog-only fund, e.g. a commodity trust).</td></tr>`;
    el.tickerCount.textContent = fund.ticker;
    renderSubtitle(`${fund.ticker} has no current static ${sheet} sheet; the feed records the provider coverage limitation in meta.json.`);
    return;
  }

  if (!entry) {
    // Immediate loading placeholder: the previous fund's table is never left
    // visible while the next fund loads.
    el.tableHead.innerHTML = `<tr>${indexHeader()}<th class="py-3.5 px-4">Loading…</th></tr>`;
    el.tableBody.innerHTML = `<tr><td colspan="2" class="py-12 text-center text-slate-400 dark:text-slate-500">Loading ${escapeHtml(fund.ticker)} ${sheet}…</td></tr>`;
    el.tickerCount.textContent = fund.ticker;
    void loadFundMeta(fund.ticker).then(meta => {
      if (state.activeTab !== `detail:${sheet}` || state.activeFundTicker !== fund.ticker) return;
      if (!meta) {
        el.tableBody.innerHTML = `<tr><td colspan="2" class="py-12 text-center text-rose-500">Could not load ${escapeHtml(fund.ticker)} data — meta.json is unavailable. Run bun ./scripts/update-data.ts to refresh the feed, then reload.</td></tr>`;
        return;
      }
      void ensureSheet(sheet, sheet === 'holdings' ? meta.holdings : meta.history).then(() => render());
    });
    return;
  }

  const headers = entry.headers;
  const rows = sheetView(sheet, headers, entry.rows, NUMERIC_SHEET_HEADERS);
  const chunkSig = [sheetKey(sheet), state.sortKey, state.sortDir, currentQuery(), columnFilterSig(sheet)].join('|');
  if (chunkSig !== sheetChunkSig) { sheetChunkSig = chunkSig; sheetRenderedCount = 0; }
  sheetShownTotal = rows.length;
  const shownRows = rows.slice(0, sheetRenderedCount + SHEET_CHUNK);
  const cellClasses = headers.map(header => NUMERIC_SHEET_HEADERS.includes(header) ? 'text-right font-mono text-slate-700 dark:text-slate-300' : 'text-slate-700 dark:text-slate-300');

  el.tableHead.innerHTML = `
    <tr>
      ${indexHeader()}
      ${headers.map((header, index) => sortHeader(header || `Col ${index + 1}`, `col${index}`, NUMERIC_SHEET_HEADERS.includes(header))).join('')}
    </tr>
  `;
  bindSortHeaders();

  if (!rows.length) {
    el.tableBody.innerHTML = `<tr><td colspan="${headers.length + 1}" class="py-12 text-center text-slate-400 dark:text-slate-500">No rows match your search${entry.loading ? ' (still loading…)' : ''}.</td></tr>`;
  } else {
    const parts: string[] = new Array(shownRows.length);
    for (let index = 0; index < shownRows.length; index++) {
      const row = shownRows[index];
      const values: string[] = row.values || [];
      let cells = '';
      for (let columnIndex = 0; columnIndex < values.length; columnIndex++) {
        const cell = values[columnIndex];
        cells += `<td class="py-2.5 px-4 ${cellClasses[columnIndex] || 'text-slate-700 dark:text-slate-300'}">${escapeHtml(cell === '' ? '—' : cell)}</td>`;
      }
      parts[index] = `<tr class="hover:bg-slate-50 dark:hover:bg-slate-700/30 transition border-b border-slate-100 dark:border-slate-700/30"><td class="py-2.5 px-4 text-slate-400 dark:text-slate-500 text-xs text-center font-mono">${rowNumber(row, index)}</td>${cells}</tr>`;
    }
    if (rows.length > shownRows.length) {
      parts.push(`<tr id="sheet-more-row" class="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-700/30 transition"><td colspan="${headers.length + 1}" class="py-3 text-center text-xs text-slate-400 dark:text-slate-500">Scroll or click to show more rows… (${(rows.length - shownRows.length).toLocaleString('en-US')} loaded rows not shown yet)</td></tr>`);
    }
    el.tableBody.innerHTML = parts.join('');
  }

  el.tickerCount.textContent = fund.ticker;
  renderSubtitle(`${fund.ticker} ${sheet === 'holdings' ? 'Holdings' : 'NAV History'} — ${entry.rows.length.toLocaleString('en-US')} of ${(entry.manifest.totalRows || 0).toLocaleString('en-US')} rows loaded${entry.manifest.asOfDate ? ` (as of ${entry.manifest.asOfDate})` : ''}.`);
}

function renderOverviewTable(fund: FundRow): void {
  const meta = fundMetaCache.get(fund.ticker);
  const monthEnd = (fund.returns && fund.returns.monthEnd) || {};
  const quarterEnd = (fund.returns && fund.returns.quarterEnd) || {};
  const overview: Array<{ section: string; metric: string; value: unknown }> = [
    { section: 'Fund', metric: 'Ticker', value: fund.ticker },
    { section: 'Fund', metric: 'Fund Name', value: fund.name },
    { section: 'Fund', metric: 'Asset Class', value: categoryLabel(fund.category) },
    { section: 'Fund', metric: 'Inception', value: fund.inceptionDate },
    { section: 'Fund', metric: 'Exchange', value: fund.exchange },
    { section: 'Fund', metric: 'Fund Page', value: fund.fundPage },
    { section: 'Fund', metric: 'CUSIP', value: meta && meta.identifiers ? meta.identifiers.cusip : null },
    { section: 'Fund', metric: 'ISIN', value: meta && meta.identifiers ? meta.identifiers.isin : null },
    { section: 'Fund', metric: 'Benchmark Index', value: meta && meta.identifiers ? meta.identifiers.indexTicker : null },
    { section: 'Fund', metric: 'Holdings Source', value: meta && meta.source ? meta.source.holdingsSource : null },
    { section: 'Fund', metric: 'History Source', value: meta && meta.source ? meta.source.historySource : null },
    { section: 'Fund', metric: 'Provider', value: meta && meta.source ? meta.source.provider : null },
    { section: 'Cost', metric: 'TER (Gross Expense Ratio)', value: fund.ter },
    { section: 'Price', metric: 'NAV', value: fund.nav },
    { section: 'Price', metric: 'Close Price', value: fund.closePrice },
    { section: 'Price', metric: 'Premium / Discount', value: fund.premiumDiscount },
    { section: 'Price', metric: 'As Of', value: fund.asOfDate },
    { section: 'Assets', metric: 'Net Assets', value: formatMoney(fund.aumValue) },
    { section: 'Assets', metric: 'Net Assets (published)', value: fund.aum },
    { section: 'Returns', metric: 'Month-End As Of', value: monthEnd.asOfDate },
    { section: 'Returns', metric: 'YTD (ME)', value: formatPercent(monthEnd.ytd) },
    { section: 'Returns', metric: '1Y (ME)', value: formatPercent(monthEnd.yr1) },
    { section: 'Returns', metric: '3Y CAGR (ME)', value: formatPercent(monthEnd.yr3) },
    { section: 'Returns', metric: '5Y CAGR (ME)', value: formatPercent(monthEnd.yr5) },
    { section: 'Returns', metric: '10Y CAGR (ME)', value: formatPercent(monthEnd.yr10) },
    { section: 'Returns', metric: 'SI Ann. (ME)', value: formatPercent(monthEnd.sinceInception) },
    { section: 'Returns', metric: 'Quarter-End As Of', value: quarterEnd.asOfDate },
    { section: 'Returns', metric: 'YTD (QE)', value: formatPercent(quarterEnd.ytd) },
    { section: 'Returns', metric: '1Y (QE)', value: formatPercent(quarterEnd.yr1) },
    { section: 'Returns', metric: '3Y CAGR (QE)', value: formatPercent(quarterEnd.yr3) },
    { section: 'Returns', metric: '5Y CAGR (QE)', value: formatPercent(quarterEnd.yr5) },
    { section: 'Returns', metric: '10Y CAGR (QE)', value: formatPercent(quarterEnd.yr10) },
    { section: 'Returns', metric: 'SI Ann. (QE)', value: formatPercent(quarterEnd.sinceInception) },
    { section: 'Distributions', metric: 'Frequency', value: fund.distributions ? fund.distributions.frequency : null },
    { section: 'Distributions', metric: 'Ex-Date', value: fund.distributions ? fund.distributions.exDate : null },
    { section: 'Distributions', metric: 'Latest Dividend', value: fund.distributions ? fund.distributions.dividend : null },
    { section: 'Distributions', metric: 'Dividend Yield (indicated)', value: fund.dividendYield === null || fund.dividendYield === undefined ? null : `${fund.dividendYield.toFixed(2)}% (regular distributions of a year / last close)` },
    { section: 'Distributions', metric: 'SEC Yield (30-day)', value: meta && meta.yields ? (meta.yields.secYieldText || '—') : (fund.secYield === null || fund.secYield === undefined ? 'not published by VCM for this fund' : `${fund.secYield.toFixed(2)}%`) },
    { section: 'Distributions', metric: 'Dividend Yield Basis', value: meta && meta.yields ? meta.yields.dividendYieldKind : null },
    { section: 'Distributions', metric: 'SEC Yield Basis', value: meta && meta.yields ? meta.yields.secYieldKind : null },
    { section: 'Holdings', metric: 'Holdings Rows', value: fund.holdings },
    { section: 'Holdings', metric: 'Holdings As Of', value: meta && meta.holdings ? meta.holdings.asOfDate : null },
    { section: 'Holdings', metric: 'History Rows', value: fund.history },
  ];
  const rows = sortRows(filterRows(overview.map(item => ({
    section: item.section,
    metric: item.metric,
    value: item.value === null || item.value === undefined || item.value === '' ? '—' : item.value,
    searchIndex: `${item.section} ${item.metric} ${item.value}`.toLowerCase(),
  }))));

  el.tableHead.innerHTML = `
    <tr>
      ${indexHeader()}
      ${sortHeader('Section', 'section')}
      ${sortHeader('Metric', 'metric')}
      ${sortHeader('Value', 'value')}
    </tr>
  `;
  bindSortHeaders();

  if (!rows.length) {
    el.tableBody.innerHTML = `<tr><td colspan="4" class="py-12 text-center text-slate-400 dark:text-slate-500">No overview metrics match your search.</td></tr>`;
  } else {
    el.tableBody.innerHTML = rows.map((row, index) => `
      <tr class="hover:bg-slate-50 dark:hover:bg-slate-700/30 transition border-b border-slate-100 dark:border-slate-700/30">
        <td class="py-2.5 px-4 text-slate-400 dark:text-slate-500 text-xs text-center font-mono">${index + 1}</td>
        <td class="py-2.5 px-4 text-slate-500 dark:text-slate-400">${escapeHtml(row.section)}</td>
        <td class="py-2.5 px-4 text-slate-700 dark:text-slate-300 font-medium">${escapeHtml(row.metric)}</td>
        <td class="py-2.5 px-4 text-slate-700 dark:text-slate-300 font-mono">${
          /^https?:\/\//.test(String(row.value))
            ? `<a class="text-blue-600 dark:text-blue-400 hover:underline" href="${escapeHtml(row.value)}" target="_blank" rel="noopener noreferrer">open link</a>`
            : escapeHtml(row.value)
        }</td>
      </tr>
    `).join('');
  }

  el.tickerCount.textContent = fund.ticker;
  renderSubtitle(`${fund.ticker} overview · ${rows.length} metrics. Return figures use VCM's published NAV performance series; the separate daily market-price history is from Yahoo Finance.`);
}

function renderDistributionsTable(fund: FundRow): void {
  const meta = fundMetaCache.get(fund.ticker);
  const worksheet = meta && meta.distributions ? meta.distributions : { headers: [], rows: [] };
  const headers: string[] = Array.isArray(worksheet.headers) ? worksheet.headers : [];
  const sourceRows: string[][] = Array.isArray(worksheet.rows) ? worksheet.rows : [];
  const rows = sheetView('distributions', headers, sourceRows, []);

  el.tableHead.innerHTML = `
    <tr>
      ${indexHeader()}
      ${headers.map((header, index) => sortHeader(header, `col${index}`)).join('')}
    </tr>
  `;
  bindSortHeaders();

  if (!rows.length) {
    el.tableBody.innerHTML = `<tr><td colspan="${headers.length + 1}" class="py-12 text-center text-slate-400 dark:text-slate-500">No published distribution for ${escapeHtml(fund.ticker)}.</td></tr>`;
  } else {
    el.tableBody.innerHTML = rows.map((row, index) => {
      const values: string[] = row.values || [];
      return `
      <tr class="hover:bg-slate-50 dark:hover:bg-slate-700/30 transition border-b border-slate-100 dark:border-slate-700/30">
        <td class="py-2.5 px-4 text-slate-400 dark:text-slate-500 text-xs text-center font-mono">${rowNumber(row, index)}</td>
        ${values.map(cell => `<td class="py-2.5 px-4 text-slate-700 dark:text-slate-300 font-mono">${escapeHtml(cell || '—')}</td>`).join('')}
      </tr>
    `;}).join('');
  }

  el.tickerCount.textContent = fund.ticker;
  renderSubtitle(`${fund.ticker} distributions · dividend schedule published by VCM (declared, record and payable dates; published amount fields); frequency inferred from the published distribution-date cadence.`);
}

// =========================================================================
// 7. Subtitle
// =========================================================================

const SUBTITLE_TICKER_CAP = 12; // upper bound, the real number is what fits before the tabs
let subtitleRefit: (() => void) | null = null;
let subtitleObserved = false;

function renderHeaderSummary(subtitle: HTMLElement, tickers: Iterable<string>, activeTicker: string | null, activate: (ticker: string) => void): void {
  const panel = document.getElementById('app-summary');
  if (!panel) return;
  // Move existing nodes: provenance links and their handlers remain intact.
  panel.replaceChildren(...Array.from(subtitle.childNodes));
  subtitle.replaceChildren();
  const selected = Array.from(tickers).sort();
  if (!selected.length) return;
  const paint = (count: number): void => {
    subtitle.replaceChildren();
    subtitle.append(document.createTextNode(`${selected.length} selected: `));
    selected.slice(0, count).forEach((ticker, index) => {
      if (index) subtitle.append(document.createTextNode(', '));
      const link = document.createElement('a');
      link.href = '#';
      link.dataset.headerFund = ticker;
      link.title = `View ${ticker} details`;
      link.className = `font-semibold ${ticker === activeTicker ? 'text-blue-700 dark:text-blue-300 underline' : 'text-blue-600 dark:text-blue-400 hover:underline'}`;
      link.textContent = ticker;
      link.addEventListener('click', event => { event.preventDefault(); activate(ticker); });
      subtitle.append(link);
    });
    if (selected.length > count) subtitle.append(document.createTextNode(` and ${selected.length - count} more`));
  };
  // as many tickers as fit on the title row before the tabs (the line never wraps, see the ellipsis in index.html)
  subtitleRefit = () => {
    let count = Math.min(selected.length, SUBTITLE_TICKER_CAP);
    paint(count);
    if (!subtitle.clientWidth) return;
    while (count > 1 && subtitle.scrollWidth > subtitle.clientWidth) {
      count -= 1;
      paint(count);
    }
    // not even one ticker fits: only the count, never a cut-off word
    if (subtitle.scrollWidth > subtitle.clientWidth) subtitle.replaceChildren(document.createTextNode(selected.length + ' selected'));
  };
  subtitleRefit();
  if (!subtitleObserved && typeof ResizeObserver === 'function') {
    subtitleObserved = true;
    new ResizeObserver(() => { if (subtitleRefit) subtitleRefit(); }).observe(subtitle);
  }
}

function renderSubtitleDetails(text?: string): void {
  const generated = state.generatedAt ? new Date(state.generatedAt).toLocaleString() : '';
  const countsText = state.counts
    ? `${state.counts.funds} ETFs · ${(state.counts.holdings || 0).toLocaleString('en-US')} holdings rows · ${(state.counts.history || 0).toLocaleString('en-US')} history rows`
    : '';
  const base = text ? String(text) : 'Search VictoryShares ETFs, select ETFs via the “Use” checkbox, then use the Watchlist tab.';
  // Selected ETF count and clickable ticker badges (active fund highlighted);
  // re-rendered by every selection writer so the count never lags.
  const selectedCount = state.selected.size;
  let selectionItem = '';
  if (selectedCount > 0) {
    const catalogFunds = state.funds.filter(fund => !state.blacklist.has(fund.ticker));
    if (catalogFunds.length > 0 && catalogFunds.length === selectedCount && catalogFunds.every(fund => state.selected.has(fund.ticker))) {
      selectionItem = ` · All ${catalogFunds.length} ETFs selected`;
    } else {
      const badges = Array.from(state.selected).sort().map(ticker => {
        const isActive = ticker === state.activeFundTicker;
        return `<a href="javascript:void(0)" data-activate-fund="${escapeHtml(ticker)}" title="View ${escapeHtml(ticker)} details" class="font-semibold ${isActive ? 'text-blue-700 dark:text-blue-300 underline' : 'text-blue-600 dark:text-blue-400 hover:underline'}">${escapeHtml(ticker)}</a>`;
      }).join(', ');
      selectionItem = ` · ${selectedCount} selected: ${badges}`;
    }
  }
  el.subtitle.innerHTML = `
    <span class="block sm:inline">${escapeHtml(base)}${selectionItem}</span>
    <span class="block sm:inline">·${generated ? ` updated ${escapeHtml(generated)}` : ''}${countsText ? ` · ${escapeHtml(countsText)}.` : '.'} Data: <a href="./api/victoryshares/index.json" target="_blank" rel="noopener noreferrer" class="font-semibold text-blue-600 dark:text-blue-400 hover:underline">api/victoryshares/index.json</a> generated from <a href="https://www.vcm.com/products/victoryshares-etfs/victoryshares-etfs-list" target="_blank" rel="noopener noreferrer" class="font-semibold text-blue-600 dark:text-blue-400 hover:underline">official VictoryShares ETF catalog and fund JSON</a> + SEC EDGAR N-PORT-P (Victory Portfolios II, CIK 0001547580 — holdings fallback only) + Yahoo Finance (adjusted market-price history; no official daily NAV history)</span>
  `;
  el.subtitle.querySelectorAll('a[data-activate-fund]').forEach((link: any) => {
    link.addEventListener('click', () => activateFund(link.dataset.activateFund || ''));
  });
}

function renderSubtitle(text?: string): void {
  renderSubtitleDetails(text);
  renderHeaderSummary(el.subtitle, state.selected, state.activeFundTicker, activateFund);
}

function setStatusRow(message: string, tone: 'info' | 'error'): void {
  el.tableBody.innerHTML = `<tr><td colspan="10" class="py-12 text-center ${tone === 'error' ? 'text-rose-500 dark:text-rose-300' : 'text-slate-400 dark:text-slate-500'}">${escapeHtml(message)}</td></tr>`;
}

// =========================================================================
// 8. Selection & blacklist
// =========================================================================

/** Active fund fallback: if the active fund was deselected, fall back to the
 *  first remaining selected fund (or none). */
function updateActiveFundFallback(): void {
  // Bulk selection writers (the filtered header checkbox and the All ETFs
  // pill) can add the first selected fund without going through toggleFund.
  // Keep a selected fund active in that case too, otherwise the selected-tabs
  // panel renders as an empty shell until the next page reload restores the
  // fallback in loadCatalog().
  if (!state.activeFundTicker || !state.selected.has(state.activeFundTicker)) {
    state.activeFundTicker = Array.from(state.selected)[0] || null;
  }
}

/** Shared trailer for every selection writer: keeps localStorage, tabs,
 *  subtitle badges, per-sheet counts and the Watchlist (visibility, loading
 *  state, count) in sync immediately — no extra click needed. */
function afterSelectionChange(changed?: string[]): void {
  updateActiveFundFallback();
  persistSelection();
  const tabBefore = state.activeTab;
  ensureValidTab();
  if (changed && state.activeTab === tabBefore && isEtfCatalogTab(state.activeTab)) patchCatalogSelection(changed);
  else render();
  void ensureHoldingsForSelection();
}

/**
 * A selection change only moves the Use checkbox and the row highlight of the catalog table. Rebuilding every mounted row for it
 * costs more the further the table was scrolled (about 0.3 s at 1400 rows), so the changed rows are patched in place.
 */
function patchCatalogSelection(tickers: string[]): void {
  for (const ticker of tickers) {
    const row = el.tableBody.querySelector(`tr[data-ticker="${CSS.escape(ticker)}"]`);
    if (!row) continue;
    const on = state.selected.has(ticker);
    row.classList.toggle('selected-row', on);
    const box: any = row.querySelector('input[data-checkbox]');
    if (box) box.checked = on;
  }
  const rows = visibleCatalogRows();
  const head: any = el.tableHead.querySelector('#select-all-checkbox');
  if (head) head.checked = rows.length > 0 && rows.every(fund => state.selected.has(fund.ticker));
  renderTabs();
  renderCatalogStatus(rows);
}

/** Row Use checkbox (or row click): toggles exactly one ETF. */
function toggleFund(ticker: string): void {
  const cleanTicker = sanitizeTicker(ticker);
  if (!cleanTicker) return;

  if (state.selected.has(cleanTicker)) {
    state.selected.delete(cleanTicker);
  } else {
    state.selected.add(cleanTicker);
    state.activeFundTicker = cleanTicker;
  }

  afterSelectionChange([cleanTicker]);
  const activeTicker = state.activeFundTicker;
  if (activeTicker && state.activeTab.startsWith('detail:')) {
    void loadFundMeta(activeTicker).then(meta => {
      // Refresh per-sheet counts once the meta arrives (e.g. Distributions).
      if (meta && state.activeFundTicker === activeTicker && state.activeTab.startsWith('detail:')) render();
    });
  }
}

/** Header Use checkbox: scope is exactly the rows currently rendered by the
 *  catalog table (catalog + active search filter + blacklist exclusion).
 *  Checking selects all visible rows; unchecking deselects visible rows only
 *  (hidden selections survive). */
function toggleVisibleSelection(selectAll: boolean): void {
  withBusy(selectAll ? 'Selecting ETFs…' : 'Clearing the selection…', () => {
    visibleCatalogRows().forEach(fund => {
      if (selectAll) state.selected.add(fund.ticker);
      else state.selected.delete(fund.ticker);
    });
    afterSelectionChange();
  });
}

/** All ETFs pill checkbox: scope is always every non-blacklisted ETF in the
 *  entire catalog, operating from any tab under any filter. Toggle-only — it
 *  never navigates away from the current view. */
function toggleAllCatalogEfts(selectAll: boolean): void {
  withBusy(selectAll ? 'Selecting ETFs…' : 'Clearing the selection…', () => {
    state.funds.filter(fund => !state.blacklist.has(fund.ticker)).forEach(fund => {
      if (selectAll) state.selected.add(fund.ticker);
      else state.selected.delete(fund.ticker);
    });
    afterSelectionChange();
  });
}

/** Activates a selected fund from a clickable ticker badge (subtitle or
 *  Watchlist ETF badges) without changing the selection. */
function activateFund(ticker: string): void {
  const clean = sanitizeTicker(ticker);
  if (!clean || !state.selected.has(clean)) return;
  state.activeFundTicker = clean;
  persistSelection();
  if (state.activeTab.startsWith('detail:')) {
    resetSheetPaging();
    render();
    maybeLoadMoreRows();
  } else {
    render();
  }
}

/**
 * Everything the Clear dialog can reset. Each item has a stable id (the remembered choice is stored by id), the saved keys that
 * are removed (a reload shows the first-visit view) and reset(), which puts the state back to its default. The theme is not
 * listed, so it is always kept.
 */
type ResetItem = { id: string; label: string; keys: string[]; reset(): void };
const CLEAR_CHOICES_KEY = `${THEME_KEY.replace(/-theme$/, '')}-clear-choices`; // what the Clear dialog had ticked at the last OK (not reset by Clear itself)
const RESET_ITEMS: ResetItem[] = [
  { id: 'selected-etfs', label: 'Selected ETFs', keys: [SELECTED_KEY, ACTIVE_FUND_KEY], reset: () => { state.selected = new Set(DEFAULT_SELECTED_TICKERS); state.activeFundTicker = Array.from(state.selected)[0] || null; } },
  { id: 'searches', label: 'Searches', keys: [FILTERS_KEY, LEGACY_FILTERS_KEY], reset: () => { state.queryByTab = {}; } },
  { id: 'sort-order', label: 'Sort order', keys: [SORTS_KEY], reset: () => { state.sortByTab = {}; } },
  { id: 'open-tab', label: 'Open tab', keys: [SITE_STATE_KEY], reset: () => { state.activeTab = 'All'; } },
  { id: 'shown-asset-classes', label: 'Shown asset classes', keys: [HIDDEN_CATEGORIES_KEY], reset: () => { hiddenCategories = new Set(); } },
  { id: 'shown-columns', label: 'Shown columns', keys: [COLUMN_VISIBILITY_KEY], reset: () => { hiddenColumns = new Set(); } },
  { id: 'column-filters-and-types', label: 'Column filters and types', keys: [COLUMN_FILTERS_KEY, COLUMN_TYPES_KEY], reset: () => { columnFilterState.filters = {}; columnFilterState.typeOverrides = {}; } },
  { id: 'filters-on-off', label: 'Filters on/off', keys: [SHOW_FILTERS_KEY], reset: () => { columnFilterState.show = true; } },
  { id: 'sticky', label: 'Sticky #', keys: [STICKY_RANK_KEY], reset: () => { columnFilterState.sticky = false; } },
  { id: 'remembered-table-views', label: 'Remembered table views', keys: [VIEW_KEY], reset: () => { savedViews = {}; settledViewTabs.clear(); restoringViewTabs.clear(); clearTimeout(saveViewTimer); } },
  { id: 'blacklist', label: 'Blacklist', keys: [BLACKLIST_KEY], reset: () => { state.blacklist.clear(); } },
];

/** Resets the chosen items to the first-visit state at once. */
function applyClear(ids: Set<string>): void {
  const picked = RESET_ITEMS.filter(item => ids.has(item.id));
  if (!picked.length) return;
  picked.forEach(item => item.reset());
  picked.forEach(item => { item.keys.forEach(filterStorageRemove); });
  [columnsDd, categoriesDd].forEach(dd => dd?.close());
  renderColumnsButton();
  filterTimers.forEach(timer => clearTimeout(timer));
  filterTimers.clear();
  // caches keyed by the state that was just reset: rebuilt on the next render
  baselineCache = null;
  watchlistCache = null;
  watchlistChunkSig = '';
  applySortForTab(state.activeTab);
  resetSheetPaging();
  if (ids.has('searches')) el.searchInput.value = '';
  syncSearchInput();
  if (ids.has('remembered-table-views')) {
    el.tableScroll.scrollTop = 0;
    el.tableScroll.scrollLeft = 0;
  }
  renderBlacklistPanel();
  render(false);
}

/** Which items were ticked the last time OK was pressed; an item never seen before is ticked. */
function loadClearChoices(): Record<string, boolean> {
  try {
    const saved = JSON.parse(localStorage.getItem(CLEAR_CHOICES_KEY) || '{}');
    return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
  } catch {
    return {};
  }
}

/**
 * The Clear button: a dialog in the style of the app lists what can be reset (all ticked the first time, afterwards as
 * it was left at the last OK). Enter is OK, Esc or a click outside is Cancel, Cancel changes and remembers nothing.
 */
function clearSelectionAndSearch(): void {
  if (document.getElementById('clear-dialog')) return;
  const saved = loadClearChoices();
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const backdrop = document.createElement('div');
  backdrop.id = 'clear-dialog';
  backdrop.className = 'clear-backdrop ui-modal-backdrop';
  backdrop.innerHTML = `
    <div class="clear-modal ui-modal ui-modal-sm" role="dialog" aria-modal="true" aria-labelledby="clear-title">
      <div class="ui-modal-head"><h2 id="clear-title" class="ui-modal-title">Clear</h2></div>
      <div class="ui-modal-body">
      <p class="ui-hint">Choose what to reset to the first-visit view. Your choice is remembered for the next time.</p>
      <div class="clear-tools">
        <button type="button" class="dd-act" data-clear-all>All</button>
        <button type="button" class="dd-act" data-clear-none>None</button>
      </div>
      <div class="clear-list">
        ${RESET_ITEMS.map(item => `<label class="clear-row dd-opt"><input type="checkbox" data-clear-id="${item.id}" class="ui-check" ${saved[item.id] === false ? '' : 'checked'} /><span>${escapeHtml(item.label)}</span></label>`).join('')}
      </div>
      </div>
      <div class="ui-modal-foot">
        <button type="button" class="ui-btn" data-clear-cancel>Cancel<kbd>Esc</kbd></button>
        <button type="button" class="ui-btn is-danger-solid" data-clear-ok>OK<kbd>Enter</kbd></button>
      </div>
    </div>`;
  document.body.appendChild(backdrop);
  const boxes = Array.from(backdrop.querySelectorAll<HTMLInputElement>('input[data-clear-id]'));
  const okBtn = backdrop.querySelector<HTMLButtonElement>('[data-clear-ok]');
  const allBtn = backdrop.querySelector<HTMLButtonElement>('[data-clear-all]');
  const noneBtn = backdrop.querySelector<HTMLButtonElement>('[data-clear-none]');
  const cancelBtn = backdrop.querySelector<HTMLButtonElement>('[data-clear-cancel]');
  if (!okBtn || !allBtn || !noneBtn || !cancelBtn) return;
  const syncOk = (): void => { okBtn.disabled = !boxes.some(box => box.checked); };
  const close = (): void => {
    document.removeEventListener('keydown', onKey, true);
    backdrop.remove();
    if (opener && typeof opener.focus === 'function') opener.focus();
  };
  const ok = (): void => {
    if (okBtn.disabled) return;
    const choices: Record<string, boolean> = {};
    boxes.forEach(box => { choices[box.dataset.clearId || ''] = box.checked; });
    try { localStorage.setItem(CLEAR_CHOICES_KEY, JSON.stringify(choices)); } catch { /* private mode: the choice is simply not remembered */ }
    close();
    applyClear(new Set(Object.keys(choices).filter(id => choices[id])));
  };
  const onKey = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === 'Enter') {
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target && target.closest('[data-clear-cancel], [data-clear-all], [data-clear-none]')) return; // Enter on a focused button presses that button
      event.preventDefault();
      event.stopPropagation();
      ok();
    } else if (event.key === 'Tab') {
      const focusable = Array.from(backdrop.querySelectorAll<HTMLElement>('input, button:not(:disabled)'));
      const index = document.activeElement instanceof HTMLElement ? focusable.indexOf(document.activeElement) : -1;
      const next = event.shiftKey ? (index <= 0 ? focusable.length - 1 : index - 1) : (index === focusable.length - 1 ? 0 : index + 1);
      event.preventDefault();
      focusable[next].focus();
    }
  };
  document.addEventListener('keydown', onKey, true);
  backdrop.addEventListener('mousedown', event => { if (event.target === backdrop) close(); });
  backdrop.addEventListener('change', syncOk);
  allBtn.addEventListener('click', () => { boxes.forEach(box => { box.checked = true; }); syncOk(); });
  noneBtn.addEventListener('click', () => { boxes.forEach(box => { box.checked = false; }); syncOk(); });
  cancelBtn.addEventListener('click', close);
  okBtn.addEventListener('click', ok);
  syncOk();
  okBtn.focus();
}

function blacklistTickers(rawTickers: string[]): void {
  const known = new Set(state.funds.map(fund => fund.ticker));
  rawTickers
    .flatMap(raw => String(raw || '').split(/[\s,;]+/))
    .map(sanitizeTicker)
    .filter(Boolean)
    .filter(ticker => known.has(ticker))
    .forEach(ticker => state.blacklist.add(ticker));
  state.selected = new Set(Array.from(state.selected).filter(ticker => !state.blacklist.has(ticker)));
  if (state.activeFundTicker && state.blacklist.has(state.activeFundTicker)) {
    state.activeFundTicker = Array.from(state.selected)[0] || null;
  }
  persistBlacklist();
  persistSelection();
  ensureValidTab();
  render();
  void ensureHoldingsForSelection();
}

function submitBlacklistInput(): void {
  blacklistTickers([el.blacklistInput.value || '']);
  el.blacklistInput.value = '';
  fitTableHeight();
}

function unblacklistTicker(ticker: string): void {
  state.blacklist.delete(sanitizeTicker(ticker));
  persistBlacklist();
  render();
}

function clearBlacklist(): void {
  state.blacklist.clear();
  persistBlacklist();
  render();
}

function renderBlacklistPanel(): void {
  el.blacklistChips.innerHTML = '';
  const tickers = Array.from(state.blacklist).sort();
  tickers.forEach(ticker => {
    const chip = document.createElement('span');
    chip.className = 'ui-chip is-danger';
    chip.innerHTML = `${escapeHtml(ticker)}<button data-unblacklist="${escapeHtml(ticker)}" class="ui-x" title="Remove ${escapeHtml(ticker)} from blacklist">✕</button>`;
    el.blacklistChips.appendChild(chip);
  });
  el.blacklistEmpty.classList.toggle('hidden', tickers.length > 0);
  el.blacklistChips.querySelectorAll('button[data-unblacklist]').forEach((button: any) => {
    button.addEventListener('click', () => unblacklistTicker(button.dataset.unblacklist || ''));
  });
  syncBlacklistPanelHeight();
}

/**
 * The blacklist panel's max-height is content-driven (an unbounded number of
 * chips), unlike the fixed-height detail nav, so it can't use a static
 * max-height in CSS -- it's measured from scrollHeight instead, and
 * re-measured on every render so the panel resizes smoothly as chips are
 * added or removed while it's open.
 */
function syncBlacklistPanelHeight(): void {
  el.blacklistPanel.style.maxHeight = el.blacklistPanel.classList.contains('is-visible')
    ? `${el.blacklistPanel.scrollHeight}px`
    : '';
}

// =========================================================================
// 9. Actions & exports (CSV, TXT, Copy Tickers)
// =========================================================================

function currentExportRows(): { headers: string[]; rows: string[][]; scope: string } {
  if (state.activeTab === 'watchlist') {
    return {
      headers: ['#', 'Ticker', 'Name', 'ETFs', '# ETFs', 'Weight Sum (%)', 'Max Weight (%)', 'Identifiers'],
      rows: getVisibleWatchlistRows().map((row, index) => [
        String(rowNumber(row, index)),
        row.symbol,
        row.name,
        row.funds.join('|'),
        String(row.fundCount),
        row.weightSum === null ? '' : row.weightSum.toFixed(6), // unpublished weight: empty, never a crash
        row.maxWeight === null ? '' : row.maxWeight.toFixed(6),
        row.cusips.join('|'),
      ]),
      scope: 'watchlist',
    };
  }

  if (state.activeTab === 'detail:overview') {
    const fund = getActiveFund();
    const monthEnd = (fund && fund.returns && fund.returns.monthEnd) || {};
    const quarterEnd = (fund && fund.returns && fund.returns.quarterEnd) || {};
    return {
      headers: ['#', 'Ticker', 'Fund Name', 'Category', 'TER', 'NAV', 'Net Assets ($)', 'YTD (ME)', '1Y (ME)', '3Y (ME)', '5Y (ME)', '10Y (ME)', 'SI Ann. (ME)', 'ME As Of', '1Y (QE)', '3Y (QE)', 'Inception', 'Holdings', 'History'],
      rows: [[
        '1',
        fund ? fund.ticker : '',
        fund ? fund.name : '',
        fund ? fund.category : '',
        fund ? fund.ter : '',
        fund ? fund.nav : '',
        fund ? numberCell(fund.aumValue) : '',
        numberCell(monthEnd.ytd),
        numberCell(monthEnd.yr1),
        numberCell(monthEnd.yr3),
        numberCell(monthEnd.yr5),
        numberCell(monthEnd.yr10),
        numberCell(monthEnd.sinceInception),
        monthEnd.asOfDate || '',
        numberCell(quarterEnd.yr1),
        numberCell(quarterEnd.yr3),
        fund ? fund.inceptionDate : '',
        fund ? String(fund.holdings) : '0',
        fund ? String(fund.history) : '0',
      ]],
      scope: fund ? `${fund.ticker}-overview` : 'overview',
    };
  }

  if (state.activeTab === 'detail:distributions') {
    const fund = getActiveFund();
    const meta = fund ? fundMetaCache.get(fund.ticker) : null;
    const worksheet = meta && meta.distributions ? meta.distributions : { headers: [], rows: [] };
    return {
      headers: ['#', ...(worksheet.headers || [])],
      rows: sheetView('distributions', worksheet.headers || [], worksheet.rows || [], []).map((row: any, index: number) => [String(rowNumber(row, index)), ...row.values]),
      scope: fund ? `${fund.ticker}-distributions` : 'distributions',
    };
  }

  if (state.activeTab === 'detail:holdings' || state.activeTab === 'detail:history') {
    const sheet = state.activeTab === 'detail:history' ? 'history' : 'holdings';
    const fund = getActiveFund();
    const entry = fund ? sheetState.get(sheetKey(sheet)) : null;
    if (entry) {
      return {
        headers: ['#', ...entry.headers],
        rows: sheetView(sheet, entry.headers, entry.rows, NUMERIC_SHEET_HEADERS).map((row: any, index: number) => [String(rowNumber(row, index)), ...row.values]),
        scope: fund ? `${fund.ticker}-${sheet}` : sheet,
      };
    }
    return { headers: [], rows: [], scope: sheet };
  }

  return {
    headers: ['#', 'Selected', 'Ticker', 'Fund Name', 'Type', 'NAV', '52W Range (%)', '52W Low ($)', '52W High ($)', 'Net Assets ($)', 'Expense (%)', 'Dividend Yield (%)', 'SEC Yield (%)', 'Frequency', 'YTD Return (%)', 'TR 1Y (%)', 'TR 3Y (%)', 'TR 5Y (%)', 'TR 10Y (%)', 'CAGR 3Y (%)', 'CAGR 5Y (%)', 'CAGR 10Y (%)', 'SI Ann. (%)', 'Return As Of', 'Inception', 'Holdings', 'History', 'As Of'],
    rows: filteredCatalogFunds().map((fund, index) => [
      String(rowNumber(fund, index)),
      state.selected.has(fund.ticker) ? 'yes' : 'no',
      fund.ticker,
      fund.name,
      fund.category,
      fund.nav || '',
      numberCell(fund.range52w),
      numberCell(fund.week52Low),
      numberCell(fund.week52High),
      numberCell(fund.aumValue),
      numberCell(fund.terValue),
      numberCell(fund.dividendYield),
      numberCell(fund.secYield),
      fund.dividendFrequency || '',
      numberCell(fund.ytd),
      numberCell(fund.yr1),
      numberCell(fund.tr3y),
      numberCell(fund.tr5y),
      numberCell(fund.tr10y),
      numberCell(fund.cagr3y),
      numberCell(fund.cagr5y),
      numberCell(fund.cagr10y),
      numberCell(fund.si),
      fund.returnAsOf || '',
      fund.inceptionDate || '',
      String(fund.holdings),
      String(fund.history),
      fund.asOfDate || '',
    ]),
    scope: 'etfs',
  };
}

// ---- ui-std table-actions: start ----
/** The `Ticker` column of a detail table, -1 when it has none (History, Distributions, sheets without tickers). */
function tickerColumn(headers: string[]): number {
  return headers.findIndex(header => /^ticker$/i.test(String(header).trim()));
}

/** Tickers of the rows in their order: blank and dash cells out, each once. */
function tickerValues(rows: string[][], column: number): string[] {
  if (column < 0) return [];
  const values = rows.map(row => String(row[column] ?? '').trim()).filter(value => value && !/^(-+|—|–|n\/a)$/i.test(value));
  return Array.from(new Set(values));
}

/** Headers of the open detail table, without building its rows. */
function tabHeaders(): string[] {
  if (state.activeTab === 'detail:overview') return ['Ticker'];
  const fund = getActiveFund();
  if (!fund) return [];
  if (state.activeTab === 'detail:distributions') {
    const meta = fundMetaCache.get(fund.ticker);
    return (meta && meta.distributions && meta.distributions.headers) || [];
  }
  const sheet = activeSheetTab();
  const entry = sheet ? sheetState.get(sheetKey(sheet)) : null;
  return entry ? entry.headers : [];
}

/** Copy Tickers and Export .txt are off on a detail tab whose table has no Ticker column. */
function renderTableActions(): void {
  if (el.resetBtn.disabled) return; // the catalog is not loaded yet
  const off = isDetailTab(state.activeTab) && tickerColumn(tabHeaders()) < 0;
  el.copyBtn.disabled = off;
  el.copyBtn.title = off ? 'This table has no Ticker column' : '';
  const txt = el.exportTxtBtn;
  if (!txt.dataset.about) txt.dataset.about = txt.title; // the tooltip of index.html, kept for the Guide while the item is off
  txt.disabled = off;
  txt.title = off ? 'This table has no Ticker column' : txt.dataset.about;
}

/** The sheet of the open tab while it still has pages to fetch, else null. */
function partialSheet(): { ticker: string; entry: SheetEntry } | null {
  const sheet = activeSheetTab();
  const fund = sheet ? getActiveFund() : null;
  const entry = sheet && fund ? sheetState.get(sheetKey(sheet)) : null;
  return fund && entry && entry.nextPage < entry.manifest.pages.length ? { ticker: fund.ticker, entry } : null;
}

function tableActionNote(message: string, lifeMs: number): void {
  let note = document.getElementById('table-action-note');
  if (!note) {
    note = document.createElement('div');
    note.id = 'table-action-note';
    note.setAttribute('role', 'status');
    note.className = 'ui-panel fixed bottom-10 left-1/2 z-50 -translate-x-1/2 px-4 py-2 text-sm shadow-lg';
    document.body.appendChild(note);
  }
  note.textContent = message;
  note.hidden = !message;
  clearTimeout(tableActionNoteTimer);
  if (message && lifeMs) tableActionNoteTimer = setTimeout(() => tableActionNote('', 0), lifeMs);
}
var tableActionNoteTimer: ReturnType<typeof setTimeout> | undefined; // var: hoisted, safe wherever the block stands

/** True on the Watchlist while the holdings of a selected fund are not whole: they still load, or a page failed. */
function partialWatchlist(): boolean {
  return state.activeTab === 'watchlist' && Array.from(state.selected).some(ticker => !holdingsComplete.has(ticker));
}

/** loadWholeSheet of the Watchlist: the holdings of every selected fund, a failed one is asked again. */
async function loadWholeWatchlist(): Promise<boolean> {
  if (!partialWatchlist()) return true;
  tableActionNote('Loading all rows…', 0);
  holdingsFailed.clear();
  const queue = Array.from(state.selected).filter(ticker => !holdingsComplete.has(ticker));
  const workers = Array.from({ length: Math.min(HOLDINGS_CONCURRENCY, queue.length) }, async () => {
    for (let ticker = queue.shift(); ticker; ticker = queue.shift()) {
      try {
        if (!await loadAllHoldingsForTicker(ticker)) continue;
        holdingsComplete.add(ticker);
        holdingsFailed.delete(ticker);
      } catch (error) {
        console.error(`Failed to load ${ticker} holdings:`, error);
        holdingsFailed.add(ticker);
      }
    }
  });
  await Promise.all(workers);
  const open = state.activeTab === 'watchlist';
  const whole = open && !partialWatchlist();
  tableActionNote(open && !whole ? 'Not all rows could be loaded, so nothing was copied or saved. Try again.' : '', 6000);
  render();
  return whole;
}

/**
 * Fetches the rest of the pages of the open sheet. False when a page failed (the user is told, nothing must be
 * copied or written) or when another tab or fund was opened in the meantime.
 */
async function loadWholeSheet(): Promise<boolean> {
  if (state.activeTab === 'watchlist') return loadWholeWatchlist();
  const partial = partialSheet();
  if (!partial) return true;
  const { ticker, entry } = partial;
  const tab = state.activeTab;
  tableActionNote('Loading all rows…', 0);
  try {
    while (entry.nextPage < entry.manifest.pages.length) await appendSheetPage(ticker, entry);
  } catch (error) {
    console.error(`Failed to load all ${ticker} rows:`, error);
    tableActionNote('Not all rows could be loaded, so nothing was copied or saved. Try again.', 6000);
    return false;
  }
  tableActionNote('', 0);
  if (state.activeTab !== tab || state.activeFundTicker !== ticker) return false;
  render();
  return true;
}

function showCopied(): void {
  el.copyBtn.textContent = 'Copied!';
  setTimeout(() => { el.copyBtn.textContent = 'Copy Tickers'; }, 1000);
}

/** The tickers of the shown rows in the shown order, each once (Export .txt). */
function shownTickers(): string[] {
  if (state.activeTab === 'watchlist') return watchlistTickers(getVisibleWatchlistRows());
  if (!isDetailTab(state.activeTab)) return filteredCatalogFunds().map(fund => fund.ticker);
  const data = currentExportRows();
  return tickerValues(data.rows, tickerColumn(data.headers));
}

/** The same tickers sorted by name (Copy Tickers). */
function currentTickers(): string[] {
  return shownTickers().sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

function copyTickers(): void {
  if (!partialSheet() && !partialWatchlist()) {
    const values = currentTickers();
    if (values.length) void copyText(values.join(', ')).then(showCopied);
    return;
  }
  const text = loadWholeSheet().then(ok => {
    const values = ok ? currentTickers() : [];
    if (!values.length) throw new Error('nothing to copy');
    return values.join(', ');
  });
  // the clipboard is asked inside the click: after the page loads some browsers refuse a late writeText
  const written = navigator.clipboard && typeof ClipboardItem === 'function' && navigator.clipboard.write
    ? navigator.clipboard.write([new ClipboardItem({ 'text/plain': text.then(value => new Blob([value], { type: 'text/plain' })) })]).catch(() => text.then(copyText))
    : text.then(copyText);
  void written.then(showCopied, () => undefined);
}

function exportCsv(): void {
  void loadWholeSheet().then(ok => {
    const exportData = currentExportRows();
    if (!ok || !exportData.rows.length) return;
    downloadText(
      toCsv([exportData.headers, ...exportData.rows.map(row => row.map(cell => String(cell ?? '')))]),
      exportFileName(exportData.scope, 'csv'),
      'text/csv;charset=utf-8;',
    );
  });
}

function exportTxt(): void {
  void loadWholeSheet().then(ok => {
    if (!ok) return;
    const values = shownTickers();
    if (!values.length) { tableActionNote('The shown rows have no tickers, so nothing was saved.', 6000); return; }
    downloadText(values.join('\n'), exportFileName(currentExportRows().scope, 'txt'), 'text/plain;charset=utf-8;');
  });
}
// ---- ui-std table-actions: end ----

// =========================================================================
// 10. Scroll fix: only the table scrolls (same fix as daggerok/iShares)
// =========================================================================

function fitTableHeight(): void {
  const rect = el.tableScroll.getBoundingClientRect();
  // below the table: the border of its card, the bottom padding of main (one gutter) and the footer, so the footer ends at the bottom of the window
  const card = el.tableScroll.parentElement;
  const main = document.querySelector('main');
  const footer = document.querySelector('footer');
  const below = (card ? parseFloat(getComputedStyle(card).borderBottomWidth) : 0) + (main ? parseFloat(getComputedStyle(main).paddingBottom) : 0) + (footer ? footer.getBoundingClientRect().height : 0);
  const max = Math.max(240, window.innerHeight - rect.top - below);
  el.tableScroll.style.maxHeight = `${max}px`;
}

// =========================================================================
// 11. State persistence
// =========================================================================

function persistSelection(): void {
  localStorage.setItem(SELECTED_KEY, JSON.stringify(Array.from(state.selected)));
  if (state.activeFundTicker) localStorage.setItem(ACTIVE_FUND_KEY, state.activeFundTicker);
  else localStorage.removeItem(ACTIVE_FUND_KEY);
}

function persistBlacklist(): void {
  localStorage.setItem(BLACKLIST_KEY, JSON.stringify(Array.from(state.blacklist)));
}

function cleanFilterMap(source: Record<string, unknown>): Record<string, string> {
  const clean: Record<string, string> = {};
  for (const [tab, query] of Object.entries(source)) {
    if (typeof query === 'string' && query.length > 0) clean[tab] = query;
  }
  return clean;
}

function persistSearches(): void {
  try {
    const clean = cleanFilterMap(state.queryByTab);
    if (Object.keys(clean).length > 0) {
      localStorage.setItem(FILTERS_KEY, JSON.stringify(clean));
    } else {
      localStorage.removeItem(FILTERS_KEY);
    }
    localStorage.removeItem(LEGACY_FILTERS_KEY);
    persistSiteState();
  } catch {
    /* quota or private mode */
  }
}

function persistSiteState(): void {
  try {
    let saved: Record<string, unknown> = {};
    try {
      const raw = localStorage.getItem(SITE_STATE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) saved = parsed;
      }
    } catch {
      saved = {};
    }
    // sheetFilter mirrors the dedicated per-tab filter map so older sessions
    // can migrate without reintroducing a global search string.
    saved.sheetFilter = cleanFilterMap(state.queryByTab);
    saved.activeTab = state.activeTab;
    localStorage.setItem(SITE_STATE_KEY, JSON.stringify(saved));
  } catch {
    /* quota or private mode */
  }
}

function persistTabSorts(): void {
  localStorage.setItem(SORTS_KEY, JSON.stringify(state.sortByTab));
}

function restoreTabSorts(): void {
  try {
    const saved = JSON.parse(localStorage.getItem(SORTS_KEY) || '{}') || {};
    const sorts: Record<string, { key: string; dir: SortDirection }> = {};
    Object.keys(saved).forEach(tab => {
      const entry = saved[tab];
      // Keep only well-formed entries; stale keys from older schemas simply
      // sort a missing column (stable no-op) and never break rendering.
      if (entry && typeof entry.key === 'string' && entry.key !== '' && (entry.dir === 'asc' || entry.dir === 'desc')) {
        sorts[tab] = { key: entry.key, dir: entry.dir };
      }
    });
    state.sortByTab = sorts;
  } catch {
    state.sortByTab = {};
  }
}

function restoreSelectedEtfs(): void {
  try {
    const saved = JSON.parse(localStorage.getItem(SELECTED_KEY) || '[]');
    state.selected = new Set((Array.isArray(saved) ? saved : []).map(sanitizeTicker).filter(Boolean));
    if (!state.selected.size && localStorage.getItem(SELECTED_KEY) === null) state.selected = new Set(DEFAULT_SELECTED_TICKERS);
  } catch {
    state.selected = new Set(DEFAULT_SELECTED_TICKERS);
  }
  const savedActive = sanitizeTicker(localStorage.getItem(ACTIVE_FUND_KEY) || '');
  state.activeFundTicker = savedActive && state.selected.has(savedActive) ? savedActive : (Array.from(state.selected)[0] || null);
}

function restoreBlacklist(): void {
  try {
    const saved = JSON.parse(localStorage.getItem(BLACKLIST_KEY) || 'null');
    if (Array.isArray(saved)) state.blacklist = new Set(saved.map(sanitizeTicker));
  } catch {
    // Ignore malformed storage.
  }
}

/** Boot sanitization: only non-empty string values survive; malformed JSON
 *  or non-object payloads are dropped instead of crashing the app. */
function sanitizeFilterMap(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return cleanFilterMap(value as Record<string, unknown>);
}

function restoreSiteState(): { activeTab: string | null; sheetFilter: Record<string, string> } {
  let activeTab: string | null = null;
  let sheetFilter: Record<string, string> = {};
  try {
    const raw = localStorage.getItem(SITE_STATE_KEY);
    if (raw) {
      const saved = JSON.parse(raw);
      if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
        if (typeof saved.activeTab === 'string' && saved.activeTab) activeTab = saved.activeTab;
        sheetFilter = sanitizeFilterMap(saved.sheetFilter);
      }
    }
  } catch {
    /* corrupt storage: fall back to defaults */
  }
  return { activeTab, sheetFilter };
}

function restoreSearches(mirror: Record<string, string> = {}): void {
  // Priority (highest last): site-state sheetFilter mirror (oldest), the
  // legacy pre-rename key, then the dedicated per-tab filter key.
  const filters: Record<string, string> = { ...mirror };
  const ingest = (raw: string | null): void => {
    if (!raw) return;
    try {
      Object.assign(filters, sanitizeFilterMap(JSON.parse(raw)));
    } catch {
      /* corrupt entry: dropped */
    }
  };
  ingest(localStorage.getItem(LEGACY_FILTERS_KEY));
  ingest(localStorage.getItem(FILTERS_KEY));
  state.queryByTab = filters;
}

// =========================================================================
// 12. Bootstrap lifecycle
// =========================================================================

// =========================================================================
// 12. N-PORT upload (drag & drop, client-side parse; iShares dropzone twin)
// =========================================================================

/**
 * Parses a SEC Form N-PORT-P primary_doc.xml in the browser (DOMParser, no
 * network). Same normalization as the Bun updater, so uploaded holdings
 * merge into the Watchlist exactly like static-feed holdings.
 */
function parseNportUpload(text: string): { seriesName: string; repPdDate: string; headers: string[]; rows: string[][] } {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('not a valid XML file');
  const headers = ['Name', 'Ticker', 'Identifier', 'Weight', 'Market Value', 'Shares Held', 'Asset Category'];
  const rows: string[][] = [];
  let seriesName = '';
  let repPdDate = '';
  const all = doc.getElementsByTagName('*');
  let inGenInfo = false;
  for (let i = 0; i < all.length; i++) {
    const node = all[i];
    const tag = node.localName || '';
    if (tag === 'genInfo') inGenInfo = true;
    if (inGenInfo && !seriesName && tag === 'seriesName') seriesName = (node.textContent || '').trim();
    if (inGenInfo && !repPdDate && tag === 'repPdDate') repPdDate = (node.textContent || '').trim();
    if (tag === 'invstOrSecs') inGenInfo = false;
    if (tag !== 'invstOrSec') continue;
    const pick = (parent: Element, name: string): string => {
      const children = parent.getElementsByTagName('*');
      for (let c = 0; c < children.length; c++) {
        if ((children[c].localName || '') === name) return (children[c].textContent || '').trim();
      }
      return '';
    };
    const name = pick(node, 'name') || pick(node, 'title') || '-';
    const cusip = pick(node, 'cusip');
    let identifier = cusip && cusip.toUpperCase() !== 'N/A' ? cusip : '';
    if (!identifier) {
      const ids = node.getElementsByTagName('*');
      for (let c = 0; c < ids.length; c++) {
        const value = ids[c].getAttribute && ids[c].getAttribute('value');
        if (value && ['isin', 'sedol', 'other', 'cusip'].includes(ids[c].localName || '')) {
          identifier = value;
          break;
        }
      }
    }
    let marketValue = pick(node, 'valUSD');
    let balance = pick(node, 'balance');
    rows.push([
      name,
      '-',
      identifier || '-',
      pick(node, 'pctVal') || '0',
      marketValue || '0',
      balance || '-',
      pick(node, 'assetCat') || '-',
    ]);
  }
  if (!rows.length && !seriesName) throw new Error('no genInfo/invstOrSec entries found (is this a Form N-PORT primary_doc.xml?)');
  return { seriesName, repPdDate, headers, rows };
}

const uploadedFunds = new Map(); // ticker -> { headers, rows }

function normalizeUploadName(value: string): string {
  return String(value || '')
    .toUpperCase()
    .replace(/REG/ig, '')
    .replace(/\u00ae/g, '')
    .replace(/\u2122/g, '')
    .replace(/[^A-Z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\b(ETF|FUND|INDEX|THE)\b/g, '')
    .trim();
}

function setDropzoneState(stateName: 'loaded' | 'error' | null, text?: string): void {
  if (!dropzone || !dropzoneText) return;
  dropzone.classList.remove('dz-loaded', 'dz-error');
  if (stateName) dropzone.classList.add(stateName);
  if (text) dropzoneText.textContent = text;
}

function handleUploadedFile(file: File): void {
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const parsed = parseNportUpload(String(reader.result || ''));
      const known = state.funds.find(fund => normalizeUploadName(fund.name) === normalizeUploadName(parsed.seriesName));
      let ticker = known ? known.ticker : '';
      if (!ticker) {
        const answer = window.prompt(`Ticker symbol for "${parsed.seriesName}" (as listed on EDGAR):`, '');
        ticker = sanitizeTicker(answer);
      }
      if (!ticker) {
        setDropzoneState('error', 'Upload cancelled');
        window.setTimeout(() => setDropzoneState(null, 'Upload / Drop N-PORT XML'), 1600);
        return;
      }
      uploadedFunds.set(ticker, { headers: parsed.headers, rows: parsed.rows });

      // Merge the uploaded fund into the catalog (override static holdings).
      const base = known || {
        ticker, name: parsed.seriesName || ticker, category: 'Uploaded', fundPage: null, dataFile: null,
        ter: '—', terValue: null, nav: '—', navValue: null, aum: '—', aumValue: null,
        asOfDate: parsed.repPdDate || '—', inceptionDate: '—', exchange: '', closePrice: '—', closePriceValue: null,
        premiumDiscount: '—', premiumDiscountValue: null,
        distributions: { frequency: '—', exDate: '—', dividend: '—' },
        returns: { monthEnd: null, quarterEnd: null },
      };
      const indexFund: any = {
        ...base,
        ticker,
        name: parsed.seriesName || (known ? known.name : ticker),
        category: known ? known.category : 'Uploaded',
        metrics: (known && known.metrics) || { dividendYield: null, secYield: null },
        holdings: parsed.rows.length,
        history: known ? known.history : 0,
      };
      const row = normalizeFundRow(indexFund);
      const existingIndex = state.funds.findIndex(fund => fund.ticker === ticker);
      if (existingIndex >= 0) state.funds[existingIndex] = row;
      else state.funds.push(row);
      state.funds.sort((a, b) => a.ticker.localeCompare(b.ticker));
      baselineCache = null; // rows replaced in place: rank again

      // Holdings live in memory: feed the sheet cache + a minimal meta so
      // detail tabs, lazy paging and Watchlist aggregation all work.
      sheetState.set(`${ticker}:holdings`, { headers: parsed.headers, rows: parsed.rows, nextPage: 1, manifest: { pages: [], pageSize: parsed.rows.length, totalRows: parsed.rows.length }, loading: false });
      fundMetaCache.set(ticker, {
        ...fundMetaCache.get(ticker),
        ticker,
        name: row.name,
        category: row.category,
        source: { fundPage: row.fundPage, edgarFiling: null, nportDoc: null, provider: 'uploaded N-PORT XML (session only)' },
        distributions: { frequency: known && known.distributions ? known.distributions.frequency : '—', headers: ['Ex-Date', 'Amount'], rows: [] },
        holdings: { pages: [], pageSize: parsed.rows.length, totalRows: parsed.rows.length, asOfDate: parsed.repPdDate || 'uploaded' },
        history: known && fundMetaCache.get(ticker) ? fundMetaCache.get(ticker).history : { pages: [], pageSize: 0, totalRows: 0, asOfDate: '—' },
        uploaded: true,
      });

      setDropzoneState('loaded', `${uploadedFunds.size} fund${uploadedFunds.size === 1 ? '' : 's'} uploaded`);
      setStatus(`Loaded ${ticker} (${parsed.seriesName || 'N-PORT'}): ${parsed.rows.length} holdings${parsed.repPdDate ? ` as of ${parsed.repPdDate}` : ''}. Uploads live for this session.`, 'info');
      fitTableHeight();
      render();
    } catch (error) {
      console.error('Failed to parse uploaded file:', error);
      setDropzoneState('error', 'Invalid N-PORT XML');
      window.setTimeout(() => setDropzoneState(null, 'Upload / Drop N-PORT XML'), 2200);
    }
  };
  reader.readAsText(file);
}

function bindEvents(): void {
  el.searchInput.addEventListener('input', () => {
    setCurrentQuery(el.searchInput.value.trim());
    updateSearchClearBtn();
    render();
  });

  // 1-click clear: clears the active tab's filter from memory and storage,
  // clears the input, refocuses it and re-renders the current view.
  el.searchClearBtn.addEventListener('click', () => {
    el.searchInput.value = '';
    delete state.queryByTab[state.activeTab];
    persistSearches();
    updateSearchClearBtn();
    if (typeof el.searchInput.focus === 'function') el.searchInput.focus();
    render();
  });

  // N-PORT dropzone (iShares dropzone parity)
  if (dropzone && fileInput) {
    dropzone.addEventListener('click', () => fileInput.click());
    dropzone.addEventListener('dragover', (event: Event) => {
      event.preventDefault();
      dropzone.classList.add('dz-active');
    });
    dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dz-active'));
    dropzone.addEventListener('drop', (event: DragEvent) => {
      event.preventDefault();
      dropzone.classList.remove('dz-active');
      if (event.dataTransfer && event.dataTransfer.files.length) handleUploadedFile(event.dataTransfer.files[0]);
    });
    fileInput.addEventListener('change', (event: Event) => {
      const target: any = event.target;
      if (target && target.files && target.files.length) handleUploadedFile(target.files[0]);
    });
  }

  bindColumnFilterEvents();
  el.copyBtn.addEventListener('click', copyTickers);
  el.exportCsvBtn.addEventListener('click', exportCsv);
  el.exportTxtBtn.addEventListener('click', exportTxt);
  el.resetBtn.addEventListener('click', clearSelectionAndSearch);

  el.blacklistBtn.addEventListener('click', () => {
    const visible = el.blacklistPanel.classList.toggle('is-visible');
    el.blacklistBtn.setAttribute('aria-expanded', String(visible));
    renderBlacklistPanel();
    fitTableHeight();
  });
  el.blacklistAddBtn.addEventListener('click', submitBlacklistInput);
  el.blacklistInput.addEventListener('keydown', (event: any) => {
    if (event.key === 'Enter') submitBlacklistInput();
  });
  el.blacklistClearBtn.addEventListener('click', clearBlacklist);

  // One delegated listener per event type instead of per-row listeners re-attached on every render.
  el.tableBody.addEventListener('change', (event: any) => {
    const target = event.target;
    const checkbox = target && target.closest ? target.closest('input[data-checkbox]') : null;
    if (!checkbox) return;
    event.stopPropagation();
    toggleFund(checkbox.dataset.checkbox || '');
  });
  el.tableBody.addEventListener('click', (event: any) => {
    const target = event.target;
    if (!target || !target.closest) return;
    if (target.closest('input[data-checkbox]')) { event.stopPropagation(); return; }
    const blacklist = target.closest('button[data-blacklist]');
    if (blacklist) { event.stopPropagation(); blacklistTickers([blacklist.dataset.blacklist || '']); return; }
    const link = target.closest('a[data-activate-fund]');
    if (link) { event.stopPropagation(); activateFund(link.dataset.activateFund || ''); return; }
    if (target.closest('button[data-retry-holdings]')) { retryFailedHoldings(); return; }
    if (target.closest('#watchlist-more-row')) { growWatchlistChunk(); return; }
    if (target.closest('#sheet-more-row')) growSheetChunk();
  });

  // Paginated sheets: append more rows as the sentinel scrolls into view.
  if (typeof IntersectionObserver === 'function') {
    const observer = new IntersectionObserver(
      entries => {
        if (entries.some(entry => entry.isIntersecting)) maybeLoadMoreRows();
      },
      { root: el.tableScroll, rootMargin: '600px 0px' },
    );
    observer.observe(el.staticLoadSentinel);
  }
  el.staticLoadSentinel.addEventListener('click', () => maybeLoadMoreRows());
  el.tableScroll.addEventListener('scroll', () => {
    if (state.activeTab === 'watchlist') {
      // Chunked Watchlist: scrolling near the bottom extends the rendered
      // 250-row chunk; the full deduplicated set is never mounted at once.
      const distanceToBottom = el.tableScroll.scrollHeight - el.tableScroll.scrollTop - el.tableScroll.clientHeight;
      if (distanceToBottom < 600) growWatchlistChunk();
      return;
    }
    const sheet = activeSheetTab();
    if (!sheet || !state.activeFundTicker) return;
    const distanceToBottom = el.tableScroll.scrollHeight - el.tableScroll.scrollTop - el.tableScroll.clientHeight;
    if (distanceToBottom >= 600) return;
    if (growSheetChunk()) return; // mount loaded rows before fetching the next page
    const entry = sheetState.get(sheetKey(sheet));
    if (!entry || entry.loading || entry.nextPage >= entry.manifest.pages.length) return;
    void loadNextSheetPage(sheet);
  }, { passive: true });

  // Keep only the table scrolling: refit on viewport changes and whenever
  // the content above the table (wrapping toolbar, panels) changes height.
  window.addEventListener('resize', fitTableHeight);
  window.addEventListener('load', fitTableHeight);
  if (document.fonts && document.fonts.ready) void document.fonts.ready.then(fitTableHeight); // the first fit ran before the fonts were in
  if (typeof ResizeObserver === 'function') {
    // a block above the table that shrinks after the first fit does not change the page height (min-h-screen), only its own size tells
    const above = new ResizeObserver(() => fitTableHeight());
    document.querySelectorAll('main > *, #top-panels > *').forEach(child => { if (!child.contains(el.tableScroll)) above.observe(child, { box: 'border-box' }); });
  }
  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(() => fitTableHeight()).observe(document.body);
  }
}

function init(): void {
  restoreSelectedEtfs();
  restoreBlacklist();
  restoreColumnFilters();
  const siteState = restoreSiteState();
  if (siteState.activeTab) state.activeTab = siteState.activeTab;
  restoreSearches(siteState.sheetFilter);
  restoreTabSorts();
  setupTheme();
  bindEvents();
  syncSearchInput();
  fitTableHeight();
  renderSubtitle();
  void loadCatalog().catch(error => {
    const message = error instanceof Error ? error.message : String(error);
    el.tickerCount.textContent = 'Error';
    setStatusRow(`Unable to load api/victoryshares/index.json: ${message}. Run bun ./scripts/update-data.ts and serve the folder (for example bun run serve).`, 'error');
  });
}

// ---- header summary popover: hover, focus or click on the stock count opens it ----

(() => {
  const trigger = document.getElementById('ticker-count');
  const panel = document.getElementById('app-summary');
  if (!trigger || !panel) return;
  document.body.appendChild(panel); // top layer: the header's stacking context must not put it under later panels
  let pinned = false;
  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  const position = (): void => {
    const rect = trigger.getBoundingClientRect();
    panel.style.left = `${Math.max(16, Math.min(rect.right - panel.offsetWidth, innerWidth - panel.offsetWidth - 16))}px`;
    panel.style.top = `${Math.max(16, Math.min(rect.bottom + 8, innerHeight - panel.offsetHeight - 16))}px`;
  };
  const show = (): void => {
    clearTimeout(closeTimer);
    panel.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    position();
  };
  const hide = (): void => {
    clearTimeout(closeTimer);
    panel.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
  };
  const scheduleHide = (): void => {
    clearTimeout(closeTimer);
    closeTimer = setTimeout(() => {
      const focused = document.activeElement;
      if (!pinned && !trigger.matches(':hover') && !panel.matches(':hover') &&
          focused !== trigger && !panel.contains(focused)) hide();
    }, 150);
  };
  trigger.addEventListener('pointerenter', event => { if (event.pointerType !== 'touch') show(); });
  panel.addEventListener('pointerenter', () => clearTimeout(closeTimer));
  trigger.addEventListener('pointerleave', scheduleHide);
  panel.addEventListener('pointerleave', scheduleHide);
  trigger.addEventListener('focus', show);
  panel.addEventListener('focusin', show);
  trigger.addEventListener('blur', scheduleHide);
  panel.addEventListener('focusout', scheduleHide);
  trigger.addEventListener('click', () => { pinned = !pinned; if (pinned) show(); else hide(); });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    pinned = false;
    if (panel.contains(document.activeElement)) trigger.focus();
    hide();
  });
  document.addEventListener('pointerdown', event => {
    const target = event.target as Node;
    if (!trigger.contains(target) && !panel.contains(target)) { pinned = false; hide(); }
  });
  addEventListener('resize', () => { if (!panel.hidden) position(); });
  addEventListener('scroll', () => { if (!panel.hidden) position(); }, { passive: true });
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => { if (!panel.hidden) position(); }).observe(panel);
})();

// ---- browser test hooks: the module scope hides these from the page, the shared UI tests (ETFs/.claude/tools/ui-std) reach them through window ----

Object.assign(window, { COLUMN_TYPES_KEY, COLUMN_VISIBILITY_KEY, FUND_FILTER_COLUMNS, HIDDEN_CATEGORIES_KEY, activateFund, afterSelectionChange, categoryLabel, columnFilterState, copyText, currentExportRows, downloadText, filterExpressionFor, filterInfo, filteredCatalogFunds, fundMetaCache, getDedupedWatchlistRows, getVisibleWatchlistRows, isHoldingsLoading, menuColumns, persistColumnFilters, persistHiddenColumns, render, setCatalogColumnStyle, sheetKey, sheetState, state, uniqueCategories, visibleCatalogRows });
Object.defineProperty(window, 'hiddenCategories', { get: () => hiddenCategories, set: value => { hiddenCategories = value; } });
Object.defineProperty(window, 'hiddenColumns', { get: () => hiddenColumns, set: value => { hiddenColumns = value; } });

// ---- links to the published feed: set at run time (a relative ./api/... href in index.html is a bundler dependency)

document.querySelectorAll('a[data-feed-link]').forEach(link => {
  (link as HTMLAnchorElement).href = new URL(link.getAttribute('data-feed-link') || '', document.baseURI).href;
});

// ---- ui-std guide: start (ui-std guide-block.tsx and the app part, ported by guide.ts) ----
// =========================================================================
// ui-std guide (owner 2026-12-04: "similarly to Stocks or investments we must add a guide ... and we will be doing the same
// everywhere"; pattern in-app-guide): the 📖 Guide, "How it works" and the column reference read from the definitions the
// table is drawn from, found by one search. Shared block .claude/tools/etfs/ui-std/guide-block.tsx, ported by guide.ts; the
// app part right below it (guide-brand.tsx or guide-hub.tsx) says what this app has: guideTopics() and guideReference()
// =========================================================================

type GuideTopic = { id: string; title: string; body: string[] };
type GuideItem = { name: string; about: string; type?: ColType };
type GuideGroup = { id: string; title: string; items: GuideItem[] };

// ---- guide: pure search (ui-std/guide.test.ts cuts this part out and runs it) ----

/** The words of a query, lower case; an empty query has none and matches everything. */
function guideQueryWords(query: string): string[] {
  return String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
}

/** The texts hold every word of the query, in any order and case, inside words too. */
function guideMatches(words: string[], texts: Array<string | undefined>): boolean {
  if (!words.length) return true;
  const hay = texts.filter(Boolean).join(' ').toLowerCase();
  return words.every(word => hay.indexOf(word) >= 0);
}

/** What the Guide shows for a query: the matching topics, and the groups with their matching items (empty groups dropped). */
function filterGuide(query: string, topics: GuideTopic[], groups: GuideGroup[]): { topics: GuideTopic[]; groups: GuideGroup[] } {
  const words = guideQueryWords(query);
  return {
    topics: topics.filter(topic => guideMatches(words, [topic.title].concat(topic.body))),
    groups: groups
      .map(group => ({ id: group.id, title: group.title, items: group.items.filter(item => guideMatches(words, [group.title, item.name, item.about])) }))
      .filter(group => group.items.length > 0),
  };
}

// ---- guide: end of pure search ----

/** The header tooltip of a column (COLUMN_TOOLTIPS, case-insensitive like the header); empty when the column has none. */
function guideTip(label: string): string {
  if (COLUMN_TOOLTIPS[label]) return COLUMN_TOOLTIPS[label];
  const wanted = String(label).toLowerCase();
  const keys = Object.keys(COLUMN_TOOLTIPS);
  for (let i = 0; i < keys.length; i++) if (keys[i].toLowerCase() === wanted) return COLUMN_TOOLTIPS[keys[i]];
  return '';
}

/** The header tooltips no listed group has yet: the columns of the detail tab sheets, whose headers come with each fund's files. */
function guideOtherTips(listed: GuideGroup[], typeOf: (label: string) => ColType | undefined): GuideItem[] {
  const seen: Record<string, boolean> = {};
  listed.forEach(group => group.items.forEach(item => { seen[item.name.toLowerCase()] = true; }));
  return Object.keys(COLUMN_TOOLTIPS)
    .filter(label => !seen[label.toLowerCase()])
    .map(label => ({ name: label, about: COLUMN_TOOLTIPS[label], type: typeOf(label) }));
}

/** The filter grammar of every column type (block 3b), one item per type with its badge. */
function guideGrammarGroup(): GuideGroup {
  return {
    id: 'grammar',
    title: 'Filter grammar',
    items: ALL_COL_TYPES.map(type => ({ name: COL_TYPE_NAMES[type].charAt(0).toUpperCase() + COL_TYPE_NAMES[type].slice(1), about: COL_TYPE_HELP[type], type })),
  };
}

/** Topics that read the same in every app of the family (the app part puts them in its order). */
function guideCommonTopics(): Record<string, GuideTopic> {
  const panel: any = document.getElementById('actions-panel');
  const items: any[] = panel ? Array.from(panel.querySelectorAll('[role="menuitem"]')) : [];
  const said: Record<string, string> = {
    'copy-btn': 'copies the tickers of the rows the table shows, after the search and the filters.',
  };
  const lines = items.map(item => {
    const label = String(item.textContent || '').replace(/\s+/g, ' ').trim();
    const about = said[item.id] || String(item.getAttribute('data-about') || item.getAttribute('title') || '').trim(); // data-about: the tooltip of an item that is off right now
    return about ? `${label}: ${about}` : label;
  });
  return {
    filters: {
      id: 'filters',
      title: 'Column filters and types',
      body: [
        'The row of inputs under the headers filters each column. Filters of different columns add up (AND), the search applies on top, and Copy Tickers and the exports take the filtered rows. Filters: on or off shows or hides that row. The Clear Filters button above the table appears while something narrows it and empties these filters' + (document.getElementById('screener-panel') ? ', the search and, on All ETFs, the screener chips.' : ' and the search.'),
        'Inside one filter a space means AND (>10 <50: both hold) and a comma means OR (<10,>50: either holds), so a comma inside a filter is part of it. A leading ! means NOT, ? an empty value and !? a value that is there. Every type lists its examples one a line in the reference below and in the tooltip of its filter.',
        'The badge next to a header is the column type: ABC text, 123 number, % percentage, $ money, D date, DT date and time, T time. It is detected from the cells; a click cycles it, Shift+click goes back to the detected one. Filters and types are remembered in this browser.',
      ],
    },
    columns: {
      id: 'columns',
      title: 'Columns menu',
      body: [
        'Columns lists every column of the catalog table in table order, with a search and All, Clear, Toggle, Reset and Only. Use and Ticker are always shown.',
        'A hidden column only hides its cells: the sort, the filters, the exports and Copy Tickers still use it. The choice is remembered in this browser.',
      ],
    },
    sort: {
      id: 'sort',
      title: 'Sort and Sticky #',
      body: [
        'A click on a header sorts by that column, a second click turns the order around. The catalog starts sorted by Net Assets, largest first; a missing value is a dash, never a zero, and sorts last both ways.',
        'Sticky #: on numbers the rows by their rank in the sorted table before the column filters, so a filtered fund keeps its rank and the numbers keep gaps (1, 4, 7). Off, # counts the shown rows 1..N.',
      ],
    },
    actions: {
      id: 'actions',
      title: '☰ actions menu',
      body: [`☰ at the right end of the toolbar opens the actions: ${items.map(item => String(item.textContent || '').replace(/\s+/g, ' ').trim()).join(', ')}. Enter, Space or the down arrow opens it, the arrows move, Esc or a click outside closes it.`].concat(lines),
    },
    advice: {
      id: 'advice',
      title: 'Not investment advice',
      body: [
        'The numbers are copied or computed from public issuer pages, SEC filings and Yahoo Finance; they can be late, incomplete or wrong, and a dash means the value is not available. Nothing here says what to buy or sell: check the issuer\'s own page before you trade.',
      ],
    },
  };
}

let guideOpen = false;
let guideData: { topics: GuideTopic[]; groups: GuideGroup[] } = { topics: [], groups: [] };
let guideRootOverflow = '';

/** The column type badge as in the header (same classes), without its click. */
function guideBadgeHtml(type?: ColType): string {
  return type ? `<span class="type-badge guide-badge ${COL_TYPE_CLASSES[type]}" title="Column type: ${escapeHtml(COL_TYPE_NAMES[type])}">${COL_TYPE_LABELS[type]}</span>` : '';
}

/** The body for the search typed: the topics, then the reference groups with a count each, or "Nothing found". */
function renderGuide(): void {
  const body: any = document.getElementById('guide-body');
  const input: any = document.getElementById('guide-search');
  if (!body || !input) return;
  const shown = filterGuide(String(input.value || ''), guideData.topics, guideData.groups);
  const topicHtml = shown.topics.map(topic => `<section class="guide-topic" data-guide-topic="${escapeHtml(topic.id)}"><h3 class="guide-h3">${escapeHtml(topic.title)}</h3>${topic.body.map(line => `<p>${escapeHtml(line)}</p>`).join('')}</section>`).join('');
  const groupHtml = shown.groups.map(group => `<section class="guide-group" data-guide-group="${escapeHtml(group.id)}"><h3 class="guide-h3">${escapeHtml(group.title)}<span class="ui-badge">${group.items.length}</span></h3>${group.items.map(item => `<div class="guide-item" data-guide-metric data-guide-name="${escapeHtml(item.name)}"><div class="guide-name">${guideBadgeHtml(item.type)}<span>${escapeHtml(item.name)}</span></div>${item.about ? `<p>${escapeHtml(item.about)}</p>` : ''}</div>`).join('')}</section>`).join('');
  body.innerHTML = topicHtml || groupHtml
    ? `${topicHtml ? `<h2 class="ui-label guide-h2">How it works</h2>${topicHtml}` : ''}${groupHtml ? `<h2 class="ui-label guide-h2">Column reference</h2>${groupHtml}` : ''}`
    : '<p class="ui-hint" data-guide-empty>Nothing found</p>';
}

/** Open: the topics and the reference read now (the table may have changed), a fresh search, the focus in it; close: the focus back on 📖. */
function setGuideOpen(open: boolean): void {
  const panel: any = document.getElementById('guide-panel');
  const button: any = document.getElementById('guide-btn');
  const input: any = document.getElementById('guide-search');
  const body: any = document.getElementById('guide-body');
  if (!panel || !button || !input || !body || open === guideOpen) return;
  guideOpen = open;
  panel.hidden = !open;
  button.setAttribute('aria-expanded', String(open));
  if (open) {
    guideRootOverflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    guideData = { topics: guideTopics(), groups: guideReference() };
    input.value = '';
    renderGuide();
    body.scrollTop = 0;
    input.focus();
  } else {
    document.documentElement.style.overflow = guideRootOverflow;
    button.focus();
  }
}

function setupGuide(): void {
  const panel: any = document.getElementById('guide-panel');
  const button: any = document.getElementById('guide-btn');
  const input: any = document.getElementById('guide-search');
  const close: any = document.getElementById('guide-close');
  if (!panel || !button || !input || !close) return;
  button.addEventListener('click', () => setGuideOpen(!guideOpen));
  close.addEventListener('click', () => setGuideOpen(false));
  // a press on the dim page around the window closes it
  panel.addEventListener('click', (event: any) => { if (event.target === panel) setGuideOpen(false); });
  input.addEventListener('input', renderGuide);
  document.addEventListener('keydown', (event: any) => {
    if (!guideOpen) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setGuideOpen(false); return; }
    if (event.key !== 'Tab') return;
    // Tab stays inside the window: the search field and ✕
    const stops: any[] = Array.from(panel.querySelectorAll('input, button, a[href]'));
    const at = stops.indexOf(document.activeElement);
    const next = at < 0 ? 0 : (at + (event.shiftKey ? stops.length - 1 : 1)) % stops.length;
    event.preventDefault();
    if (stops[next]) stops[next].focus();
  }, true);
}

// ---- ui-std guide, the app part of a brand (ui-std/guide-brand.tsx): what this page has, read from its own definitions ----

const GUIDE_APP = { brand: 'VictoryShares', source: 'VCM VictoryShares catalog and product JSON + SEC EDGAR N-PORT-P holdings fallback + Yahoo Finance adjusted-market-price history', schedule: 'every workday at 8:25, 10:15, 12:28, 14:25, 16:39, 19:26 and 22:31, and on Saturday at 8:25 New York time' }; // the one line per repo: brand and sources of etf-std/registry.json, schedule from the repo's own cron lines, written by guide.ts

/** Types of the columns of a table as its header shows them (the last render of the scope), else detected from `rows` the same way; none without data. */
function guideColumnTypes(scope: string, columns: FilterColumn[], rows: any[]): Array<ColType | undefined> {
  const info = filterInfo[scope];
  if (info && info.columns === columns) return info.types.slice();
  if (!rows.length) return columns.map(() => undefined);
  return columns.map(col => {
    const texts: string[] = [];
    for (let i = 0; i < rows.length && texts.length < TYPE_SAMPLE_SIZE; i++) {
      const text = col.text(rows[i]);
      if (!isEmptyCell(text)) texts.push(text);
    }
    return typeOverrideFor(scope, col.key) || detectColType(texts);
  });
}

/** The type of a detail tab column, when a sheet with that header was shown in this visit. */
function guideSheetType(label: string): ColType | undefined {
  const scopes = ['holdings', 'history', 'distributions'];
  for (let s = 0; s < scopes.length; s++) {
    const info = filterInfo[scopes[s]];
    if (!info) continue;
    for (let i = 0; i < info.columns.length; i++) if (info.columns[i].label.toLowerCase() === label.toLowerCase()) return info.types[i];
  }
  return undefined;
}

function guideColumnItems(scope: string, columns: FilterColumn[], rows: any[]): GuideItem[] {
  const types = guideColumnTypes(scope, columns, rows);
  return columns.map((col, i) => ({ name: col.label, about: guideTip(col.label), type: types[i] }));
}

/** The reference: the catalog columns (FUND_FILTER_COLUMNS, the header, the filter row and the Columns menu read them), the Watchlist columns, the detail tab tooltips, the filter grammar. */
function guideReference(): GuideGroup[] {
  const lead: GuideItem[] = ['#', 'Use'].map(label => ({ name: label, about: guideTip(label) }));
  const groups: GuideGroup[] = [
    { id: 'catalog', title: 'ETF catalog', items: lead.concat(guideColumnItems('catalog', FUND_FILTER_COLUMNS, state.funds)) },
    { id: 'watchlist', title: 'Watchlist', items: guideColumnItems('watchlist', WATCHLIST_FILTER_COLUMNS, []) },
  ];
  const other = guideOtherTips(groups, guideSheetType);
  if (other.length) groups.push({ id: 'detail', title: `Detail tabs (${DETAIL_TABS.map(tab => tab.label).join(', ')}), when a fund's files have the column`, items: other });
  groups.push(guideGrammarGroup());
  return groups;
}

/** "How it works" in the order a newcomer meets the page; a topic or a line shows only when this app has the feature. */
function guideTopics(): GuideTopic[] {
  const common = guideCommonTopics();
  const categories = uniqueCategories().map(categoryLabel);
  const feed = String(INDEX_URL).replace(/^\.\//, '');
  const generated = state.generatedAt ? new Date(state.generatedAt).toLocaleString() : '';
  const allToggle = document.getElementById('select-all-toggle');
  const classes: GuideTopic = categories.length > 1
    ? {
      id: 'classes',
      title: 'All ETFs and Asset classes',
      body: [
        `All ETFs shows the whole catalog except the blacklist${!allToggle ? '' : allToggle.getAttribute('role') === 'switch' ? '; its switch selects or deselects every fund, with the knob in the middle while only some are selected' : '; its checkbox selects or deselects every fund'}.`,
        `Asset classes narrows the table to the ticked classes (${categories.length} here: ${categories.join(', ')}). All are ticked at first, unticking every class is All ETFs again, and the All ETFs pill is lit only while nothing narrows the table. The choice is remembered in this browser.`,
      ],
    }
    : {
      id: 'classes',
      title: 'All ETFs',
      body: [`The catalog shows every fund except the blacklist. This brand has one asset class${categories.length ? ` (${categories[0]})` : ''}, so there is no Asset classes menu.`],
    };
  return [
    {
      id: 'what',
      title: 'What this page shows',
      body: [
        `The ETFs of ${GUIDE_APP.brand} in one table: ${state.funds.length.toLocaleString('en-US')} funds, one row each, with costs, yields, returns, the 52-week range and holdings counts.`,
        'Tick funds to merge their holdings in the Watchlist or open a fund\'s own tabs. The ETFs Hub shows the funds of every brand in one table with the same columns.',
      ],
    },
    {
      id: 'search',
      title: 'Search',
      body: [
        'The search box at the left of the toolbar keeps the rows that contain what you type. On the catalog it looks in the ticker, fund name, category, exchange, expense ratio, NAV, net assets, dates, dividend frequency, CUSIP and ISIN of every fund; on the Watchlist and a fund\'s tabs it looks in the cells of that tab, so holdings, CUSIPs and SEDOLs are found there.',
        'The text is matched as one phrase, in any case: dividend equity finds the names where these two words stand next to each other in this order, while a single word, a ticker such as schd, a category or a CUSIP narrows the catalog at once. Start with one short word and add more only when too many rows are left.',
      ].concat(document.getElementById('search-hint') ? [
        'Click the empty search box, or press / anywhere on the page outside a field, and a hint opens under it: what the search looks in and examples taken from this brand\'s own funds. A click on an example, or the down arrow and Enter, puts it into the box and runs it; Esc, Tab, a click elsewhere or the first typed letter closes the hint.',
      ] : []).concat([
        '✕ clears the search and keeps the cursor in the box. Every tab keeps its own search, so the catalog query stays while you look at a fund\'s holdings. Numbers and ranges, such as a yield over 3% or net assets over 1B, go into the filter row under the headers: see Column filters and types.',
      ]),
    },
    classes,
    common.filters,
    common.columns,
    common.sort,
    common.actions,
    {
      id: 'selected',
      title: 'Selected funds and their tabs',
      body: [
        `Tick Use on a row to select a fund; the selection is remembered. The first panel then shows Watchlist and the tabs of the active fund: ${DETAIL_TABS.map(tab => tab.label).join(', ')}, each with its row count.`,
        'Watchlist merges the holdings of every selected fund into one row per security: # ETFs counts the funds that hold it, Weight Sum adds their weights, Max Weight is the largest one. Copy Tickers there copies the tickers of those rows.',
        'The count chip on the right says how many funds the table shows; hover or click it for where the data comes from. On wide screens the line next to the title names the selected funds.',
      ],
    },
    {
      id: 'data',
      title: 'Where the data comes from and how fresh it is',
      body: [
        `The table reads ${feed} and the per-fund files of the same static feed, which the updater of this repository builds from: ${GUIDE_APP.source}.`,
        `${generated ? `This copy of the feed was generated ${generated} (your time). ` : ''}The data workflow refreshes it ${GUIDE_APP.schedule}.`,
        'As Of is the date of a fund\'s NAV and net assets, Return As Of the date its returns are calculated as of; issuers publish at different times, so the dates can differ between funds.',
      ],
    },
    {
      id: 'theme',
      title: 'Theme and what this browser keeps',
      body: [
        'The theme button is the last one of the top panel. It has three modes and a click moves to the next: Light, then Dark, then Auto, then Light again.',
        'Light and Dark stay as you chose them. Auto follows the system setting of your device or browser and changes live, without a reload, when the system switches (for example at sunset); an A on the icon means Auto.',
        'The icon shows the theme in use now, ☀️ on a light page and 🌙 on a dark one; hover it to read the mode in words. The choice is kept per app in this browser: each app remembers its own, and before the first click the page starts in Auto.',
        `The theme, the selection, the searches, the sort, the filters, the columns, the asset classes and the blacklist are kept in this browser (localStorage keys starting with ${FILTER_STORAGE_PREFIX}-); the funds' data is not stored. ☰ Clear resets them, the theme is kept.`,
      ],
    },
    common.advice,
  ];
}

setupGuide();
// ---- ui-std guide: end ----

// ---- ui-std search hint: start (ui-std search-hint-block.tsx and the app part, ported by search-hint.ts) ----
// =========================================================================
// ui-std search hint (owner 2026-12-05: "do that in the way, that all our repos will be doing stuff similarly which are using the same
// solution template"; design .claude/reports/2026-12-05-search-hint-design.md): the empty search says only `Search <things>...`, and the
// manual is a hint panel under it that opens when the empty field gets the focus on a catalog tab (click, Tab or the `/` key): what the
// search looks in, examples that run when chosen, the field names (hub, Stocks) and a row that opens the 📖 Guide. Shared block
// .claude/tools/etfs/ui-std/search-hint-block.tsx, ported by search-hint.ts; the app part right below it (search-hint-brand.tsx,
// search-hint-hub.tsx or search-hint-stocks.tsx) says what this app searches: SEARCH_THINGS, searchHintContent(), openSearchGuide()
// =========================================================================

type SearchExample = { q: string; note: string };
type SearchHintContent = { sentence: string; examples: SearchExample[]; fields: string[]; more: string };

// ---- search hint: pure (ui-std/search-hint.test.ts cuts this part out and runs it) ----

/** The placeholder: `Search <things>...` on a catalog tab (tab ''), else `Search <tab label>...`. */
function searchPlaceholder(things: string, tab: string): string {
  return tab ? `Search ${tab}...` : `Search ${things}...`;
}

/** The accessible name of the field: the placeholder without its trailing dots. */
function searchLabel(placeholder: string): string {
  return String(placeholder || '').replace(/(\.\.\.|…)\s*$/, '').trim();
}

/** The placeholder text is whole inside the field: text <= field - left padding - right padding - 2 px of borders. */
function placeholderFits(textPx: number, fieldPx: number, padLeftPx: number, padRightPx: number): boolean {
  return textPx <= fieldPx - padLeftPx - padRightPx - 2;
}

/** Width of the hint and suggestion panels: never narrower than the field, else the room to the toolbar's right edge, at most maxPx. */
function searchPanelWidth(fieldPx: number, barInnerPx: number, maxPx: number): number {
  return Math.max(fieldPx, Math.min(barInnerPx, maxPx));
}

/** The hint panel shows while the field is empty, focused and on a catalog tab. */
function hintShown(value: string, catalogTab: boolean, focused: boolean): boolean {
  return value === '' && catalogTab && focused;
}

/** The next active option for a key (ArrowDown and ArrowUp wrap, Home, End); -1 means none. */
function hintMove(active: number, count: number, key: string): number {
  if (count <= 0) return -1;
  if (key === 'ArrowDown') return active < 0 || active >= count - 1 ? 0 : active + 1;
  if (key === 'ArrowUp') return active <= 0 ? count - 1 : active - 1;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return active;
}

// ---- search hint: end of pure ----

// an app with translations replaces these (Stocks: text => L(text)); the English text is the key
let searchHintWords: (text: string) => string = text => text;
let searchHintPlaceholder: (things: string, tab: string) => string = searchPlaceholder;
const searchHintState = { open: false, active: -1, catalog: true, timer: 0 };
const SEARCH_HINT_GUIDE = '📖 Guide: search, column filters and types';
const SEARCH_HINT_FOOT = '↑ ↓ choose, Enter fills the search, Esc closes, / jumps to the search';

function searchHintInput(): any {
  return document.getElementById('search-input');
}

/** The screen reader description of the field (#search-help): the sentence of the panel, the fields, the arrow key. */
function searchHelpText(): string {
  if (!searchHintState.catalog) return searchHintWords('Keeps the rows of this tab that contain the typed text');
  const content = searchHintContent();
  const fields = content.fields.length ? ` ${searchHintWords('Fields')}: ${content.fields.join(' ')}.` : '';
  return `${content.sentence}.${fields} ${searchHintWords('Press the down arrow for examples')}`;
}

/** Placeholder and accessible name for the active tab (tab '' = a catalog tab); off the catalog the hint closes. */
function syncSearchPlaceholder(tab: string): void {
  const input = searchHintInput();
  if (!input) return;
  const text = searchHintPlaceholder(SEARCH_THINGS, tab);
  input.placeholder = text;
  input.setAttribute('aria-label', searchLabel(text));
  searchHintState.catalog = !tab;
  const help = document.getElementById('search-help');
  if (help) help.textContent = searchHelpText();
  if (searchHintState.open && !searchHintState.catalog) setSearchHintOpen(false);
  else if (searchHintState.open) renderSearchHint();
}

/** Sets panel.style.width by searchPanelWidth: the field, the room from the field's left edge to the toolbar's inner right edge, 26rem. */
function sizeSearchPanel(panel: any): void {
  const input = searchHintInput();
  if (!input || !panel) return;
  const field = input.getBoundingClientRect();
  let room = field.width;
  const bar: any = input.closest ? input.closest('.am-bar') : null;
  if (bar) {
    const box = bar.getBoundingClientRect();
    const style = getComputedStyle(bar);
    room = box.right - (parseFloat(style.borderRightWidth) || 0) - (parseFloat(style.paddingRight) || 0) - field.left;
  }
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  panel.style.width = `${Math.round(searchPanelWidth(field.width, room, 26 * rem) * 100) / 100}px`;
}

function searchHintCount(): number {
  return searchHintContent().examples.length + 1;
}

/** The active option: class, aria-selected and aria-activedescendant. */
function paintSearchHintActive(): void {
  const input = searchHintInput();
  const panel: any = document.getElementById('search-hint');
  if (!input || !panel) return;
  const rows: any[] = Array.prototype.slice.call(panel.querySelectorAll('[role="option"]'));
  rows.forEach((row, i) => {
    const on = i === searchHintState.active;
    row.classList.toggle('is-active', on);
    row.setAttribute('aria-selected', String(on));
  });
  const active = rows[searchHintState.active];
  if (active) {
    input.setAttribute('aria-activedescendant', active.id);
    if (active.scrollIntoView) active.scrollIntoView({ block: 'nearest' });
  } else input.removeAttribute('aria-activedescendant');
}

/** The panel: the sentence, the fields line, the listbox (the examples and the Guide row), the more line, the keyboard footer. */
function renderSearchHint(): void {
  const panel: any = document.getElementById('search-hint');
  if (!panel) return;
  const content = searchHintContent();
  const options = content.examples.map((example, i) => `<div class="dd-opt sh-opt" role="option" id="sh-o${i}" data-sh="${i}" aria-selected="false"><span class="sh-q">${escapeHtml(example.q)}</span><span class="sh-note">${escapeHtml(example.note)}</span></div>`).join('')
    + `<div class="dd-opt sh-opt sh-guide" role="option" id="sh-o${content.examples.length}" data-sh="${content.examples.length}" aria-selected="false"><span class="sh-note sh-left">${escapeHtml(searchHintWords(SEARCH_HINT_GUIDE))}</span></div>`;
  const fields = content.fields.length
    ? `<p class="sh-text">${escapeHtml(searchHintWords('Fields'))}: ${content.fields.map(field => `<span class="sh-field">${escapeHtml(field)}</span>`).join(' ')}</p>`
    : '';
  panel.innerHTML = `<p class="sh-text">${escapeHtml(content.sentence)}</p>${fields}`
    + `<div id="search-hint-list" role="listbox" aria-label="${escapeHtml(searchHintWords('Search examples'))}">${options}</div>`
    + `${content.more ? `<p class="sh-text">${escapeHtml(content.more)}</p>` : ''}<p class="sh-foot">${escapeHtml(searchHintWords(SEARCH_HINT_FOOT))}</p>`;
  paintSearchHintActive();
}

function setSearchHintOpen(open: boolean): void {
  const input = searchHintInput();
  const panel: any = document.getElementById('search-hint');
  if (!input || !panel) return;
  if (open) {
    if (searchHintState.open) { sizeSearchPanel(panel); return; }
    searchHintState.open = true;
    searchHintState.active = -1;
    renderSearchHint();
    panel.hidden = false;
    panel.classList.add('is-open');
    sizeSearchPanel(panel);
    input.setAttribute('aria-controls', 'search-hint-list');
    input.setAttribute('aria-expanded', 'true');
    input.removeAttribute('aria-activedescendant');
    return;
  }
  if (!searchHintState.open) return;
  searchHintState.open = false;
  searchHintState.active = -1;
  panel.hidden = true;
  panel.classList.remove('is-open');
  input.setAttribute('aria-expanded', 'false');
  input.setAttribute('aria-controls', document.getElementById('search-suggest') ? 'search-suggest' : 'search-hint-list');
  input.removeAttribute('aria-activedescendant');
}

/** Opens or closes the panel for the state of the field now. */
function syncSearchHint(): void {
  const input = searchHintInput();
  if (!input) return;
  setSearchHintOpen(hintShown(String(input.value), searchHintState.catalog, document.activeElement === input && !input.disabled));
}

// after the other listeners of the same event: the hub's and Stocks' suggestions close themselves (aria-expanded false) on focus and input
function scheduleSearchHint(): void {
  window.clearTimeout(searchHintState.timer);
  searchHintState.timer = window.setTimeout(syncSearchHint, 0);
}

/** An example goes into the field and runs like typed text; the last row opens the Guide. */
function chooseSearchHint(index: number): void {
  const input = searchHintInput();
  const content = searchHintContent();
  if (!input || index < 0 || index > content.examples.length) return;
  setSearchHintOpen(false);
  if (index === content.examples.length) { openSearchGuide(); return; }
  input.value = content.examples[index].q;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.focus();
}

/** A dialog or modal is open: `/` then stays with it. */
function searchHintDialogOpen(): boolean {
  const dialogs: any[] = Array.prototype.slice.call(document.querySelectorAll('[role="dialog"], [aria-modal="true"], dialog[open]'));
  return dialogs.some(dialog => !dialog.hidden && !dialog.closest('[hidden]') && dialog.getClientRects().length > 0);
}

function setupSearchHint(): void {
  const input = searchHintInput();
  const panel: any = document.getElementById('search-hint');
  if (!input || !panel) return;
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-expanded', 'false');
  input.setAttribute('aria-controls', document.getElementById('search-suggest') ? 'search-suggest' : 'search-hint-list');
  input.removeAttribute('title');
  const help = document.getElementById('search-help');
  if (help) help.textContent = searchHelpText();
  input.addEventListener('focus', scheduleSearchHint);
  input.addEventListener('click', scheduleSearchHint);
  input.addEventListener('input', scheduleSearchHint);
  input.addEventListener('blur', () => setSearchHintOpen(false));
  input.addEventListener('keydown', (event: any) => {
    if (!searchHintState.open) {
      // the description promises it: the down arrow on the empty field opens the examples with the first one active
      if (event.key === 'ArrowDown' && hintShown(String(input.value), searchHintState.catalog, true) && !input.disabled) {
        event.preventDefault();
        setSearchHintOpen(true);
        searchHintState.active = 0;
        paintSearchHintActive();
      }
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      searchHintState.active = hintMove(searchHintState.active, searchHintCount(), event.key);
      paintSearchHintActive();
    } else if (event.key === 'Enter' && searchHintState.active >= 0) {
      event.preventDefault();
      chooseSearchHint(searchHintState.active);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setSearchHintOpen(false);
    } else if (event.key === 'Tab') setSearchHintOpen(false);
  });
  panel.addEventListener('mousedown', (event: any) => event.preventDefault()); // the focus stays in the field
  panel.addEventListener('pointermove', (event: any) => {
    const row = event.target && event.target.closest ? event.target.closest('[data-sh]') : null;
    if (row && Number(row.getAttribute('data-sh')) !== searchHintState.active) { searchHintState.active = Number(row.getAttribute('data-sh')); paintSearchHintActive(); }
  });
  panel.addEventListener('click', (event: any) => {
    const row = event.target && event.target.closest ? event.target.closest('[data-sh]') : null;
    if (row) chooseSearchHint(Number(row.getAttribute('data-sh')));
  });
  window.addEventListener('resize', () => { if (searchHintState.open) sizeSearchPanel(panel); });
  // `/` anywhere outside a field or an open dialog jumps to the search (inside a column filter it stays a character: /regex/)
  document.addEventListener('keydown', (event: any) => {
    if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return;
    const target: any = event.target;
    const tag = target && target.tagName ? String(target.tagName).toLowerCase() : '';
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || (target && target.isContentEditable)) return;
    if (input.disabled || searchHintDialogOpen()) return;
    event.preventDefault();
    input.focus();
    scheduleSearchHint();
  });
}

// ---- ui-std search hint, the app part of a brand (ui-std/search-hint-brand.tsx): what this page searches, examples from its own funds ----

const SEARCH_THINGS = 'ETFs';

// ---- search hint brand: pure (ui-std/search-hint.test.ts cuts this part out and runs it) ----

/**
 * Examples that find something in this brand, from its first fund: the ticker, the longest word of the name, the category, the CUSIP
 * (else the ISIN, else no row). Lower case like the search index; a value missing from the fund's searchIndex is dropped, and with more
 * than one fund so is a value every fund has (it would find all rows)
 */
function brandSearchExamples(funds: any[]): SearchExample[] {
  const list: any[] = (funds || []).filter(fund => fund && String(fund.ticker || '').trim());
  if (!list.length) return [];
  const fund = list[0];
  const low = (value: any) => String(value == null ? '' : value).trim().toLowerCase();
  const inIndex = (row: any, q: string) => row.searchIndex == null || String(row.searchIndex).toLowerCase().indexOf(q) >= 0;
  const everywhere = (q: string, own: (row: any) => string) => list.length > 1 && list.every(row => (row.searchIndex == null ? own(row) : String(row.searchIndex).toLowerCase()).indexOf(q) >= 0);
  const out: SearchExample[] = [];
  const add = (q: string, note: string, own: (row: any) => string) => {
    if (q && inIndex(fund, q) && !everywhere(q, own)) out.push({ q, note });
  };
  add(low(fund.ticker), 'a ticker', row => low(row.ticker));
  const words = low(fund.name).split(/[^a-z0-9]+/).filter(word => word.length >= 3 && !/^\d+$/.test(word));
  const unique = words.filter(word => !everywhere(word, row => low(row.name)));
  let longest = '';
  unique.forEach(word => { if (word.length > longest.length) longest = word; });
  add(longest, 'part of a fund name', row => low(row.name));
  add(low(fund.category), 'a category', row => low(row.category));
  if (low(fund.cusip)) add(low(fund.cusip), 'a CUSIP', row => low(row.cusip));
  else if (low(fund.isin)) add(low(fund.isin), 'an ISIN', row => low(row.isin));
  return out;
}

// ---- search hint brand: end of pure ----

function searchHintContent(): SearchHintContent {
  return {
    sentence: 'Looks in the ticker, fund name, category, exchange, CUSIP and ISIN of a fund. The text is matched as one phrase',
    examples: brandSearchExamples(state.funds),
    fields: [],
    more: 'On the Watchlist and a fund\'s tabs the search looks in the rows of that tab: holdings, CUSIPs, SEDOLs. Numbers and ranges: the filter row under the headers',
  };
}

/** The Guide row of the hint: the 📖 Guide with `search` in its search box. */
function openSearchGuide(): void {
  setGuideOpen(true);
  const input: any = document.getElementById('guide-search');
  if (input) { input.value = 'search'; renderGuide(); }
}

setupSearchHint();
// ---- ui-std search hint: end ----

// ---- ui-std scroll-fade: start (ui-std scroll-fade-block.tsx, ported by scroll-fade.ts) ----
// Content fades out where it scrolls under a still edge: the table under its head and above the bottom, the lists of the dropdowns, the bodies of the windows
// (pattern scroll-edge-fade, owner 2026-12-25). CSS: scroll-fade.css. Never edit it in one repo

const SCROLL_FADE_BOXES = '#table-scroll, .ui-modal-body, .guide-body, .scr-table-wrap, .dd-list';

/** Which edges of a box hide something: a scroll lands on whole pixels, so a rest of a pixel is the end. */
function scrollFadeEdges(top: number, view: number, full: number): { under: boolean; more: boolean } {
  return { under: top > 1, more: full - view - top > 1 };
}

function setupScrollFade(): void {
  const mark = (box: any): void => {
    const { under, more } = scrollFadeEdges(box.scrollTop, box.clientHeight, box.scrollHeight);
    box.toggleAttribute('data-under', under);
    box.toggleAttribute('data-more', more);
  };
  // the head stuck in the box and its own scrollbars stay sharp
  const measure = (box: any): void => {
    const head: any = box.querySelector(':scope > table > thead');
    const style = getComputedStyle(box);
    const px = (value: string): number => parseFloat(value) || 0;
    box.style.setProperty('--stuck-head', `${head && getComputedStyle(head).position === 'sticky' ? head.offsetHeight : 0}px`);
    box.style.setProperty('--stuck-foot', `${Math.max(0, box.offsetHeight - box.clientHeight - px(style.borderTopWidth) - px(style.borderBottomWidth))}px`);
    box.style.setProperty('--bar-w', `${Math.max(0, box.offsetWidth - box.clientWidth - px(style.borderLeftWidth) - px(style.borderRightWidth))}px`);
    mark(box);
  };
  const sizes = new ResizeObserver(() => schedule());
  let waiting = false;
  const scan = (): void => {
    waiting = false;
    document.querySelectorAll(SCROLL_FADE_BOXES).forEach((box: any) => {
      if (!box.hasAttribute('data-scroll-fade')) {
        box.setAttribute('data-scroll-fade', '');
        sizes.observe(box);
        const table = box.querySelector(':scope > table');
        if (table) sizes.observe(table);
      }
      measure(box);
    });
  };
  const schedule = (): void => {
    if (waiting) return;
    waiting = true;
    requestAnimationFrame(scan);
  };
  // one listener for every box: a scroll does not bubble, but it is captured
  document.addEventListener('scroll', (event: any) => {
    if (event.target instanceof Element && event.target.hasAttribute('data-scroll-fade')) mark(event.target);
  }, { capture: true, passive: true });
  document.addEventListener('toggle', schedule, true); // a folded part of a window opens
  // rows that slide in make the box longer for a moment, and no size changes when they land
  document.addEventListener('animationend', schedule, true);
  document.addEventListener('transitionend', schedule, true);
  new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true });
  schedule();
}

setupScrollFade();
// ---- ui-std scroll-fade: end ----

// keep init() the last statement: it reads top-level let/const bindings from all over this file, and started in the middle a reload
// with a saved selection threw "Cannot access ... before initialization" (the catalog never loaded)
init();
