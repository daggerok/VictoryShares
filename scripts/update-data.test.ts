/// <reference types="bun" />
/// <reference lib="esnext" />
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CLOSED_FUNDS, CONTROL_NAMES, HOLDINGS_GUARD_RELAX, RETURNS_BASIS, buildPages, cachedFundFromIndex, closedFund, configureLanes, formatFrequencyPlaceholder, fundAgeAtLeast, fundPasses,
  getText, historyRows, holdingsGuard, holdingsWeightCount, httpSettings, indexRow, inferFrequency, installSystemCa, isCertError, isSectionMissing, main,
  nportHoldingsSheet, nportIsFresh, nportTickers, pageBasenames, paceRequest, parseAumRange, parseCatalog, parseDistributionPayload,
  holdingTicker, parseHistoryRange, parseHoldings, parseIssuerClientConfig, parseNportFiling, parsePremiumDiscount, parseRange, parseSecCompanyNames, parseSecFundTickers,
  parseYahooChart, performanceDateIso, readConfig, resolveControls, returnsFromCatalog, rotateSelection, runUpdate, runtimeControls,
  priceRangeStart, candlePeriodStart, candlePeriodShift, useApiRoot, yahooChartUrl, yieldBasisOf,
  cliFlags, CLI_FLAGS_HELP,
} from './update-data';

// ---------------------------------------------------------------------------
// Shared setup: clean environment, pinned TZ, restored fetch / exit code / console / clock
// ---------------------------------------------------------------------------
const read = (path: string) => readFileSync(new URL(`../${path}`, pathToFileURL(__filename).href), 'utf8');
const configFile = (): Record<string, string> => JSON.parse(read('scripts/update-data.config.json'));
const realFetch = globalThis.fetch;
const realExitCode = process.exitCode;
const realConsole = { log: console.log, warn: console.warn, error: console.error };
const realSetTimeout = globalThis.setTimeout;
const realNow = Date.now;
const savedHttp = { ...httpSettings };
const savedEnv = { ...process.env };
const tempDirs: string[] = [];
const isControlVar = (key: string): boolean =>
  (CONTROL_NAMES as readonly string[]).includes(key) || ['NODE_USE_SYSTEM_CA', 'ETF_UPDATER_SYSTEM_CA', 'GITHUB_STEP_SUMMARY'].includes(key);

beforeEach(() => {
  for (const key of Object.keys(process.env)) if (isControlVar(key)) delete process.env[key];
  process.env.TZ = 'UTC';
});
afterEach(() => {
  globalThis.fetch = realFetch;
  globalThis.setTimeout = realSetTimeout;
  Date.now = realNow;
  process.exitCode = realExitCode ?? 0;
  Object.assign(console, realConsole);
  Object.assign(httpSettings, savedHttp);
  configureLanes(1, 1);
  for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key];
  Object.assign(process.env, savedEnv);
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A fake clock: Date.now and setTimeout advance together, so paced waits are exact and instant. */
function fakeClock(): { waits: number[] } {
  let clock = 1_800_000_000_000;
  const waits: number[] = [];
  Date.now = () => clock;
  globalThis.setTimeout = ((callback: () => void, ms = 0) => { waits.push(ms); clock += ms; return realSetTimeout(callback, 0); }) as unknown as typeof setTimeout;
  return { waits };
}

const catalogFixture = [{
  ticker: 'VFLO', entity_long_name: 'VictoryShares Free Cash Flow ETF', asset_class: 'US Equity',
  latest_nav: '51.59', market_close: '51.60', net_assets: '10993961469', gross_exp_ratio: '0.44', net_expense_ratio: '0.39',
  inception_date: '06/21/2023', nav_as_of: '09/25/2026', monthly_performance_as_of_date: '08/31/2026', premium_discount_percentage: '-0.0043',
  performance: { monthly: { as_of: '08/31/2026', ytd_nav: '41.85', oneyear_nav: '51.00', threeyear_nav: '29.99', fiveyear_nav: null, tenyear_nav: null, since_inception_nav: '30.11' }, quarterly: {} },
}];
const [vflo] = parseCatalog(catalogFixture);

// ===========================================================================
describe('controls', () => {
  test('precedence: file < advanced < nonblank input < env, explicit empty env clears, protected SEC_UA wins', () => {
    const c = resolveControls({ CONCURRENCY: 2, TICKERS: 'VFLO' }, { CONCURRENCY: 3, TICKERS: 'USTB' }, { CONCURRENCY: '4', TICKERS: '' }, { CONCURRENCY: '6' });
    expect([c.CONCURRENCY, c.TICKERS]).toEqual(['6', 'USTB']);
    expect(resolveControls({ CONCURRENCY: 2 }, { CONCURRENCY: 3 }, { CONCURRENCY: '4' }).CONCURRENCY).toBe('4');
    expect(resolveControls({ TICKERS: 'VFLO' }, { TICKERS: '' }, { TICKERS: '' }).TICKERS).toBe('');
    expect(resolveControls({ CONCURRENCY: 2 }, {}, { CONCURRENCY: '' }).CONCURRENCY).toBe('2');
    expect(resolveControls({ TICKERS: 'VFLO' }, {}, {}, { TICKERS: '' }).TICKERS).toBe('');
    expect(resolveControls({ SKIP_YAHOO: true }, {}, {}, { SKIP_YAHOO: 'false' }).SKIP_YAHOO).toBe('false');
    expect(resolveControls(configFile(), { SEC_UA: 'adv' }, { SEC_UA: 'in' }, { SEC_UA: 'protected' }).SEC_UA).toBe('protected');
    expect(resolveControls(configFile(), { SEC_UA: 'adv' }, { SEC_UA: 'in' }, {}).SEC_UA).toBe('in');
  });

  test('brand env aliases: VICTORYSHARES_<NAME> for every control and HISTORICAL_PAGE_SIZE, plain name wins, same validation', () => {
    const file = configFile();
    const sample: Record<string, string> = { CONCURRENCY: '7', TICKERS: 'AAA', MAX_RETRIES: '4', HISTORY_RANGE: '5y', SKIP_YAHOO: 'true', TER: '0:1', SEC_UA: 'me test@invalid.test' };
    for (const key of CONTROL_NAMES) {
      const value = sample[key] ?? file[key];
      expect([key, resolveControls(file, {}, {}, { [`VICTORYSHARES_${key}`]: value })[key]]).toEqual([key, value]);
    }
    expect(resolveControls(file, {}, {}, { HISTORICAL_PAGE_SIZE: '123' }).HISTORY_PAGE_SIZE).toBe('123');
    expect(resolveControls(file, {}, { CONCURRENCY: '4' }, { VICTORYSHARES_CONCURRENCY: '7' }).CONCURRENCY).toBe('7');
    expect(resolveControls(file, {}, {}, { VICTORYSHARES_CONCURRENCY: '7', CONCURRENCY: '5' }).CONCURRENCY).toBe('5');
    expect(resolveControls(file, {}, {}, { VICTORYSHARES_TICKERS: '' }).TICKERS).toBe('');
    expect(resolveControls(file, {}, {}, { VICTORYSHARES_TICKERS: 'A', TICKERS: '' }).TICKERS).toBe('');
    expect(resolveControls(file, {}, {}, { VICTORYSHARES_HISTORY_PAGE_SIZE: '9', HISTORICAL_PAGE_SIZE: '8' }).HISTORY_PAGE_SIZE).toBe('9');
    for (const env of [{ VICTORYSHARES_MAX_RETRIES: '0' }, { VICTORYSHARES_CONCURRENCY: 'x' }, { HISTORICAL_PAGE_SIZE: '0' }, { VICTORYSHARES_HISTORY_RANGE: 'forever' }, { VICTORYSHARES_SEC_UA: 'a\nb' }, { VICTORYSHARES_TICKERS: 'a\0b' }, { VICTORYSHARES_VERBOSE: 'maybe' }]) {
      expect(() => resolveControls(file, {}, {}, env)).toThrow();
    }
    expect(readConfig(resolveControls(file, {}, {}, { VICTORYSHARES_CONCURRENCY: '7', HISTORICAL_PAGE_SIZE: '123' })).concurrency).toBe(7);
  });

  test('strict validation: bad ranges, HISTORY_RANGE, MAX_RETRIES < 1, unknown keys, non-scalars, CR/LF/NUL', () => {
    for (const value of [
      { UNKNOWN: 1 }, { SEC_UA: 'x\nEVIL=yes' }, { SEC_UA: 'x\rfoo' }, { SEC_UA: 'x\0bad' }, { CONCURRENCY: 0 }, { MAX_RETRIES: 0 }, { MAX_RETRIES: -1 },
      { MAX_FETCHES: 1.5 }, { HOLDINGS_PAGE_SIZE: 0 }, { HISTORY_PAGE_SIZE: 0 }, { REQUEST_SLEEP: '-1' }, { VERBOSE: 'maybe' }, { USE_SYSTEM_CA: 'maybe' },
      { EDGAR_FALLBACK: 'x' }, { SKIP_YAHOO: 'x' }, { HISTORY_RANGE: '7d' }, { HISTORY_RANGE: '6mo' }, { HISTORY_RANGE: '0y' }, { HISTORY_RANGE: '100y' },
      { HISTORY_RANGE: '5' }, { AUM: '1:2:3' }, { TER: '5' }, { TER: '5:1' }, { TICKERS: ['VFLO'] }, { TICKERS: { a: 1 } }, null, [],
    ]) {
      expect(() => resolveControls(value)).toThrow();
      if (value && !Array.isArray(value)) expect(() => resolveControls({}, value)).toThrow();
    }
    expect(() => resolveControls({}, {}, {}, { MAX_RETRIES: '0' })).toThrow();
    expect(() => resolveControls({}, 'x')).toThrow();
    expect([parseHistoryRange(undefined), parseHistoryRange('MAX'), parseHistoryRange('10y')]).toEqual(['max', 'max', '10y']);
    for (const bad of ['6mo', '3mo', '0y', '100y', '5', 'y', '1.5y', 'ytd']) expect(() => parseHistoryRange(bad)).toThrow('HISTORY_RANGE');
  });
});

describe('controls 3', () => {
  test('config file: keys equal CONTROL_NAMES and --help, values are strings, the scheduled path equals the defaults', async () => {
    const file = configFile();
    expect(Object.keys(file).sort()).toEqual([...CONTROL_NAMES].sort());
    for (const value of Object.values(file)) expect(typeof value).toBe('string');
    expect(resolveControls(file, {}, {}, {})).toEqual(file);
    expect(await runtimeControls({})).toEqual(file);
    expect((await runtimeControls({ CONCURRENCY: '3' })).CONCURRENCY).toBe('3');
    const lines: string[] = [];
    console.log = (...values: unknown[]) => { lines.push(values.join(' ')); };
    await main({}, ['bun', 'update-data.ts', '--help']);
    const help = lines.join('\n');
    expect(help).toContain('VICTORYSHARES_<NAME>');
    expect(help).toContain('HISTORICAL_PAGE_SIZE');
    for (const name of CONTROL_NAMES) expect(help).toContain(/^(PERFORMANCE|TOTAL_RETURN)_/.test(name) ? name.replace(/_(YTD|1Y|3Y|5Y|10Y)$/, '') + '_{YTD,1Y,3Y,5Y,10Y}' : name);
    const config = readConfig(resolveControls(file));
    expect(config.tickers.size).toBe(0);
    expect(config).toMatchObject({ maxFetches: 0, requestSleep: 1, concurrency: 2, maxRetries: 2, holdingsPageSize: 250, historyPageSize: 1000, historyRange: 'max', edgarFallback: true, skipYahoo: false });
    expect(config.aum.source).toBe(':');
  });

  test('SEC_UA defaults to the daggerok contact, a blank value falls back to it', () => {
    expect(configFile().SEC_UA).toBe('');
    expect([readConfig(resolveControls(configFile())).secUa, readConfig({ SEC_UA: '' }).secUa, readConfig({ SEC_UA: '   ' }).secUa]).toEqual(Array(3).fill(''));
    expect(readConfig({ SEC_UA: 'me me@x.test' }).secUa).toBe('me me@x.test');
  });
  test('cli flags set their env vars', () => { expect(cliFlags(['-l', '3', '-p', '2']).env).toEqual({ MAX_FETCHES: '3', CONCURRENCY: '2' }); expect(CLI_FLAGS_HELP).toContain('--limit'); expect(CLI_FLAGS_HELP).toContain('for tests'); });
});

describe('controls 2', () => {
  test('inclusive ranges, K/M/B/T AUM bounds and presets', () => {
    expect(parseRange('0.2:2').min).toBe(0.2);
    expect(parseAumRange('10M:2B')).toMatchObject({ min: 10000000, max: 2000000000 });
    expect(parseAumRange('small')).toMatchObject({ min: 300000000, max: 2000000000 });
    expect(() => parseRange('1')).toThrow('colon required');
    expect(() => parseRange('5:1')).toThrow('exceeds');
  });

  test('return and TER filters exclude funds whose bounded value is null, unbounded filters keep them', () => {
    const fresh = { ...vflo, performance: undefined, monthly_performance_as_of_date: undefined } as never;
    const bounded = (key: string, value: string) => readConfig(resolveControls({}, {}, {}, { [key]: value }));
    expect([fundPasses(fresh, bounded('PERFORMANCE_1Y', '0:')), fundPasses(fresh, bounded('TOTAL_RETURN_YTD', ':50')), fundPasses(fresh, readConfig({}))]).toEqual([false, false, true]);
    expect([['PERFORMANCE_3Y', '20:'], ['PERFORMANCE_3Y', '40:'], ['TER', '0.4:0.5'], ['TER', '0.3:0.4']].map(([key, value]) => fundPasses(vflo, bounded(key, value)))).toEqual([true, false, false, true]);
  });

  test('MAX_FETCHES window counts only eligible funds, resumes after the cursor and wraps around', () => {
    const funds = ['A', 'B', 'C', 'D', 'E'].map((ticker) => ({ ticker }));
    const pick = (cursor: string, n = 2) => rotateSelection(funds, n, cursor).map((fund) => fund.ticker);
    expect([pick(''), pick('B'), pick('D'), pick('E'), pick('ZZ')]).toEqual([['A', 'B'], ['C', 'D'], ['E', 'A'], ['A', 'B'], ['A', 'B']]);
    expect([rotateSelection(funds, 0, 'B'), rotateSelection(funds, 9, 'B')]).toEqual([funds, funds]);
    expect(rotateSelection(funds.filter((fund) => fund.ticker !== 'C'), 2, 'B').map((fund) => fund.ticker)).toEqual(['D', 'E']);
  });

  test('USE_SYSTEM_CA: auto by default, case-insensitive, restart only on certificate errors', async () => {
    expect(resolveControls(configFile()).USE_SYSTEM_CA).toBe('auto');
    for (const value of ['auto', 'true', 'false', 'AUTO', 'True', 'FALSE']) expect(resolveControls({}, {}, {}, { USE_SYSTEM_CA: value }).USE_SYSTEM_CA).toBe(value);
    expect(isCertError({ code: 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY' })).toBe(true);
    expect(isCertError(new Error('fetch failed', { cause: new Error('unable to get local issuer certificate') }))).toBe(true);
    expect([isCertError({ code: 'ECONNRESET' }), isCertError(new Error('HTTP 403 Forbidden')), isCertError(null)]).toEqual([false, false, false]);
    console.error = () => {};
    const calls: number[] = [];
    const reexec = (() => { calls.push(1); throw new Error('reexec'); }) as () => never;
    installSystemCa('false', reexec, false);
    installSystemCa('auto', reexec, true);
    expect(globalThis.fetch).toBe(realFetch);
    expect(() => installSystemCa('true', reexec, false)).toThrow('reexec');
    globalThis.fetch = (async () => { throw new Error('ECONNRESET'); }) as unknown as typeof fetch;
    installSystemCa('auto', reexec, false);
    await expect(fetch('https://example.test')).rejects.toThrow('ECONNRESET');
    expect(calls).toHaveLength(1);
    globalThis.fetch = (async () => { throw Object.assign(new Error('x'), { code: 'SELF_SIGNED_CERT_IN_CHAIN' }); }) as unknown as typeof fetch;
    installSystemCa('auto', reexec, false);
    await expect(fetch('https://example.test')).rejects.toThrow('reexec');
    expect(calls).toHaveLength(2);
  });
});

// ===========================================================================
describe('parsing', () => {
  test('catalog rows keep NAV, AUM, performance fields; TER is net with gross beside it, one published number is the only value', () => {
    expect(vflo).toMatchObject({ ticker: 'VFLO', name: 'VictoryShares Free Cash Flow ETF', category: 'US Equity', navValue: 51.59, aumValue: 10993961469, terValue: 0.39, terGrossValue: 0.44 });
    expect(vflo.performance).toEqual(catalogFixture[0].performance);
    expect(parseCatalog({ error: 'not a fund list' })).toEqual([]);
    expect(parseCatalog([{ ...catalogFixture[0], latest_nav: 'n/a', net_assets: 'abc', gross_exp_ratio: '' }])[0]).toMatchObject({ navValue: null, aumValue: null, terGrossValue: null });
    expect(parseCatalog([{ ...catalogFixture[0], net_expense_ratio: null }])[0]).toMatchObject({ terValue: 0.44, terGrossValue: null });
    expect(parseCatalog([{ ...catalogFixture[0], net_expense_ratio: null, gross_exp_ratio: null }])[0]).toMatchObject({ terValue: null, terGrossValue: null });
    expect(cachedFundFromIndex({ ticker: 'X', name: 'X', terValue: 0.39, terGrossValue: 0.44 })).toMatchObject({ terValue: 0.39, terGrossValue: 0.44 });
  });

  test('the dynamic issuer client config is validated without assuming a fixed key', () => {
    const parsed = parseIssuerClientConfig('<input id="etfListEndpoint" value="https://investorapi.vcm.com/search/products/ETF"><input id="etfListApiKey" value="public-client-key">');
    expect([parsed.endpoint, parsed.apiKey]).toEqual(['https://investorapi.vcm.com/search/products/ETF', 'public-client-key']);
    expect(() => parseIssuerClientConfig('<html></html>')).toThrow('did not expose');
    expect(() => parseIssuerClientConfig('<input id="etfListEndpoint" value="https://other.example/x"><input id="etfListApiKey" value="x">')).toThrow('Unexpected issuer catalog API host');
  });

  test('holdings map to the shared columns incl. fixed income; a missing weight or value stays empty, a real "0" stays "0"', () => {
    const parsed = parseHoldings([
      { holding_name: 'US TREASURY NOTE', stock_symbol: null, isin: 'US91282CFX12', security_type: 'TREASURY NOTE', market_value: '12500.5', portfolio_percentage: '2.5', shares: '12000', coupon_rate: '4.125', maturity_date: '2030-05-15', as_of_date: '09/28/2026' },
      { holding_name: 'BORGWARNER INC.', stock_symbol: 'BWA US', isin: 'US0997241064', security_type: 'COMMON STOCK', market_value: '9000', portfolio_percentage: '1.8', shares: '80', as_of_date: '09/28/2026' },
    ]);
    expect([parsed.headers.includes('Identifier'), parsed.asOfDate]).toEqual([true, '2026-09-28']);
    expect(parsed.rows.find((row) => row.Name === 'BORGWARNER INC.')).toMatchObject({ Ticker: 'BWA', Identifier: 'US0997241064' });
    expect(parsed.rows.find((row) => row.Name === 'US TREASURY NOTE')).toMatchObject({ Ticker: '-', Coupon: '4.125', Maturity: '2030-05-15' });
    const missing = parseHoldings([{ holding_name: 'X', stock_symbol: 'X', security_type: 'COMMON STOCK', as_of_date: '10/02/2026' }]);
    expect([missing.rows[0].Weight, missing.rows[0]['Market Value']]).toEqual(['', '']);
    expect(nportHoldingsSheet(parseNportFiling('<invstOrSec><name>A</name><cusip>1</cusip></invstOrSec>'), [])[0]).toMatchObject({ Weight: '', 'Market Value': '' });
    // VS-1: a bare ticker only for a U.S. listing; a foreign one keeps its exchange code, debt, cash and futures get '-'
    const tickers = ([['BWA US', 'COMMON STOCK'], ['KGC U', 'COMMON STOCK'], ['HON', 'COMMON STOCK'], ['CHKP', 'COMMON STOCK LIKE'], ['MRK GY', 'FOREIGN STOCK'], ['GSK L', 'FOREIGN STOCK'], ['TS', 'FOREIGN STOCK'], ['ESZ6', 'FUTURE (NEW)'], ['T', 'CORPORATE BOND'], ['', 'MORTGAGE RELATED']] as Array<[string, string]>).map(([raw, type]) => holdingTicker(raw, type));
    expect(tickers).toEqual(['BWA', 'KGC', 'HON', 'CHKP', 'MRK GY', 'GSK L', '', '', '', '']);
    expect(parseHoldings([{ holding_name: 'MERCK KGAA', stock_symbol: 'MRK GY', security_type: 'FOREIGN STOCK' }, { holding_name: 'TESCO PLC', stock_symbol: 'TS', security_type: 'FOREIGN STOCK' }]).rows.map((row) => row.Ticker)).toEqual(['-', 'MRK GY']);
    expect(parseHoldings([{ holding_name: 'X', portfolio_percentage: '0.00', market_value: '0' }]).rows[0]).toMatchObject({ Weight: '0.00', 'Market Value': '0' });
    expect(buildPages([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(buildPages([], 3)).toEqual([]);
    expect(pageBasenames(['holdings/001.json', 'holdings/002.json'])).toEqual(new Set(['001.json', '002.json']));
    expect(() => buildPages([1], 0)).toThrow('positive integer');
  });

  test('holdings guard: header-only, renamed weight column, broken weights, a bad weight sum and a halved sheet are rejected', () => {
    const headers = ['Name', 'Ticker', 'Weight'];
    const rows = [{ Name: 'A', Ticker: 'A', Weight: '60%' }, { Name: 'B', Ticker: 'B', Weight: '40%' }];
    expect(holdingsGuard(headers, rows, 2)).toBeNull();
    expect(holdingsGuard(headers, [['A', 'A', '60'], ['B', 'B', '40']], null)).toBeNull();
    expect(holdingsGuard([], [], 0)).toBeNull(); // nothing published before: an empty sheet is honest
    expect(holdingsGuard(headers, [], 505)).toContain('no holdings rows');
    expect(holdingsGuard(['Name', 'Ticker', 'Wt'], rows, 2)).toContain('no weight column');
    expect(holdingsGuard(headers, rows.map((row) => ({ ...row, Weight: '6\u200B0' })), 2)).toContain('numeric weight');
    const allocation = [{ Name: 'Cash&Collateral', Ticker: '-', Weight: '100' }, { Name: 'Equities', Ticker: '-', Weight: '476' }];
    expect(holdingsGuard(headers, allocation, 2)).toContain('outside 50..150');
    expect(holdingsGuard(headers, allocation, 2, ['sum'])).toBeNull();
    expect(holdingsGuard(headers, rows, 5)).toContain('less than half');
  });
});

describe('parsing 2', () => {
  test('official distribution columns are kept and the cadence is inferred from dated rows', () => {
    const row = (date: string, amount: string) => ({ declared_date: date, record_date: date, payable_date: date, income_amt: amount, long_term_capital_gains: '0', short_term_capital_gains: '0', total_distribution: '0', return_of_capital: '0' });
    const parsed = parseDistributionPayload({ as_of_date: '07/10/2023', distributions: [row('01/08/2026', '0.1'), row('02/08/2026', '0.2'), row('03/09/2026', '0.3')] });
    expect([parsed.frequency, parsed.rows.at(-1)?.[0], inferFrequency([])]).toEqual(['Monthly', '03/09/2026', null]);
    expect(parsed.latest).toBeCloseTo(0.3);
    expect(parsed.headers).toEqual(['Declared Date', 'Record Date', 'Payable Date', 'Income Amount', 'Long-Term Capital Gains', 'Short-Term Capital Gains', 'Total Distribution', 'Return of Capital']);
  });

  test('Yahoo history is parsed, adjusted close rounded to cents and issuer premium/discount merged by date', () => {
    const days = parseYahooChart({ chart: { result: [{
      timestamp: [1780000000, 1780086400],
      indicators: { quote: [{ close: [51.596, 52] }], adjclose: [{ adjclose: [51.594, 51.991] }] },
      events: { dividends: { '1780086400': { amount: 0.12 } } },
    }] } });
    expect([days.length, days.map((day) => day.adjClose), days[1].dividend]).toEqual([2, [51.59, 51.99], 0.12]);
    const rows = historyRows(days, parsePremiumDiscount({ data: [{ effectiveDate: '05/30/2026', premiumDiscountPercentage: '-0.0254' }] }));
    expect([rows[0]['NAV'], rows[0]['Market Price'], rows[0]['Adj Close'], parsePremiumDiscount(null).size]).toEqual(['', '51.60', '51.59', 0]);
  });

  test('SEC EDGAR fallback (shared nport-reader): ticker map, N-PORT sheet with empty missing numbers, no derivative identifiers, tickers only for U.S. equities', () => {
    expect(parseSecFundTickers({ fields: ['cik', 'seriesId', 'classId', 'symbol'], data: [['1547580', 'S000073699', 'C000230775', 'VFLO']] }).get('VFLO')).toEqual({ cik: '0001547580', seriesId: 'S000073699', classId: 'C000230775' });
    expect(parseSecFundTickers({ fields: [], data: [] }).size).toBe(0);
    const filing = parseNportFiling(`<edgarSubmission><genInfo><seriesName>VictoryShares Free Cash Flow ETF</seriesName><seriesId>S000073699</seriesId><repPdDate>2026-07-31</repPdDate></genInfo>
<invstOrSecs><invstOrSec><name>MERCK &amp; CO INC</name><cusip>58933Y105</cusip><identifiers><isin value="US58933Y1055"/></identifiers><balance>37710.00000000</balance><curCd>USD</curCd><valUSD>5541249.24</valUSD><pctVal>4.91</pctVal><assetCat>EC</assetCat></invstOrSec>
<invstOrSec><name>US Treasury Note</name><cusip>91282CFX1</cusip><identifiers><ticker value="T"/></identifiers><balance>1200000</balance><curCd>USD</curCd><valUSD>1250000</valUSD><assetCat>DBT</assetCat><debtSec><maturityDt>2028-01-31</maturityDt><annualizedRt>3.5</annualizedRt></debtSec></invstOrSec>
<invstOrSec><name>S&amp;P500 EMINI FUT</name><cusip>000000000</cusip><identifiers><other otherDesc="Bloomberg Identifier" value="BBG01VKPGXL9"/></identifiers><curCd>USD</curCd><valUSD>4913.74</valUSD><pctVal>0.005</pctVal><assetCat>DE</assetCat><derivativeInfo><futrDeriv derivCat="FUT"><descRefInstrmnt><otherRefInst><identifiers><cusip value="78462F103"/><ticker value="SPY"/></identifiers></otherRefInst></descRefInstrmnt></futrDeriv></derivativeInfo></invstOrSec></invstOrSecs></edgarSubmission>`);
    expect([filing.seriesId, filing.repPdDate, filing.positions.length]).toEqual(['S000073699', '2026-07-31', 3]);
    const rows = nportHoldingsSheet(filing, nportTickers(filing.positions, parseSecCompanyNames({ 0: { ticker: 'MRK', title: 'Merck & Co., Inc.' }, 1: { ticker: 'T', title: 'AT&T INC.' } })));
    expect(rows[0]).toEqual({ Name: 'MERCK & CO INC', Ticker: 'MRK', Identifier: '58933Y105', Weight: '4.91', 'Market Value': '5541249.24', 'Shares Held': '37710', 'Asset Category': 'EC', Coupon: '-', Maturity: '-' });
    // the Treasury note keeps no ticker (a bond is no "T" for AT&T) and an empty weight, never 0; the future keeps its own id, not SPY's
    expect(rows.slice(1).map((row) => [row.Ticker, row.Identifier, row.Weight, row.Coupon, row.Maturity])).toEqual([['-', '91282CFX1', '', '3.5', '2028-01-31'], ['-', 'BBG01VKPGXL9', '0.005', '-', '-']]);
  });

  test('dates are UTC whatever the machine time zone', () => {
    const run = () => ({
      perf: performanceDateIso('Jun 04 2026'), display: performanceDateIso('09/05/2026'),
      text: ['Oct 24, 2026', 'October 24 2026', '24 Oct 2026', '10/24/26', '2026-10-24T00:00:00Z'].map((raw) => performanceDateIso(raw)),
      days: parseYahooChart({ chart: { result: [{ timestamp: [Date.UTC(2026, 8, 25, 23, 30) / 1000], indicators: { quote: [{ close: [10] }] } }] } }).map((day) => day.date),
      freq: inferFrequency(['2026-01-31', '2026-02-28', '2026-03-31']),
    });
    process.env.TZ = 'Pacific/Kiritimati';
    const east = run();
    process.env.TZ = 'Pacific/Pago_Pago';
    const west = run();
    expect(east).toEqual(west);
    expect(east).toEqual({ perf: '2026-06-04', display: '2026-09-05', text: Array(5).fill('2026-10-24'), days: ['2026-09-25'], freq: 'Monthly' });
  });
});

// ===========================================================================
describe('metrics', () => {
  test('cumulative 3Y/5Y/10Y total returns are derived from the official annualized tenors; unpublished tenors stay null', () => {
    const returns = returnsFromCatalog(vflo);
    expect([returns.monthEnd.ytd, returns.metrics.cagr3y, returns.metrics.tr5y, returns.metrics.ytd, returns.metrics.tr1y]).toEqual([41.85, 29.99, null, 41.85, 51]);
    expect(returns.metrics.tr3y).toBeCloseTo(((1 + 0.2999) ** 3 - 1) * 100, 2);
  });

  test('returnsBasis and performanceAsOf end the metrics with one fixed key set; performanceAsOf is the table date, never the NAV date', () => {
    const { metrics } = returnsFromCatalog(vflo);
    expect(Object.keys(metrics)).toEqual(['ytd', 'tr1y', 'tr3y', 'tr5y', 'tr10y', 'cagr3y', 'cagr5y', 'cagr10y', 'siAnn', 'dividendYield', 'dividendYieldText', 'dividendYieldBasis', 'secYield', 'secYieldText', 'returnsBasis', 'performanceAsOf']);
    expect([metrics.returnsBasis, metrics.performanceAsOf]).toEqual([RETURNS_BASIS, '2026-08-31']);
    expect(String(metrics.returnsBasis)).not.toMatch(/^-?$|<TICKER>/);
    expect([undefined, ''].map((value) => returnsFromCatalog({ ...vflo, monthly_performance_as_of_date: value }).metrics.performanceAsOf)).toEqual([null, null]);
    expect([performanceDateIso('Aug 31 2026'), performanceDateIso('08/31/2026'), performanceDateIso('')]).toEqual(['2026-08-31', '2026-08-31', null]);
    const row = { ticker: 'VFLO', name: 'x', category: 'y', returns: { monthEnd: { asOfDate: 'Aug 31 2026', yr1: 5 }, quarterEnd: { asOfDate: 'Jun 30 2026' } }, metrics: {} };
    expect(returnsFromCatalog(cachedFundFromIndex(row)).metrics.performanceAsOf).toBe('2026-08-31');
    expect(returnsFromCatalog(cachedFundFromIndex({ ...row, returns: { monthEnd: { asOfDate: '' }, quarterEnd: { asOfDate: '' } } })).metrics.performanceAsOf).toBeNull();
  });

  test('horizons longer than the fund age and since-inception under one year are null, never a placeholder', () => {
    const young = { ...vflo, inception_date: '01/15/2026', monthly_performance_as_of_date: '08/31/2026', performance: { monthly: { ytd_nav: '4', oneyear_nav: '9', threeyear_nav: '8', fiveyear_nav: '7', tenyear_nav: '6', since_inception_nav: '12' }, quarterly: {} } };
    expect(returnsFromCatalog(young).metrics).toMatchObject({ ytd: 4, tr1y: null, tr3y: null, tr5y: null, tr10y: null, cagr3y: null, siAnn: null });
    expect(returnsFromCatalog({ ...young, inception_date: '08/01/2024' }).metrics).toMatchObject({ tr1y: 9, tr3y: null, siAnn: 12 });
    expect([fundAgeAtLeast('2024-08-31', '2026-08-31', 2), fundAgeAtLeast('2024-09-01', '2026-08-31', 2), fundAgeAtLeast(null, '2026-08-31', 10)]).toEqual([true, false, true]);
    const { metrics } = returnsFromCatalog({ ...vflo, inception_date: '09/22/2026', monthly_performance_as_of_date: undefined, performance: undefined } as never);
    expect(metrics.performanceAsOf).toBeNull();
    expect(Object.entries(metrics).filter(([key, value]) => key !== 'returnsBasis' && value !== null)).toEqual([]);
  });
});

describe('metrics 2', () => {
  test('index rows: no meta gives dataFile null with every metrics key, with meta the published values travel along as strings', () => {
    const row = indexRow(vflo, null);
    expect([row.dataFile, row.terGrossValue]).toEqual([null, 0.44]);
    expect(Object.keys(row.metrics as object)).toEqual(Object.keys(returnsFromCatalog(vflo).metrics));
    const withMeta = indexRow(vflo, { nav: { value: 51.6 }, aum: { value: 1 }, yields: { dividendYield: 2.5, secYield: 1.2 }, distributions: { frequency: 'Monthly', latestAmount: 0.125537 }, holdings: { totalRows: 3 }, history: { totalRows: 9 } });
    expect(withMeta.dataFile).toBe('./funds/VFLO/meta.json');
    expect(withMeta.distributions).toEqual({ frequency: 'Monthly', exDate: null, dividend: '0.125537' });
    expect(withMeta.metrics).toMatchObject({ dividendYield: 2.5, dividendYieldText: '2.50%', secYield: 1.2, secYieldText: '1.20%' });
    expect(withMeta).toMatchObject({ holdings: 3, history: 9 });
  });

  test('dividendYieldBasis: one code per yield source, null exactly when the yield is null, same key set on every row kind', () => {
    // VCM dividend_yield_percentage has no stated definition -> official-other; own estimate -> indicated
    const [catalogYield] = parseCatalog([{ entity_long_name: 'X', ticker: 'XXXX', dividend_yield_percentage: '3.1' }]);
    expect(indexRow(catalogYield, null).metrics).toMatchObject({ dividendYield: 3.1, dividendYieldBasis: 'official-other' });
    expect(indexRow(vflo, null).metrics).toMatchObject({ dividendYield: null, dividendYieldBasis: null });
    const meta = (yields: object) => ({ nav: { value: 51.6 }, yields, distributions: {}, holdings: {}, history: {} });
    const published = indexRow(vflo, meta({ dividendYield: 2.5, dividendYieldBasis: 'official-other' })).metrics as Record<string, unknown>;
    const indicated = indexRow(vflo, meta({ dividendYield: 4.8, dividendYieldBasis: 'indicated' })).metrics as Record<string, unknown>;
    const legacy = indexRow(vflo, meta({ dividendYield: 4.8, dividendYieldKind: 'Indicated from the latest reported distribution per share x inferred payments per year / market price' })).metrics as Record<string, unknown>;
    const none = indexRow({ ...vflo, dividendYield: null, dividendYieldBasis: null }, meta({ dividendYield: null, dividendYieldBasis: 'indicated' })).metrics as Record<string, unknown>;
    expect([published.dividendYieldBasis, indicated.dividendYieldBasis, legacy.dividendYieldBasis, none.dividendYieldBasis]).toEqual(['official-other', 'indicated', 'indicated', null]);
    const placeholder = indexRow({ ...vflo, dividendYield: null, dividendYieldBasis: null }, null).metrics as Record<string, unknown>;
    expect(placeholder.dividendYieldBasis).toBeNull();
    const keys = Object.keys(returnsFromCatalog(vflo).metrics);
    for (const metrics of [published, indicated, legacy, none, placeholder]) expect(Object.keys(metrics)).toEqual(keys);
    expect([yieldBasisOf(1, 'official-trailing-12m'), yieldBasisOf(1, 'nonsense'), yieldBasisOf(null, 'indicated'), yieldBasisOf(0, undefined)]).toEqual(['official-trailing-12m', 'official-other', null, 'official-other']);
    // a cached index row keeps the code together with the yield
    const cached = cachedFundFromIndex({ ticker: 'VFLO', name: 'x', category: 'y', metrics: { dividendYield: 4.8, dividendYieldBasis: 'indicated' } });
    expect(returnsFromCatalog(cached).metrics).toMatchObject({ dividendYield: 4.8, dividendYieldBasis: 'indicated' });
  });

  test('frequency placeholder: None for blanks, Unknown preserved, known cadences coded', () => {
    for (const missing of [null, undefined, '', '  ', '-', '—']) expect(formatFrequencyPlaceholder(missing)).toBe('00 - None');
    expect(['none', 'unknown', 'Monthly'].map(formatFrequencyPlaceholder)).toEqual(['00 - None', '00 - Unknown', '01 - Monthly']);
  });
});

// ===========================================================================
// Pipeline: the whole run against an in-memory provider and a per-test temp api directory
// ===========================================================================
type World = {
  tickers: string[]; navOf: Record<string, string>; failYahoo: Set<string>; failAll: boolean; yields: Record<string, unknown> | null;
  historyDays: number; chartUrls: string[]; inflight: number; peak: number; holdingsPages: number; sectionMissing: Set<string>; end: number;
  adjAt?: (index: number) => number; failCatalog?: boolean; keepLast?: number;
};
const DAY = 86400;
const newWorld = (tickers: string[] = ['AAA', 'BBB', 'CCC', 'DDD']): World => ({
  tickers, navOf: {}, failYahoo: new Set(), failAll: false, yields: null, historyDays: 800, chartUrls: [], inflight: 0, peak: 0, holdingsPages: 1, sectionMissing: new Set(),
  end: Math.floor(Date.now() / 1000 / DAY) * DAY + 14 * 3600,
});
const catalogRow = (ticker: string, nav: string) => ({
  ticker, entity_long_name: `VictoryShares ${ticker} ETF`, asset_class: 'US Equity', latest_nav: nav, market_close: nav, net_assets: '1000000000',
  gross_exp_ratio: '0.44', net_expense_ratio: '0.39', inception_date: '06/21/2018', nav_as_of: '10/01/2026', monthly_performance_as_of_date: '08/31/2026',
  premium_discount_percentage: '0.01',
  performance: { monthly: { ytd_nav: '10', oneyear_nav: '12', threeyear_nav: '8', fiveyear_nav: '7', tenyear_nav: null, since_inception_nav: '9' }, quarterly: {} },
});
function yahooPayload(world: World, period1: number): unknown {
  const days = Array.from({ length: world.historyDays }, (_, i) => ({ stamp: world.end - (world.historyDays - 1 - i) * DAY, i })).filter((day) => day.stamp >= period1).slice(-(world.keepLast ?? world.historyDays));
  return { chart: { result: [{ meta: { dataGranularity: '1d', firstTradeDate: world.end - (world.historyDays - 1) * DAY }, timestamp: days.map((day) => day.stamp), indicators: { quote: [{ close: days.map((day) => 20 + day.i / 100) }], adjclose: [{ adjclose: days.map((day) => world.adjAt?.(day.i) ?? 20 + day.i / 100) }] }, events: { dividends: { [String(world.end)]: { amount: 0.25, date: world.end } } } }] } };
}
function installWorld(world: World): void {
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    world.inflight++; world.peak = Math.max(world.peak, world.inflight);
    try {
      await new Promise((resolve) => realSetTimeout(resolve, 3));
      const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
      if (url.includes('victoryshares-etfs-list')) return new Response('<input id="etfListEndpoint" value="https://investorapi.vcm.com/search/products/ETF"/><input id="etfListApiKey" value="k"/>');
      if (url.endsWith('/search/products/ETF')) return world.failCatalog ? new Response('down', { status: 500 }) : json(world.tickers.map((ticker) => catalogRow(ticker, world.navOf[ticker] ?? '25.00')));
      const product = /search\/product\/(\w+)\/(\w+)/.exec(url);
      if (product) {
        if (world.failAll) return new Response('down', { status: 500 });
        const [, ticker, endpoint] = product;
        if (world.sectionMissing.has(`${ticker}/${endpoint}`)) return new Response('{"errorDesc":"Section data not found"}', { status: 404 });
        if (endpoint === 'AllHoldings') return json(Array.from({ length: 3 * world.holdingsPages }, (_, i) => ({ holding_name: `${ticker} H${i}`, stock_symbol: `H${i} US`, isin: `US000${i}`, security_type: 'COMMON STOCK', market_value: '100', portfolio_percentage: (100 / (3 * world.holdingsPages)).toFixed(2), shares: '10', as_of_date: '10/02/2026' })));
        if (endpoint === 'Distributions') return json({ as_of_date: '10/01/2026', distributions: ['07/10/2026', '08/10/2026', '09/10/2026'].map((date) => ({ declared_date: date, record_date: date, payable_date: date, income_amt: '0.1', long_term_capital_gains: '0', short_term_capital_gains: '0', total_distribution: '0', return_of_capital: '0' })) });
        if (endpoint === 'Yields') return json(world.yields ?? { as_of_date: '08/31/2026', thirtyday_sec_yield: '1.2', dividend_yield_percentage: '2.5' });
        if (endpoint === 'Overview') return json({ latest_nav: world.navOf[ticker] ?? '25.00', as_of: '10/01/2026', net_assets: '1000000000', nav_change: '0.1' });
        return json({ data: [{ effectiveDate: '09/25/2026', premiumDiscountPercentage: '0.05' }] });
      }
      const chart = /chart\/(\w+)\?(.*)/.exec(url);
      if (chart) {
        world.chartUrls.push(url);
        if (world.failYahoo.has(chart[1]) || world.failAll) return new Response('nope', { status: 500 });
        return json(yahooPayload(world, Number(new URLSearchParams(chart[2]).get('period1'))));
      }
      return new Response('not found', { status: 404 });
    } finally { world.inflight--; }
  }) as unknown as typeof fetch;
}
const readTree = (dir: string, base = dir): Record<string, string> => Object.fromEntries(readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).flatMap((entry) => {
  const path = join(dir, entry.name);
  return entry.isDirectory() ? Object.entries(readTree(path, base)) : [[path.slice(base.length), readFileSync(path, 'utf8')]];
}));
const indexOf = (dir: string) => JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8'));
const metaOf = (dir: string, ticker: string) => JSON.parse(readFileSync(join(dir, 'funds', ticker, 'meta.json'), 'utf8'));
const controlsFor = (overrides: Record<string, string> = {}) => resolveControls(configFile(), {}, {}, { REQUEST_SLEEP: '0', MAX_RETRIES: '1', EDGAR_FALLBACK: 'false', ...overrides });
const rowOf = (dir: string, ticker: string) => indexOf(dir).funds.find((row: { ticker: string }) => row.ticker === ticker);

/** Pipeline tests: a fresh temp feed directory per test, quick backoff, a silent console. */
let dir = '';
function usePipelineDir(): void {
  dir = mkdtempSync(join(tmpdir(), 'victoryshares-'));
  tempDirs.push(dir);
  useApiRoot(new URL(`file://${dir}/`));
  httpSettings.backoffMs = 1;
  console.log = console.warn = console.error = () => {};
}

describe('pipeline', () => {
  beforeEach(usePipelineDir);

  test('published rows: ytd, TER net and gross, string dividend, one metrics key set, dataFile, daily history through the last bar', async () => {
    const world = newWorld(['AAA', 'BBB']); installWorld(world);
    await runUpdate(controlsFor());
    const [row, other] = indexOf(dir).funds;
    expect(row.metrics.ytd).toBe(10);
    expect(row).toMatchObject({ terValue: 0.39, terGrossValue: 0.44, dataFile: './funds/AAA/meta.json' });
    expect(row.distributions).toEqual({ frequency: 'Monthly', exDate: null, dividend: '0.1' });
    expect(Object.keys(other.metrics)).toEqual(Object.keys(row.metrics));
    // every row carries the 52-week keys from its history pages (range-52w block)
    const RANGE_KEYS = ['week52Low', 'week52High', 'range52w', 'range52wClose', 'range52wAsOf', 'range52wSince', 'range52wBasis'];
    for (const fund of indexOf(dir).funds) expect(Object.keys(fund.metrics)).toEqual(expect.arrayContaining(RANGE_KEYS));
    // the swing keys from the Yahoo daily closes (period1=0) of the funds the run updated (swing block)
    const SWING_KEYS = ['pctFrom52wHigh', 'athPrice', 'athDate', 'athBasis', 'pctFromAth', 'volatility1y', 'sigmaFromMean60d', 'high60d', 'low60d'];
    for (const fund of indexOf(dir).funds) expect(Object.keys(fund.metrics).slice(-51, -42)).toEqual(SWING_KEYS);
    // the eight dividend keys of the dividends block follow them, read from the same Yahoo request (no extra one): exactly one such request per updated fund
    const DIVIDEND_KEYS = ['dividendRate', 'dividendGrowth', 'dividendGrowth3y', 'dividendGrowth5y', 'dividendStreak', 'dividendCut10y', 'paymentsPerYear', 'payFrequency'];
    for (const fund of indexOf(dir).funds) expect(Object.keys(fund.metrics).slice(-42, -34)).toEqual(DIVIDEND_KEYS);
    // the 32 benchmark keys against SPY and QQQ sit before the two tail keys (benchmark block, tap mode)
    const BENCHMARK_KEYS = ['perf1y', 'perf3y', 'perf5y', 'perf10y', 'perfSi', 'maxDrawdown1y', 'maxDrawdown3y', 'maxDrawdown5y', 'maxDrawdown10y',
      'vsSpy1y', 'vsSpy3y', 'vsSpy5y', 'vsSpy10y', 'beta1ySpy', 'corr1ySpy', 'upCapture3ySpy', 'downCapture3ySpy', 'relStrength3mSpy', 'stressReturnSpy', 'stressBasisSpy',
      'vsQqq1y', 'vsQqq3y', 'vsQqq5y', 'vsQqq10y', 'beta1yQqq', 'corr1yQqq', 'upCapture3yQqq', 'downCapture3yQqq', 'relStrength3mQqq', 'stressReturnQqq', 'stressBasisQqq', 'benchmarkAsOf'];
    for (const fund of indexOf(dir).funds) expect(Object.keys(fund.metrics).slice(-34, -2)).toEqual(BENCHMARK_KEYS);
    // the mock gives SPY and QQQ the same bars as every fund: the fund equals both benchmarks (no difference, beta and correlation 1)
    expect([row.metrics.vsSpy1y, row.metrics.vsQqq1y, row.metrics.beta1ySpy, row.metrics.corr1yQqq, row.metrics.relStrength3mSpy, typeof row.metrics.benchmarkAsOf]).toEqual([0, 0, 1, 1, 0, 'string']);
    // exactly two more chart requests per run (SPY and QQQ), none per fund: the sorted ticker list of the swing-chart requests
    expect(world.chartUrls.filter((url) => /period1=0&.*includePrePost=false/.test(url)).map((url) => /chart\/(\w+)\?/.exec(url)![1]).sort()).toEqual(['AAA', 'BBB', 'QQQ', 'SPY']);
    for (const ticker of world.tickers) expect(world.chartUrls.filter((url) => new RegExp(`chart/${ticker}\\?period1=0&.*includePrePost=false`).test(url))).toHaveLength(1);
    // dividendRate 0.25, the five growth keys null (never 0), one payment in the last year: payFrequency annual over 800 days of history
    for (const fund of indexOf(dir).funds) expect(DIVIDEND_KEYS.map((key) => fund.metrics[key])).toEqual([0.25, null, null, null, null, null, 1, 'annual']);
    expect([row.metrics.athPrice, row.metrics.high60d, row.metrics.athBasis, row.metrics.volatility1y]).toEqual([27.99, 27.99, expect.stringMatching(/^daily closes since \d{4}-\d{2}-\d{2}$/), expect.any(Number)]);
    // the mock gives every fund 800 daily bars ending today, rising 0.01 a day to 27.99 (the clock moves the dates and the calendar months, so both are derived): 1W to 2Y are covered, 3Y to 10Y are null, the highest close of every covered window is the last one
    const ranges = JSON.parse(readFileSync(join(dir, 'ranges.json'), 'utf8'));
    expect([ranges.windows, ranges.counts, Object.keys(ranges.ranges)]).toEqual([['1W', '1M', '1Q', '6M', '1Y', '2Y', '3Y', '5Y', '10Y'], { symbols: 2 }, ['AAA', 'BBB']]);
    const lastDay = new Date(world.end * 1000).toISOString().slice(0, 10);
    const daysBack = (window: string): number => Math.round((Date.parse(`${lastDay}T00:00:00Z`) - Date.parse(`${priceRangeStart(lastDay, window)}T00:00:00Z`)) / 86400000);
    expect(ranges.ranges.AAA).toEqual({
      asOf: lastDay, close: 27.99, since: new Date((world.end - 799 * 86400) * 1000).toISOString().slice(0, 10),
      low: [...['1W', '1M', '1Q', '6M', '1Y', '2Y'].map((window) => Math.round((27.99 - 0.01 * daysBack(window)) * 100) / 100), null, null, null],
      high: [27.99, 27.99, 27.99, 27.99, 27.99, 27.99, null, null, null],
    });
    // candles.json from the same chart request: the same 800 bars; every candle is counted from the last bar by the calendar (D the last three days, W starting on Mondays, M, Q, Y on first days) and the rising 0.01 a day gives low = the close of the first covered day, high = close = the close of the last covered day; ath = the highest close before the previous and before the current month = the close of the day before that month starts
    const candles = JSON.parse(readFileSync(join(dir, 'candles.json'), 'utf8'));
    expect([candles.timeframes, candles.counts, Object.keys(candles.candles)]).toEqual([['D', 'W', 'M', 'Q', 'Y'], { symbols: 2 }, ['AAA', 'BBB']]);
    const dayAt = (date: string, shift: number): string => new Date(Date.parse(`${date}T00:00:00Z`) + shift * 86400000).toISOString().slice(0, 10);
    const closeOn = (date: string): number => Math.round((27.99 - 0.01 * Math.round((Date.parse(`${lastDay}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / 86400000)) * 100) / 100;
    const sinceDay = dayAt(lastDay, -799);
    const candleOf = (timeframe: string, start: string): unknown[] => {
      const end = timeframe === 'D' ? start : dayAt(timeframe === 'W' ? start : candlePeriodShift(timeframe, start, 1), timeframe === 'W' ? 6 : -1);
      const last = end > lastDay ? lastDay : end;
      return [start, closeOn(start < sinceDay ? sinceDay : start), closeOn(last), closeOn(last)];
    };
    const periodsOf = (timeframe: string): unknown[] => [-2, -1, 0].map((back) => candleOf(timeframe, timeframe === 'D' ? dayAt(lastDay, back) : back === 0 ? candlePeriodStart(timeframe, lastDay) : timeframe === 'W' ? dayAt(candlePeriodStart('W', lastDay), 7 * back) : candlePeriodShift(timeframe, candlePeriodStart(timeframe, lastDay), back)));
    const monthStart = candlePeriodStart('M', lastDay);
    const athBefore = (start: string): unknown[] => [closeOn(dayAt(start, -1)), dayAt(start, -1)];
    expect(candles.candles.AAA).toEqual({ asOf: lastDay, close: 27.99, since: sinceDay, D: periodsOf('D'), W: periodsOf('W'), M: periodsOf('M'), Q: periodsOf('Q'), Y: periodsOf('Y'), ath: [athBefore(candlePeriodShift('M', monthStart, -1)), athBefore(monthStart)] });
    expect(candles.candles.AAA.W.map((candle: unknown[]) => new Date(`${candle[0]}T00:00:00Z`).getUTCDay())).toEqual([1, 1, 1]);
    const meta = metaOf(dir, 'AAA');
    expect(meta.expenseRatio).toMatchObject({ value: 0.39, net: 0.39, gross: 0.44 });
    expect(meta.history.totalRows).toBe(800);
    const last = JSON.parse(readFileSync(join(dir, 'funds/AAA', meta.history.pages.at(-1)), 'utf8')).rows.at(-1);
    expect([last.Date, last['Premium/Discount']]).toEqual([new Date(world.end * 1000).toISOString().slice(0, 10), '']);
  });

  test('a one-ticker run keeps every other fund row and file', async () => {
    const world = newWorld(); installWorld(world);
    await runUpdate(controlsFor());
    const full = indexOf(dir);
    expect(full.funds.map((row: { ticker: string }) => row.ticker)).toEqual(['AAA', 'BBB', 'CCC', 'DDD']);
    const before = readTree(dir);
    world.navOf.BBB = '26.00';
    expect((await runUpdate(controlsFor({ TICKERS: 'BBB' }))).completed).toBe(1);
    const after = indexOf(dir);
    expect(after.funds).toHaveLength(4);
    expect(rowOf(dir, 'BBB').navValue).toBe(26);
    for (const ticker of ['AAA', 'CCC', 'DDD']) expect(rowOf(dir, ticker)).toEqual(full.funds.find((row: { ticker: string }) => row.ticker === ticker));
    const now = readTree(dir);
    for (const path of Object.keys(before)) if (!path.includes('/BBB/') && path !== '/index.json') expect(now[path]).toBe(before[path]);
    expect(existsSync(join(dir, 'update-state.json'))).toBe(false);
  });

  test('a second identical run writes nothing (content and modification times) and keeps generatedAt', async () => {
    const world = newWorld(); installWorld(world);
    await runUpdate(controlsFor());
    const first = indexOf(dir);
    expect(first.generatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    const old = new Date('2001-01-01T00:00:00Z');
    const paths = Object.keys(readTree(dir));
    for (const path of paths) utimesSync(join(dir, path), old, old);
    const before = readTree(dir);
    const summary = await runUpdate(controlsFor());
    expect([summary.updated, summary.indexChanged]).toEqual([0, false]);
    expect(readTree(dir)).toEqual(before);
    for (const path of paths) expect(statSync(join(dir, path)).mtime.getTime()).toBe(old.getTime());
    expect(indexOf(dir).generatedAt).toBe(first.generatedAt);
    expect(readdirSync(join(dir, 'funds', 'AAA')).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  test('two runs on the same source data write zero changes even when Yahoo adjusted closes jitter across a cent boundary', async () => {
    // Yahoo float32 noise seen live: SPDV 2024-11-12 came back as 31.544998 and 31.545001 a minute apart
    const world = newWorld(['AAA']); world.historyDays = 3; installWorld(world);
    world.adjAt = (i) => [23.915001, 24.984999, 25.995001][i];
    await runUpdate(controlsFor());
    const first = readTree(dir);
    world.adjAt = (i) => [23.914998, 24.985002, 25.994999][i];
    expect(await runUpdate(controlsFor())).toMatchObject({ failures: 0, updated: 0 });
    expect(readTree(dir)).toEqual(first);
    // a real change beyond the noise is still written
    world.adjAt = (i) => [23.9, 24.97, 25.98][i];
    expect(await runUpdate(controlsFor())).toMatchObject({ updated: 1 });
    expect(readTree(dir)).not.toEqual(first);
  });

  test('a failed required source keeps the whole fund as published, other funds update', async () => {
    const world = newWorld(['AAA', 'BBB']); installWorld(world);
    await runUpdate(controlsFor());
    const before = readTree(dir);
    const rangesBefore = JSON.parse(readFileSync(join(dir, "ranges.json"), "utf8")).ranges.AAA;
    const candlesBefore = JSON.parse(readFileSync(join(dir, "candles.json"), "utf8")).candles.AAA;
    const rowsBefore = indexOf(dir).funds;
    world.navOf = { AAA: '30.00', BBB: '31.00' };
    world.failYahoo.add('AAA');
    expect(await runUpdate(controlsFor())).toMatchObject({ failures: 1, updated: 1 });
    const after = readTree(dir);
    for (const path of Object.keys(before)) if (path.includes('/AAA/')) expect(after[path]).toBe(before[path]);
    expect(rowOf(dir, 'AAA')).toEqual(rowsBefore.find((row: { ticker: string }) => row.ticker === 'AAA'));
    expect(JSON.parse(readFileSync(join(dir, "ranges.json"), "utf8")).ranges.AAA).toEqual(rangesBefore);
    expect(JSON.parse(readFileSync(join(dir, "candles.json"), "utf8")).candles.AAA).toEqual(candlesBefore);
    expect(rowOf(dir, 'BBB').navValue).toBe(31);
  });
});

describe('pipeline 2', () => {
  beforeEach(usePipelineDir);

  test('a new fund whose holdings failed is failed with a catalog-only row even when Yahoo answered, then published once they come', async () => {
    const world = newWorld(['AAA', 'BBB']); installWorld(world);
    world.sectionMissing.add('BBB/AllHoldings');
    expect(await runUpdate(controlsFor())).toMatchObject({ completed: 2, failures: 1, updated: 1 });
    // was: meta.json with 0 holdings and fresh history, reported updated
    expect(existsSync(join(dir, 'funds/BBB'))).toBe(false);
    expect(rowOf(dir, 'BBB')).toMatchObject({ dataFile: null, holdings: 0, history: 0 });
    expect(Object.keys(rowOf(dir, 'BBB').metrics)).toEqual(Object.keys(rowOf(dir, 'AAA').metrics));
    world.sectionMissing.clear();
    expect(await runUpdate(controlsFor({ TICKERS: 'BBB' }))).toMatchObject({ failures: 0, updated: 1 });
    expect(rowOf(dir, 'BBB')).toMatchObject({ dataFile: './funds/BBB/meta.json', holdings: 3 });
  });

  test('holdings that fail the guard keep the fund exactly as published and report it failed', async () => {
    const world = newWorld(['AAA', 'BBB']); installWorld(world);
    await runUpdate(controlsFor());
    const before = readTree(dir);
    // VCM renames portfolio_percentage: every row arrives with an empty Weight
    const good = globalThis.fetch;
    globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
      const response = await good(input as RequestInfo, init);
      return String(input).includes('/AllHoldings') ? new Response((await response.text()).split('"portfolio_percentage"').join('"portfolio_pct"'), { status: 200 }) : response;
    }) as unknown as typeof fetch;
    world.navOf.AAA = '30.00';
    await main({ REQUEST_SLEEP: '0', MAX_RETRIES: '1', EDGAR_FALLBACK: 'false', USE_SYSTEM_CA: 'false', TICKERS: 'AAA' }, ['bun', 'update-data.ts']);
    expect(readTree(dir)).toEqual(before);
    expect(process.exitCode).toBe(1);
  });

  test('a closed fund is never fetched or reported failed: its files stay as published, its index row says closed, a rerun or a catalog without it writes nothing', async () => {
    const entry = { ticker: 'BBB', closed: '2026-10-01', source: 'https://www.sec.gov/Archives/edgar/data/1/notice.htm' };
    expect(() => closedFund([{ ...entry, closed: 'soon' }], 'BBB')).toThrow('CLOSED_FUNDS');
    expect(closedFund([entry], 'bbb')).toEqual(entry);
    const world = newWorld(['AAA', 'BBB', 'CCC']); installWorld(world);
    await runUpdate(controlsFor());
    const first = readTree(dir);
    const firstRow = rowOf(dir, 'BBB');
    const good = globalThis.fetch;
    const calls: string[] = [];
    // the guard would reject these holdings (every weight empty)
    const broken = (async (input: unknown, init?: RequestInit) => {
      calls.push(String(input));
      const response = await good(input as RequestInfo, init);
      return String(input).includes('/AllHoldings') ? new Response((await response.text()).split('"portfolio_percentage"').join('"portfolio_pct"'), { status: 200 }) : response;
    }) as unknown as typeof fetch;
    globalThis.fetch = broken;
    CLOSED_FUNDS.push(entry);
    try {
      world.navOf.BBB = '30.00';
      await main({ REQUEST_SLEEP: '0', MAX_RETRIES: '1', EDGAR_FALLBACK: 'false', USE_SYSTEM_CA: 'false', TICKERS: 'BBB' }, ['bun', 'update-data.ts']);
      expect(calls.filter((url) => url.includes('BBB'))).toEqual([]);
      expect(process.exitCode ?? 0).not.toBe(1);
      const closed = readTree(dir);
      for (const path of Object.keys(first)) if (path !== '/index.json') expect([path, closed[path]]).toEqual([path, first[path]]);
      expect(indexOf(dir).funds.map((row: { ticker: string }) => row.ticker)).toEqual(['AAA', 'BBB', 'CCC']);
      expect(rowOf(dir, 'BBB')).toEqual({ ...firstRow, status: 'closed', closedDate: '2026-10-01', closedSource: entry.source });
      expect(indexOf(dir).funds.filter((row: { status?: string }) => row.status === 'closed')).toHaveLength(1);
      globalThis.fetch = good;
      expect(await runUpdate(controlsFor())).toMatchObject({ failures: 0, updated: 0, indexChanged: false });
      expect(readTree(dir)).toEqual(closed);
      // the issuer stops listing the closed fund: TICKERS still accepts it, its row and files are never pruned
      world.tickers = ['AAA', 'CCC'];
      expect(await runUpdate(controlsFor({ TICKERS: 'BBB' }))).toMatchObject({ completed: 0, droppedFunds: [], indexChanged: false });
      expect(await runUpdate(controlsFor())).toMatchObject({ failures: 0, droppedFunds: [], indexChanged: false });
      expect(readTree(dir)).toEqual(closed);
    } finally {
      CLOSED_FUNDS.splice(CLOSED_FUNDS.indexOf(entry), 1);
    }
  });

  test('a new fund whose holdings fail the guard or whose sources all fail is failed with a catalog-only row; the next run publishes it from the source', async () => {
    const world = newWorld(['AAA']); installWorld(world);
    await runUpdate(controlsFor());
    world.tickers = ['AAA', 'EEE', 'FFF'];
    const good = globalThis.fetch;
    globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (/\/FFF\/|chart\/FFF/.test(url)) return new Response('down', { status: 500 });
      const response = await good(input as RequestInfo, init);
      return url.includes('/EEE/AllHoldings') ? new Response((await response.text()).split('"portfolio_percentage"').join('"portfolio_pct"'), { status: 200 }) : response;
    }) as unknown as typeof fetch;
    const lines: string[] = [];
    console.log = (line: unknown) => { if (/^NEW FUNDS/.test(String(line))) lines.push(String(line)); };
    process.env.GITHUB_STEP_SUMMARY = join(dir, 'summary.md');
    expect(await runUpdate(controlsFor())).toMatchObject({ completed: 3, failures: 2, updated: 0, newFunds: [] });
    expect(lines.splice(0)).toEqual(['NEW FUNDS (not published yet): EEE, FFF']);
    const aaa = rowOf(dir, 'AAA');
    for (const ticker of ['EEE', 'FFF']) {
      const row = rowOf(dir, ticker);
      expect([row.dataFile, row.holdings, row.history, existsSync(join(dir, 'funds', ticker))]).toEqual([null, 0, 0, false]);
      expect(Object.keys(row.metrics)).toEqual(Object.keys(aaa.metrics));
      expect(row.metrics.returnsBasis).toBe(RETURNS_BASIS);
    }
    globalThis.fetch = good;
    // Q28: a fund whose first read failed is announced when it is first published
    expect(await runUpdate(controlsFor())).toMatchObject({ failures: 0, updated: 2, newFunds: ['EEE', 'FFF'] });
    expect(lines.splice(0)).toEqual(['NEW FUNDS: EEE, FFF']);
    expect(readFileSync(join(dir, 'summary.md'), 'utf8')).toContain('### NEW FUNDS\n\nNEW FUNDS (not published yet): EEE, FFF\n');
    await runUpdate(controlsFor());
    expect(lines).toEqual([]);
    for (const ticker of ['EEE', 'FFF']) {
      expect(rowOf(dir, ticker)).toMatchObject({ dataFile: `./funds/${ticker}/meta.json`, asOfDate: aaa.asOfDate, holdings: aaa.holdings });
      expect(metaOf(dir, ticker).nav).toEqual(metaOf(dir, 'AAA').nav);
    }
  });

  test('an honest null from the source is published as null, not replaced by the previous value', async () => {
    const world = newWorld(['AAA']); installWorld(world);
    await runUpdate(controlsFor());
    expect(indexOf(dir).funds[0].metrics).toMatchObject({ secYield: 1.2, dividendYield: 2.5, dividendYieldBasis: 'official-other' });
    world.yields = { as_of_date: '09/30/2026', thirtyday_sec_yield: null, dividend_yield_percentage: null };
    await runUpdate(controlsFor());
    const metrics = indexOf(dir).funds[0].metrics;
    expect([metrics.secYield, metrics.secYieldText]).toEqual([null, null]);
    // the declared yield is gone (honest null); the value is computed anew (dividendRate / last close), never copied from the old file
    expect([metrics.dividendYield, metrics.dividendYieldBasis]).toEqual([0.89, 'indicated']);
    expect([metrics.dividendRate, Number((metrics.dividendRate / metrics.range52wClose * 100).toFixed(2))]).toEqual([0.25, 0.89]);
  });
});

describe('pipeline 3', () => {
  beforeEach(usePipelineDir);

  test('a new fund is announced and a vanished one dropped, a truncated catalog drops nothing, an unprocessed new fund has dataFile null', async () => {
    const world = newWorld(['AAA', 'BBB', 'CCC', 'DDD', 'FFF']); installWorld(world);
    await runUpdate(controlsFor());
    world.tickers = ['AAA', 'BBB', 'CCC', 'EEE', 'FFF'];
    const summary = await runUpdate(controlsFor({ TICKERS: 'EEE' }));
    expect([summary.newFunds, summary.droppedFunds]).toEqual([['EEE'], ['DDD']]);
    expect(indexOf(dir).funds.map((row: { ticker: string }) => row.ticker)).toEqual(['AAA', 'BBB', 'CCC', 'EEE', 'FFF']);
    expect([existsSync(join(dir, 'funds/DDD')), existsSync(join(dir, 'funds/EEE/meta.json'))]).toEqual([false, true]);
    world.tickers = ['AAA'];
    expect((await runUpdate(controlsFor({ TICKERS: 'AAA' }))).droppedFunds).toEqual([]);
    expect(indexOf(dir).funds).toHaveLength(5);
    world.tickers = ['AAA', 'ZZZ'];
    await runUpdate(controlsFor({ TICKERS: 'AAA' }));
    const zzz = rowOf(dir, 'ZZZ');
    expect(zzz.dataFile).toBeNull();
    expect(Object.keys(zzz.metrics)).toEqual(Object.keys(rowOf(dir, 'AAA').metrics));
    expect(zzz.metrics.returnsBasis.length).toBeGreaterThan(10);
  });

  test('one vanished fund is removed, a catalog missing 6 of 13 funds removes none', async () => {
    const names = ['AAA', 'BBB', 'CCC', 'DDD', 'EEE', 'FFF', 'GGG', 'HHH', 'III', 'JJJ', 'KKK', 'LLL', 'MMM'];
    const world = newWorld(names); installWorld(world);
    await runUpdate(controlsFor());
    world.tickers = names.slice(0, 7);
    expect((await runUpdate(controlsFor({ TICKERS: 'AAA' }))).droppedFunds).toEqual([]);
    expect([indexOf(dir).funds.length, existsSync(join(dir, 'funds/MMM'))]).toEqual([13, true]);
    world.tickers = names.slice(0, 12);
    expect((await runUpdate(controlsFor({ TICKERS: 'AAA' }))).droppedFunds).toEqual(['MMM']);
    expect([indexOf(dir).funds.length, existsSync(join(dir, 'funds/MMM'))]).toEqual([12, false]);
  });

  test('MAX_FETCHES walks the eligible funds with a persisted cursor and wraps, TICKERS runs leave it alone', async () => {
    const world = newWorld(['AAA', 'BBB', 'CCC', 'DDD']); installWorld(world);
    const cursor = () => JSON.parse(readFileSync(join(dir, 'update-state.json'), 'utf8')).lastProcessedTicker;
    await runUpdate(controlsFor({ MAX_FETCHES: '2' }));
    expect(['AAA', 'BBB', 'CCC'].map((t) => existsSync(join(dir, `funds/${t}/meta.json`)))).toEqual([true, true, false]);
    expect(cursor()).toBe('BBB');
    await runUpdate(controlsFor({ MAX_FETCHES: '2' }));
    expect(cursor()).toBe('DDD');
    await runUpdate(controlsFor({ TICKERS: 'AAA', MAX_FETCHES: '1' }));
    expect(cursor()).toBe('DDD');
    await runUpdate(controlsFor({ MAX_FETCHES: '2' }));
    expect(cursor()).toBe('BBB');
    expect(indexOf(dir).funds).toHaveLength(4);
  });

  test('the soft deadline stops taking new funds and still writes the index with every row', async () => {
    const world = newWorld(); installWorld(world);
    await runUpdate(controlsFor({ TICKERS: 'AAA' }));
    expect(await runUpdate(controlsFor(), { deadlineMs: -1 })).toMatchObject({ completed: 0, skipped: 4 });
    expect(indexOf(dir).funds).toHaveLength(4);
    expect([rowOf(dir, 'AAA').dataFile, rowOf(dir, 'BBB').dataFile]).toEqual(['./funds/AAA/meta.json', null]);
  });

  test('a brand-new fund whose Distributions section does not exist yet is published, a later missing Overview keeps the fund', async () => {
    const world = newWorld(['AAA', 'BBB']); installWorld(world);
    world.sectionMissing.add('AAA/Distributions');
    expect(await runUpdate(controlsFor())).toMatchObject({ completed: 2, failures: 0 });
    expect(rowOf(dir, 'AAA')).toMatchObject({ dataFile: './funds/AAA/meta.json', distributions: { frequency: null, exDate: null, dividend: null } });
    const bbb = rowOf(dir, 'BBB');
    world.sectionMissing.add('BBB/Overview');
    world.navOf.BBB = '40.00';
    expect(await runUpdate(controlsFor())).toMatchObject({ completed: 2, failures: 1 });
    expect(rowOf(dir, 'BBB')).toEqual(bbb);
    expect([isSectionMissing(Object.assign(new Error('x'), { status: 404, body: '{"errorDesc":"Section data not found"}' })), isSectionMissing(Object.assign(new Error('x'), { status: 404, body: 'Not Found' })), isSectionMissing(new Error('x'))]).toEqual([true, false, false]);
  });
});

describe('pipeline 4', () => {
  beforeEach(usePipelineDir);

  test('a run on the cached catalog keeps the published market price, premium/discount and their date', async () => {
    const world = newWorld(['AAA']); installWorld(world);
    await runUpdate(controlsFor());
    const meta = metaOf(dir, 'AAA');
    const row = rowOf(dir, 'AAA');
    expect([meta.marketPrice.value, meta.marketPrice.asOfDate, meta.premiumDiscount.value, row.closePrice, row.premiumDiscount]).toEqual([25, 'Oct 01 2026', 0.01, '$25.00', '0.01%']);
    // the VCM catalog API fails, the product API answers: the fund is rebuilt from its index row
    world.failCatalog = true;
    await runUpdate(controlsFor());
    // was: marketPrice and premiumDiscount null, closePrice and premiumDiscount '—'
    expect(metaOf(dir, 'AAA')).toEqual(meta);
    expect(rowOf(dir, 'AAA')).toEqual(row);
  });

  test('exit code is non-zero only when every selected fund failed', async () => {
    const world = newWorld(['AAA', 'BBB']); installWorld(world);
    world.failAll = true;
    const env = { REQUEST_SLEEP: '0', MAX_RETRIES: '1', EDGAR_FALLBACK: 'false', USE_SYSTEM_CA: 'false' };
    await main(env, ['bun', 'update-data.ts']);
    expect(process.exitCode).toBe(1);
    process.exitCode = 0;
    world.failAll = false;
    await main(env, ['bun', 'update-data.ts']);
    expect(process.exitCode ?? 0).toBe(0);
    expect(indexOf(dir).funds).toHaveLength(2);
  });

  test('an unknown ticker or a ticker excluded by a filter is an error before any write', async () => {
    const world = newWorld(['AAA']); installWorld(world);
    await expect(runUpdate(controlsFor({ TICKERS: 'NOPE' }))).rejects.toThrow('TICKERS: NOPE not in the VCM catalog or published feed; nothing was fetched or written');
    await expect(runUpdate(controlsFor({ TICKERS: 'AAA', AUM: '2B:' }))).rejects.toThrow('excluded by configured filters');
    expect(existsSync(join(dir, 'index.json'))).toBe(false);
  });

  test('stale pages are removed after the new meta; a failed meta write leaves them in place', async () => {
    const world = newWorld(['AAA']); installWorld(world);
    await runUpdate(controlsFor({ HISTORY_PAGE_SIZE: '300' }));
    expect(readdirSync(join(dir, 'funds/AAA/history')).sort()).toEqual(['001.json', '002.json', '003.json']);
    await runUpdate(controlsFor({ HISTORY_PAGE_SIZE: '1000' }));
    expect(readdirSync(join(dir, 'funds/AAA/history')).sort()).toEqual(['001.json']);
    expect(metaOf(dir, 'AAA').history.pages).toEqual(['history/001.json']);
    // meta.json cannot be replaced (a directory sits there): pages are written, stale pages must survive
    rmSync(join(dir, 'funds/AAA/meta.json'));
    mkdirSync(join(dir, 'funds/AAA/meta.json/keep'), { recursive: true });
    expect((await runUpdate(controlsFor({ HISTORY_PAGE_SIZE: '300' }))).failures).toBe(1);
    expect(readdirSync(join(dir, 'funds/AAA/history')).sort()).toEqual(['001.json', '002.json', '003.json']);
    expect(readdirSync(join(dir, 'funds/AAA')).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  test('N-PORT freshness: a report replaces published holdings only when strictly newer; nothing published accepts any report', () => {
    expect(nportIsFresh('2026-07-31', '2026-10-02', 300)).toBe(false); // the daily VCM sheet is newer than any filing
    expect(nportIsFresh('2026-07-31', '2026-07-31', 300)).toBe(false);
    expect(nportIsFresh('2026-07-31', '2026-06-30', 300)).toBe(true);
    expect(nportIsFresh('', '2026-06-30', 300)).toBe(false);
    expect(nportIsFresh('2026-07-31', null, 0)).toBe(true);
    expect(nportIsFresh('2026-07-31', null, 300)).toBe(false); // published rows without a date cannot be compared: keep them
  });
});

describe('pipeline 5', () => {
  beforeEach(usePipelineDir);

  test('a relaxed guard still keeps numeric published weights from an all-blank sheet (Q24)', async () => {
    const world = newWorld(['AAA', 'BBB']); installWorld(world);
    await runUpdate(controlsFor());
    const before = readTree(dir);
    const good = globalThis.fetch;
    globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
      const response = await good(input as RequestInfo, init);
      return String(input).includes('/AllHoldings') ? new Response((await response.text()).split('"portfolio_percentage"').join('"portfolio_pct"'), { status: 200 }) : response;
    }) as unknown as typeof fetch;
    HOLDINGS_GUARD_RELAX.AAA = ['numeric', 'sum'];
    try {
      expect(await runUpdate(controlsFor({ TICKERS: 'AAA' }))).toMatchObject({ failures: 1, updated: 0 });
    } finally {
      delete HOLDINGS_GUARD_RELAX.AAA;
    }
    expect(readTree(dir)).toEqual(before);
    expect(holdingsWeightCount(['Name', 'Weight'], [['A', '-'], ['B', '2']])).toBe(1);
  });

  test('TICKERS outside the live catalog stops the run before any fund request; a stale catalog-only row is dropped (Q27)', async () => {
    const world = newWorld(['AAA', 'BBB']); installWorld(world);
    await runUpdate(controlsFor());
    const index = indexOf(dir);
    index.funds.push({ ...rowOf(dir, 'AAA'), ticker: 'NOPE', dataFile: null });
    writeFileSync(join(dir, 'index.json'), JSON.stringify(index));
    const before = readTree(dir);
    const requests: string[] = [];
    const good = globalThis.fetch;
    globalThis.fetch = (async (input: unknown, init?: RequestInit) => { requests.push(String(input)); return good(input as RequestInfo, init); }) as unknown as typeof fetch;
    await expect(runUpdate(controlsFor({ TICKERS: 'NOPE' }))).rejects.toThrow('TICKERS: NOPE not in the VCM catalog or published feed; nothing was fetched or written');
    expect(requests.filter((url) => /search\/product\/|chart\//.test(url))).toEqual([]);
    expect(readTree(dir)).toEqual(before);
    await runUpdate(controlsFor({ TICKERS: 'AAA' }));
    expect(indexOf(dir).funds.map((row: { ticker: string }) => row.ticker)).toEqual(['AAA', 'BBB']);
  });

  test('a chart that does not join is asked once more from the last published day minus 10 days: not joined twice keeps the history and updates the fund', async () => {
    const world = newWorld(['AAA']); world.historyDays = 30; installWorld(world);
    await runUpdate(controlsFor());
    const history = () => Object.fromEntries(Object.entries(readTree(dir)).filter(([file]) => file.startsWith('/funds/AAA/history/')));
    const published = history();
    const meta = readFileSync(join(dir, 'funds', 'AAA', 'meta.json'), 'utf8');
    const last = world.end; // the last published day, close 20.29
    const day = (stamp: number) => Math.floor(stamp / DAY) * DAY;
    const chart = (stamps: number[]) => {
      const close = stamps.map((stamp) => (stamp === last ? 20.29 : stamp === last - DAY ? 20.28 : 20.5));
      return new Response(JSON.stringify({ chart: { result: [{ meta: { dataGranularity: '1d' }, timestamp: stamps, indicators: { quote: [{ close }], adjclose: [{ adjclose: close }] }, events: {} }] } }), { status: 200 });
    };
    let retry: number[] | null = null;
    const chartUrls: string[] = [];
    const good = globalThis.fetch;
    globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (!url.includes('/chart/AAA?') || url.includes('includePrePost=false')) return good(input as RequestInfo, init);
      chartUrls.push(url);
      return chart(url.includes('period1=0&') ? [last + 13 * DAY] : retry ?? [last + 13 * DAY]);
    }) as unknown as typeof fetch;
    world.navOf.AAA = '26.00';
    const warned: string[] = [];
    console.warn = (...args: unknown[]) => { warned.push(args.join(' ')); };
    try {
      // no overlap twice (Yahoo serves one bar 13 days after the last published day): the history stays byte for byte, the new NAV is published, not failed
      expect(await runUpdate(controlsFor({ TICKERS: 'AAA' }))).toMatchObject({ failures: 0, updated: 1 });
      expect(history()).toEqual(published);
      expect(readFileSync(join(dir, 'funds', 'AAA', 'meta.json'), 'utf8')).not.toBe(meta);
      expect(metaOf(dir, 'AAA').nav.value).toBe(26);
      expect(chartUrls.some((url) => url.includes(`period1=${day(last) - 10 * DAY}&`))).toBe(true); // the last published day minus 10 days
      expect(warned.filter((line) => line.startsWith('[ chart     ] AAA:'))).toHaveLength(1);
      expect(warned[warned.length - 1]).toContain('kept the published history');
      expect(process.exitCode ?? 0).toBe(0);

      // the request from 10 days before overlaps the published days: joined, the history grows
      retry = [last - DAY, last, last + 13 * DAY];
      await runUpdate(controlsFor({ TICKERS: 'AAA' }));
      expect(metaOf(dir, 'AAA').history.totalRows).toBe(31);
      expect(warned[warned.length - 1]).toContain('joined it');
      expect(process.exitCode ?? 0).toBe(0);
    } finally {
      console.warn = realConsole.warn;
    }
  });
});

// ===========================================================================
describe('network', () => {
  beforeEach(() => { httpSettings.timeoutMs = 40; httpSettings.backoffMs = 1; configureLanes(1, 0); });

  test('lane slots are reserved synchronously: one lane spaces callers by REQUEST_SLEEP, two lanes let two start together', async () => {
    const clock = fakeClock();
    configureLanes(1, 0.05);
    await Promise.all([0, 1, 2, 3].map(() => paceRequest()));
    expect(clock.waits).toEqual([50, 50, 50]);
    clock.waits.length = 0;
    configureLanes(2, 0.08);
    await Promise.all([0, 1, 2].map(() => paceRequest()));
    expect(clock.waits).toEqual([80]);
  });

  test('the timeout covers a body that never finishes and every attempt is retried', async () => {
    let calls = 0;
    globalThis.fetch = (async () => { calls++; return new Response(new ReadableStream({ start() { /* never ends */ } })); }) as unknown as typeof fetch;
    await expect(getText('https://x.test/a', 'label', {}, readConfig({ MAX_RETRIES: '2' }))).rejects.toThrow('timed out after 40 ms');
    expect(calls).toBe(3);
  });

  test('a hanging request times out too, 404 is not retried, 503 is, retries are bounded', async () => {
    globalThis.fetch = (() => new Promise<Response>(() => undefined)) as unknown as typeof fetch;
    await expect(getText('https://x.test/a', 'label', {}, readConfig({ MAX_RETRIES: '1' }))).rejects.toThrow('timed out');
    let calls = 0;
    globalThis.fetch = (async () => { calls++; return new Response('no', { status: 404 }); }) as unknown as typeof fetch;
    await expect(getText('https://x.test/a', 'label', {}, readConfig({ MAX_RETRIES: '3' }))).rejects.toThrow('HTTP 404');
    expect(calls).toBe(1);
    calls = 0;
    globalThis.fetch = (async () => (++calls < 3 ? new Response('busy', { status: 503 }) : new Response('ok'))) as unknown as typeof fetch;
    expect(await getText('https://x.test/a', 'label', {}, readConfig({ MAX_RETRIES: '3' }))).toBe('ok');
    expect(calls).toBe(3);
    calls = 0;
    globalThis.fetch = (async () => { calls++; return new Response('busy', { status: 503 }); }) as unknown as typeof fetch;
    await expect(getText('https://x.test/a', 'label', {}, readConfig({ MAX_RETRIES: '2' }))).rejects.toThrow('HTTP 503');
    expect(calls).toBe(3);
  });

  test('in-flight requests peak at 1 with CONCURRENCY=1 and at N with CONCURRENCY=N', async () => {
    const run = async (concurrency: string): Promise<number> => {
      const dir = mkdtempSync(join(tmpdir(), 'victoryshares-peak-'));
      tempDirs.push(dir);
      useApiRoot(new URL(`file://${dir}/`));
      const world = newWorld(); installWorld(world);
      console.log = console.warn = console.error = () => {};
      await runUpdate(controlsFor({ CONCURRENCY: concurrency }));
      return world.peak;
    };
    expect(await run('1')).toBe(1);
    expect(await run('3')).toBe(3);
  });

  test('HISTORY_RANGE changes the real request (explicit period1/period2 and daily bars) and the published rows', async () => {
    const now = 1_790_000_000;
    const max = new URL(yahooChartUrl('VFLO', 'max', now));
    expect([max.searchParams.get('period1'), max.searchParams.get('period2'), max.searchParams.get('interval'), max.searchParams.has('range')]).toEqual(['0', String(now + 86400), '1d', false]);
    const five = new URL(yahooChartUrl('VFLO', '5y', now));
    expect(Math.round((now - Number(five.searchParams.get('period1'))) / (365.25 * 86400))).toBe(5);
    expect(five.searchParams.has('range')).toBe(false);

    const dir = mkdtempSync(join(tmpdir(), 'victoryshares-range-'));
    tempDirs.push(dir);
    useApiRoot(new URL(`file://${dir}/`));
    const world = newWorld(['AAA']); installWorld(world);
    console.log = console.warn = console.error = () => {};
    await runUpdate(controlsFor());
    // the brand's own chart request, not the swing block's period1=0 one that follows it
    const ownChart = (): string => world.chartUrls.filter((url) => !url.includes('includePrePost=false')).at(-1) as string;
    const maxUrl = new URL(ownChart());
    expect([maxUrl.searchParams.get('period1'), maxUrl.searchParams.get('interval'), metaOf(dir, 'AAA').history.totalRows]).toEqual(['0', '1d', 800]);
    const full = readTree(dir);
    // Q25: a window keeps the older published history: a 1y run after a full run writes nothing
    await runUpdate(controlsFor({ HISTORY_RANGE: '1y' }));
    const oneYear = new URL(ownChart());
    expect(Math.round((Date.now() / 1000 - Number(oneYear.searchParams.get('period1'))) / (365.25 * DAY))).toBe(1);
    expect(metaOf(dir, 'AAA').history.totalRows).toBe(800);
    expect(readTree(dir)).toEqual(full);
    // a truncated max answer (Yahoo served 2 bars for DVAL and USFI on 2026-10-29) never shrinks the history either: one that
    // joins the published days keeps them all, one of a new day that does not join keeps the fund as published
    world.keepLast = 2;
    await runUpdate(controlsFor());
    expect(readTree(dir)).toEqual(full);
    world.keepLast = 1; world.end += 30 * DAY;
    await runUpdate(controlsFor());
    expect(metaOf(dir, 'AAA').history.totalRows).toBe(800);
    world.keepLast = undefined; world.end -= 30 * DAY;
    // a fund with nothing older published gets just the window
    const fresh = mkdtempSync(join(tmpdir(), 'victoryshares-range-'));
    tempDirs.push(fresh);
    useApiRoot(new URL(`file://${fresh}/`));
    await runUpdate(controlsFor({ HISTORY_RANGE: '1y' }));
    const rows = metaOf(fresh, 'AAA').history.totalRows;
    expect(rows).toBeGreaterThan(360);
    expect(rows).toBeLessThan(370);
  });
});
