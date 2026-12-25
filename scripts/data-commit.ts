#!/usr/bin/env bun
/// <reference types="bun" />
/// <reference types="node" />
/**
 * =============================================================================
 * data-commit - the one way a data run commits (shared etf-std block, installed as scripts/data-commit.ts)
 * =============================================================================
 *
 * Byte-identical in every repo that commits data (ETF brands, gex, fundamentals): installed by
 * `.claude/tools/etfs/etf-std/apply-data-commit.ts`, checked by `check-scripts.ts`, never edited in one repo.
 * Plan: `.claude/docs/plans/data-update-schedule.md` sections 6 and 7. Grown from gex `scripts/data-squash.ts`.
 *
 * ONE CALL DOES, IN THIS ORDER
 *   0. in GitHub Actions only: a ticker the owner published from TradingView in the last 60 minutes (its stamp in
 *      <feed>/tradingview.json, written by `update-data.sh --tradingview --publish`) goes back to HEAD: funds/<T>/ and its
 *      entries in index.json, ranges.json and candles.json. After a rejected push the same is done from the new tip
 *   1. no-op check: every changed JSON file under the given paths is compared with HEAD in canonical form (parsed, our
 *      clock fields removed at any depth, object keys sorted). A file that differs only in our clock is put back
 *      (`git checkout HEAD -- <file>`), so its old stamp stays. Other files (csv, zip, txt) compare by bytes.
 *      Nothing left -> prints `no data change`, exits 0, commits nothing
 *   2. commit: `chore(data): update data` (the same subject in every repo; `--skip-ci` puts `[skip ci]` in the body)
 *   3. squash: when SQUASH_AFTER (default 10) or more `chore(data):` commits sit one after another at the tip of the
 *      remote branch, they become ONE commit `chore(data): update data (squash of N)` with the same tree and the new
 *      commit goes on top. Only when the local HEAD was the remote tip; pushed with --force-with-lease on the tip seen.
 *      A commit that is not a data commit ends the row and is never rewritten
 *   4. push; a refused push (main moved) drops the squash (nothing is rewritten), rebases the data commit onto the new
 *      tip (fresh data wins a conflict) and retries, 4 attempts in all. Only commits that were never on the remote are
 *      replayed: after a squash by another run the old data commits are gone from main, replaying them would bring the old
 *      data (in a shallow clone the old code too) back
 *   5. after every rebase the merged files are checked again: a JSON file both sides changed must still parse, and the
 *      `recheck` of the caller (scores-core: the check of the whole repo) must pass. Else nothing is pushed, exit 1
 *
 * A local commit that was never on the remote and is not a `chore(data):` commit stops the run before the commit: the push
 * would publish it without a pull request (`--no-push` still commits).
 *
 * Our clock fields (not data): generatedAt, catalogReadAt, savedAt, any key matching
 * ^(generated|fetched|saved|checked|read|built)At$ or ending in ReadAt, plus `--volatile a,b`. Issuer and market dates
 * (asOf, asOfDate, performanceAsOf, Date, exDate, ...) ARE data: a new asOf with the same numbers is committed.
 *
 * USAGE (works from any folder: the repo is the one this script lives in; paths are relative to its root)
 *   bun ./scripts/data-commit.ts api/<slug> [more paths]
 *   DRY_RUN=1 bun ./scripts/data-commit.ts api/<slug>      # prints the decisions, changes and pushes nothing
 *   options: --skip-ci  (body [skip ci])  --no-push  (commit only, never squash)  --volatile a,b  --final
 *
 * TUNABLES (env; in CI from the repository variables of the same names)
 *   SQUASH_AFTER   default 10   data commits at the tip that start a squash; 0 = never squash
 *   FINAL          default off  true = squash a row of 2 or more (gex after the market close); same as --final
 *   SQUASH_BRANCH  default GITHUB_REF_NAME, else main; the checked-out branch must be this one
 *   SQUASH_REMOTE  default origin
 *   DRY_RUN        default 0
 * In GitHub Actions with GITHUB_TOKEN set, the token is handed to git only for the remote calls (never stored).
 * =============================================================================
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';

/** Subjects of the data commits (the data workflows and the local runner write only these). */
export const DATA_SUBJECT_PREFIX = 'chore(data):';
export const DATA_MESSAGE = 'chore(data): update data';
export const SKIP_CI = '[skip ci]';
/** Our own clock, named; the pattern below catches the rest. */
export const VOLATILE_KEYS: readonly string[] = ['generatedAt', 'catalogReadAt', 'savedAt'];
const VOLATILE_PATTERN = /^(generated|fetched|saved|checked|read|built)At$|ReadAt$/;

export function isVolatileKey(key: string, extra: readonly string[] = []): boolean {
  return VOLATILE_KEYS.includes(key) || extra.includes(key) || VOLATILE_PATTERN.test(key);
}

/** Parsed JSON without our clock fields (any depth) and with sorted object keys, serialized. */
export function canonicalJson(value: unknown, extra: readonly string[] = []): string {
  const strip = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(strip);
    if (v === null || typeof v !== 'object') return v;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(v as Record<string, unknown>).sort()) if (!isVolatileKey(key, extra)) out[key] = strip((v as Record<string, unknown>)[key]);
    return out;
  };
  return JSON.stringify(strip(value));
}

/** True when the two versions of a file carry the same data: canonical JSON for *.json that parses, else the bytes. */
export function sameData(path: string, before: Uint8Array, after: Uint8Array, extra: readonly string[] = []): boolean {
  if (Buffer.compare(Buffer.from(before), Buffer.from(after)) === 0) return true;
  if (!path.toLowerCase().endsWith('.json')) return false;
  try {
    const text = (b: Uint8Array) => Buffer.from(b).toString('utf8');
    return canonicalJson(JSON.parse(text(before)), extra) === canonicalJson(JSON.parse(text(after)), extra);
  } catch {
    return false;
  }
}

export function isDataSubject(subject: string): boolean {
  return subject.trimStart().startsWith(DATA_SUBJECT_PREFIX);
}

/** How many data commits sit one after another at the tip (`subjects` newest first). */
export function tipRun(subjects: readonly string[]): number {
  let n = 0;
  while (n < subjects.length && isDataSubject(subjects[n])) n++;
  return n;
}

export interface SquashRule {
  /** data commits at the tip */
  run: number;
  /** SQUASH_AFTER, 0 = off */
  after: number;
  /** gex: a run after the market close squashes a row of 2 or more */
  final: boolean;
}

export function squashDecision(r: SquashRule): { squash: boolean; why: string } {
  if (r.after <= 0) return { squash: false, why: 'SQUASH_AFTER=0, squashing is off' };
  if (r.run < 2) return { squash: false, why: `${r.run} data commit(s) at the tip, nothing to squash` };
  if (r.run >= r.after) return { squash: true, why: `${r.run} data commits at the tip, the limit is ${r.after}` };
  if (r.final) return { squash: true, why: `final run of the day, ${r.run} data commits at the tip` };
  return { squash: false, why: `${r.run} data commits at the tip, below the limit of ${r.after}` };
}

/** SQUASH_AFTER: a whole number >= 0; blank = 10. Anything else is an error, never a silent default. */
export function parseSquashAfter(raw: string | undefined): number {
  const text = (raw ?? '').trim();
  if (text === '') return 10;
  if (!/^\d+$/.test(text)) throw new Error(`SQUASH_AFTER must be a whole number >= 0 (0 = off), got '${raw}'`);
  return Number(text);
}

export function isOn(raw: string | undefined): boolean {
  return ['1', 'true', 'yes', 'on'].includes((raw ?? '').trim().toLowerCase());
}

/** git commit arguments of the message: the subject, then `[skip ci]` as the body when asked. */
export function messageArgs(subject: string, skipCi: boolean): string[] {
  return skipCi ? ['-m', subject, '-m', SKIP_CI] : ['-m', subject];
}

export function squashSubject(count: number): string {
  return `${DATA_MESSAGE} (squash of ${count})`;
}

/** Commits fetched to look for the row: enough for the limit and for a row that grew past it while squashes failed. */
export function scanDepth(after: number): number {
  return Math.max(after * 3, 200);
}

/** `<feed>/tradingview.json` `{version: 1, tickers: {SCHD: <ISO time>}}`: published from TradingView on the owner's machine */
export const HOLD_FILE = 'tradingview.json';
export const HOLD_MS = 60 * 60_000;
/** A clock a little ahead on the other machine is fine, a stamp far in the future is not a hold. */
const CLOCK_SKEW_MS = 5 * 60_000;

/** The tickers whose stamp at `ref` is younger than HOLD_MS; anything unreadable is none, the run then keeps its own data. */
export function heldTickers(cwd: string, ref: string, feed: string, now: Date = new Date()): string[] {
  const shown = git(cwd, ['show', `${ref}:${feed}/${HOLD_FILE}`]);
  if (!shown.ok) return [];
  try {
    const stamps = (JSON.parse(shown.out) as { tickers?: Record<string, unknown> }).tickers || {};
    return Object.keys(stamps).filter((t) => {
      const age = now.getTime() - Date.parse(String(stamps[t]));
      return /^[A-Z0-9][A-Z0-9.-]*$/.test(t) && age >= -CLOCK_SKEW_MS && age < HOLD_MS;
    });
  } catch {
    return [];
  }
}

/** `doc` written the way `like` is: indented JSON, or one top-level key per line with one symbol per line (ranges, candles). */
function feedText(like: string, doc: Record<string, unknown>): string {
  const end = like.endsWith('\n') ? '\n' : '';
  if (!/^\{\n"/.test(like)) {
    const indent = /^\{\n( +|\t+)"/.exec(like);
    return JSON.stringify(doc, null, indent ? indent[1] : undefined) + end;
  }
  const lines = Object.keys(doc).map((key) => {
    const value = doc[key];
    if (key !== 'ranges' && key !== 'candles') return `${JSON.stringify(key)}: ${JSON.stringify(value)}`;
    const map = value as Record<string, unknown>;
    const entries = Object.keys(map).map((t) => `${JSON.stringify(t)}: ${JSON.stringify(map[t])}`);
    return entries.length ? `${JSON.stringify(key)}: {\n${entries.join(',\n')}\n}` : `${JSON.stringify(key)}: {}`;
  });
  return `{\n${lines.join(',\n')}\n}${end}`;
}

/**
 * Takes the held tickers of one feed back from `ref`: funds/<T>/ and their entries in index.json, ranges.json and
 * candles.json; every other ticker keeps what the run wrote. Returns how many tickers `ref` had.
 */
export function keepHeld(feed: string, held: string[], cwd: string = join(__dirname, '..'), ref = 'HEAD'): number {
  if (!held.length || !existsSync(join(cwd, feed, 'funds'))) return 0;
  const before = (name: string): Record<string, unknown> | null => {
    const shown = git(cwd, ['show', `${ref}:${feed}/${name}`]);
    return shown.ok ? JSON.parse(shown.out) as Record<string, unknown> : null;
  };
  const rewrite = (name: string, edit: (doc: Record<string, any>, old: Record<string, any>) => void) => {
    const file = join(cwd, feed, name);
    const old = before(name);
    if (!old || !existsSync(file)) return;
    const text = readFileSync(file, 'utf8');
    const doc = JSON.parse(text) as Record<string, unknown>;
    const was = JSON.stringify(doc);
    edit(doc, old);
    if (JSON.stringify(doc) !== was) writeFileSync(file, feedText(text, doc));
  };
  const kept = held.filter((t) => git(cwd, ['ls-tree', ref, '--', `${feed}/funds/${t}`]).out !== '');
  for (const ticker of kept) {
    rmSync(join(cwd, feed, 'funds', ticker), { recursive: true, force: true });
    must(cwd, ['checkout', '-q', ref, '--', `${feed}/funds/${ticker}`]);
  }
  rewrite('index.json', (doc, old) => {
    for (const ticker of kept) {
      const row = (old.funds || []).find((r: { ticker?: string }) => r.ticker === ticker);
      if (!row || !Array.isArray(doc.funds)) continue;
      const at = doc.funds.findIndex((r: { ticker?: string }) => r.ticker === ticker);
      if (at < 0) doc.funds.splice(old.funds.indexOf(row), 0, row);
      else doc.funds[at] = row;
    }
  });
  for (const name of ['ranges', 'candles']) {
    rewrite(`${name}.json`, (doc, old) => {
      for (const ticker of kept) {
        if (old[name] && old[name][ticker] !== undefined && doc[name]) doc[name][ticker] = old[name][ticker];
      }
    });
  }
  // the stamps themselves: an updater that cleans its feed folder must not drop them
  if (git(cwd, ['cat-file', '-e', `${ref}:${feed}/${HOLD_FILE}`]).ok) must(cwd, ['checkout', '-q', ref, '--', `${feed}/${HOLD_FILE}`]);
  return kept.length;
}

/** keepHeld of every named feed, by the stamps at `ref`. */
function holdFeeds(o: DataCommitOptions, feeds: string[], ref: string): number {
  let count = 0;
  for (const feed of feeds.map((p) => p.replace(/\/+$/, ''))) {
    const held = heldTickers(o.cwd, ref, feed);
    const n = keepHeld(feed, held, o.cwd, ref);
    if (n) o.log(`held: ${n} ticker(s) of ${feed} published from TradingView under 60 minutes ago, kept: ${held.join(', ')}`);
    count += n;
  }
  return count;
}

export interface DataCommitOptions {
  /** GitHub Actions: leave the tickers of <feed>/tradingview.json alone while their stamp is young */
  hold?: boolean;
  /** repo root */
  cwd: string;
  /** pathspecs relative to the repo root */
  paths: string[];
  volatile: string[];
  after: number;
  final: boolean;
  branch: string;
  remote: string;
  dryRun: boolean;
  push: boolean;
  skipCi: boolean;
  log: (line: string) => void;
  /** the errors of the data as they are on disk; asked again after every rebase, any error = nothing is pushed */
  recheck?: () => string[];
  /** tests only: runs right before every push, attempt 1 to 4 (lets a test move the remote between the look and the push) */
  beforePush?: (attempt: number) => void;
}

export interface DataCommitResult {
  /** no-change: nothing committed; dry-run: decisions printed only; committed: local only (--no-push); pushed */
  state: 'no-change' | 'dry-run' | 'committed' | 'pushed';
  /** files that differed only in our clock and were put back */
  putBack: string[];
  /** files committed (or that would be, in a dry run) */
  changed: string[];
  squashed: boolean;
  squashCount: number;
  squashWhy: string;
  commit?: string;
}

type Run = { ok: boolean; out: string; err: string; bytes: Buffer };

function git(cwd: string, args: string[], remote = false): Run {
  const r = spawnSync('git', [...(remote ? authArgs() : []), ...args], { cwd, maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'pipe'] });
  const bytes = r.stdout ?? Buffer.alloc(0);
  return { ok: r.status === 0, out: bytes.toString('utf8').trim(), err: (r.stderr ?? Buffer.alloc(0)).toString('utf8').trim(), bytes };
}

function must(cwd: string, args: string[], remote = false): string {
  const r = git(cwd, args, remote);
  if (!r.ok) throw new Error(`git ${args.join(' ')} failed: ${r.err || r.out}`);
  return r.out;
}

/** GitHub Actions: the token goes to git through a one-call credential helper, never into a URL, file or config. */
function authArgs(): string[] {
  if (process.env.GITHUB_ACTIONS !== 'true' || !(process.env.GITHUB_TOKEN ?? '').trim()) return [];
  return ['-c', 'credential.helper=', '-c', 'credential.helper=!f() { if test "$1" = get; then printf "username=x-access-token\\npassword=%s\\n" "$GITHUB_TOKEN"; fi; }; f'];
}

const nulList = (text: string): string[] => text.split('\0').filter(Boolean);
const short = (sha: string) => sha.slice(0, 8);

/**
 * The commits of HEAD that were never on the remote branch, newest first: not reachable from the remote-tracking ref nor from
 * any earlier tip of it (its reflog), so a pushed data commit that a squash took off the branch is not one of them.
 */
export function neverPushed(cwd: string, trackingRef: string): { hash: string; subject: string }[] {
  if (!git(cwd, ['rev-parse', '-q', '--verify', trackingRef]).ok) throw new Error(`${trackingRef} is missing, cannot tell what was pushed: run git fetch first`);
  const seen = git(cwd, ['reflog', 'show', '-n', '500', '--format=%H', trackingRef]);
  const known = seen.ok ? seen.out.split('\n') : [];
  // git clone writes no reflog entry, so the tip it cloned is only the "old" side of the first entry: read from the log file
  const file = resolve(cwd, must(cwd, ['rev-parse', '--git-path', `logs/${trackingRef}`]));
  if (existsSync(file)) known.push(readFileSync(file, 'utf8').slice(0, 40));
  const tips = known.filter((h, i) => /^[0-9a-f]{40}$/.test(h) && !/^0+$/.test(h) && known.indexOf(h) === i);
  const lines = must(cwd, ['log', '--topo-order', '--ignore-missing', '--format=%H %s', 'HEAD', '--not', trackingRef, ...tips]).split('\n').filter(Boolean);
  return lines.map((l) => ({ hash: l.slice(0, l.indexOf(' ')), subject: l.slice(l.indexOf(' ') + 1) }));
}

/** JSON files changed on both sides of a rebase (`base`..`onto` and `onto`..HEAD) that no longer parse after the line merge. */
function brokenJson(cwd: string, base: string, onto: string): string[] {
  const names = (from: string, to: string) => nulList(git(cwd, ['diff', '--name-only', '-z', '--no-renames', from, to]).bytes.toString('utf8'));
  const theirs = new Set(names(base, onto));
  return names(onto, 'HEAD').filter((file) => {
    if (!theirs.has(file) || !file.toLowerCase().endsWith('.json') || !existsSync(join(cwd, file))) return false;
    try {
      JSON.parse(readFileSync(join(cwd, file), 'utf8'));
      return false;
    } catch {
      return true;
    }
  }).map((file) => `${file} is not valid JSON`);
}

/** Look at the row of data commits at the remote tip: squash or not, and on which base. */
function lookAtTip(o: DataCommitOptions, head: string): { squash: boolean; why: string; run: number; tip?: string; base?: string } {
  const decisionOff = squashDecision({ run: 0, after: o.after, final: o.final });
  if (o.after <= 0) return { squash: false, why: decisionOff.why, run: 0 };
  if (!o.push) return { squash: false, why: '--no-push, squashing needs a push', run: 0 };
  const listed = git(o.cwd, ['ls-remote', o.remote, `refs/heads/${o.branch}`], true);
  if (!listed.ok) return { squash: false, why: `could not read ${o.remote}/${o.branch} (${listed.err.split('\n')[0]}), the next run squashes`, run: 0 };
  const remoteTip = listed.out.split(/\s+/)[0] ?? '';
  if (remoteTip !== head) return { squash: false, why: `${o.remote}/${o.branch} is at ${short(remoteTip)}, local HEAD ${short(head)}: no squash in this run`, run: 0 };
  // HEAD is the remote tip, so its history is local: a full clone (the owner's) needs no fetch. A CI clone is shallow:
  // deepen it just enough to see the row and the commit below it. Never --filter: a partial clone breaks the next fetch
  // (git 2.56 pack-objects BUG), and that fetch is needed when the push is refused
  const tip = head;
  let depth = scanDepth(o.after);
  if (must(o.cwd, ['rev-parse', '--is-shallow-repository']) === 'true') {
    const want = o.after + 2;
    const have = Number(must(o.cwd, ['rev-list', '--first-parent', '--count', 'HEAD']));
    if (have < want) {
      const deepened = git(o.cwd, ['fetch', '-q', `--deepen=${want - have}`, o.remote, `+refs/heads/${o.branch}:refs/remotes/${o.remote}/${o.branch}`], true);
      if (!deepened.ok) return { squash: false, why: `could not fetch the last ${want} commits (${deepened.err.split('\n')[0]}), the next run squashes`, run: 0 };
    }
    depth = want;
  }
  // "<hash> <subject>" lines, newest first, first parent only (main has no merge commits)
  const lines = must(o.cwd, ['log', '--first-parent', `-n${depth}`, '--format=%H %s', tip]).split('\n').filter(Boolean);
  const hashes = lines.map((l) => l.slice(0, l.indexOf(' ')));
  let run = tipRun(lines.map((l) => l.slice(l.indexOf(' ') + 1)));
  // the commit below the row must be known: a row that reaches the end of what was fetched keeps its oldest commit
  if (run >= lines.length) run = lines.length - 1;
  const d = squashDecision({ run, after: o.after, final: o.final });
  return d.squash ? { squash: true, why: d.why, run, tip, base: hashes[run] } : { squash: false, why: d.why, run };
}

export function dataCommit(o: DataCommitOptions): DataCommitResult {
  if (!o.paths.length) throw new Error('name the data paths to commit, e.g. api/<slug>');
  const named = o.paths.map((p) => {
    const rel = isAbsolute(p) ? relative(o.cwd, p) : p;
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new Error(`${p} is outside the repo ${o.cwd}`);
    return rel;
  });
  // each path once; a path that neither exists nor is tracked is left out (git add and commit fail on a pathspec that matches nothing)
  const paths = named.filter((p, i) => named.indexOf(p) === i && (existsSync(join(o.cwd, p)) || git(o.cwd, ['ls-files', '--', p]).out !== ''));
  if (!paths.length) {
    o.log(`no data change (none of ${named.join(' ')} exists)`);
    return { state: 'no-change', putBack: [], changed: [], squashed: false, squashCount: 0, squashWhy: 'no commit, no squash' };
  }
  const current = must(o.cwd, ['branch', '--show-current']);
  if (current !== o.branch) throw new Error(`the checkout is on '${current || 'detached HEAD'}', not ${o.branch}: refusing to commit data there`);
  const head = must(o.cwd, ['rev-parse', 'HEAD']);

  if (o.hold && !o.dryRun) holdFeeds(o, paths, head);

  // 1. no-op check: tracked files that differ from HEAD only in our clock go back to HEAD
  const modified = nulList(git(o.cwd, ['diff', '--name-only', '-z', '--no-renames', '--diff-filter=M', 'HEAD', '--', ...paths]).bytes.toString('utf8'));
  const others = nulList(git(o.cwd, ['diff', '--name-only', '-z', '--no-renames', '--diff-filter=ADT', 'HEAD', '--', ...paths]).bytes.toString('utf8'));
  const untracked = nulList(git(o.cwd, ['ls-files', '-z', '--others', '--exclude-standard', '--', ...paths]).bytes.toString('utf8'));
  const putBack: string[] = [];
  const changed: string[] = [...others, ...untracked];
  for (const file of modified) {
    const before = git(o.cwd, ['cat-file', 'blob', `HEAD:${file}`]);
    const full = join(o.cwd, file);
    if (before.ok && existsSync(full) && sameData(file, before.bytes, readFileSync(full), o.volatile)) putBack.push(file);
    else changed.push(file);
  }
  changed.sort();
  if (putBack.length) {
    const sample = putBack.slice(0, 5).join(', ') + (putBack.length > 5 ? `, ... ${putBack.length - 5} more` : '');
    o.log(`no-op: ${putBack.length} file(s) differ only in our clock fields${o.dryRun ? ', would be put back' : ', put back'}: ${sample}`);
    if (!o.dryRun) for (let i = 0; i < putBack.length; i += 200) must(o.cwd, ['checkout', '-q', 'HEAD', '--', ...putBack.slice(i, i + 200)]);
  }
  const nothing: DataCommitResult = { state: 'no-change', putBack, changed, squashed: false, squashCount: 0, squashWhy: 'no commit, no squash' };
  if (!changed.length) {
    o.log('no data change');
    return nothing;
  }
  o.log(`data change: ${changed.length} file(s) in ${paths.join(' ')}`);

  // what a refused push replays: the commits after `base`, none of them was ever on the remote. Read before anything is fetched
  const tracking = `refs/remotes/${o.remote}/${o.branch}`;
  let base = head;
  if (o.push) {
    const local = neverPushed(o.cwd, tracking);
    const code = local.filter((c) => !isDataSubject(c.subject));
    if (code.length) {
      throw new Error(`${o.branch} has ${code.length} local commit(s) that are not data commits, the push would publish them without a pull request: `
        + `${code.slice(0, 3).map((c) => `${short(c.hash)} ${c.subject}`).join(', ')}. Nothing committed: move them to a branch first`);
    }
    if (local.length) base = must(o.cwd, ['rev-parse', `${local[local.length - 1].hash}^`]);
  }

  // 2 and 3: the squash decision is taken on the remote tip as it was BEFORE our commit
  const look = lookAtTip(o, head);
  o.log(`squash: ${look.squash ? `yes, ${look.why}` : `no, ${look.why}`}`);
  if (o.dryRun) {
    o.log('dry run: nothing written, committed or pushed');
    return { ...nothing, state: 'dry-run', squashCount: look.run, squashWhy: look.why };
  }
  must(o.cwd, ['add', '-A', '--', ...paths]);
  const commitRun = git(o.cwd, ['commit', '-q', ...messageArgs(DATA_MESSAGE, o.skipCi), '--', ...paths]);
  if (!commitRun.ok) throw new Error(`git commit failed: ${commitRun.err || commitRun.out}`);
  const own = must(o.cwd, ['rev-parse', 'HEAD']);
  o.log(`committed ${short(own)} ${DATA_MESSAGE}`);
  if (!o.push) return { state: 'committed', putBack, changed, squashed: false, squashCount: 0, squashWhy: look.why, commit: own };

  let squashed = false;
  if (look.squash && look.tip && look.base) {
    // the row becomes one commit with the tip's tree on the commit below the row, our commit goes on top with its own tree
    const squash = must(o.cwd, ['commit-tree', `${look.tip}^{tree}`, '-p', look.base, ...messageArgs(squashSubject(look.run), o.skipCi)]);
    const top = must(o.cwd, ['commit-tree', `${own}^{tree}`, '-p', squash, ...messageArgs(DATA_MESSAGE, o.skipCi)]);
    must(o.cwd, ['reset', '-q', '--soft', top]);
    squashed = true;
    o.log(`squash: ${look.run} data commits ${short(look.tip)}..${short(look.base)} are now ${short(squash)} ${squashSubject(look.run)}`);
  }
  for (let attempt = 1; attempt <= 4; attempt++) {
    o.beforePush?.(attempt);
    const args = squashed
      ? ['push', '-q', `--force-with-lease=refs/heads/${o.branch}:${look.tip}`, o.remote, `HEAD:refs/heads/${o.branch}`]
      : ['push', '-q', o.remote, `HEAD:refs/heads/${o.branch}`];
    const pushed = git(o.cwd, args, true);
    if (pushed.ok) {
      const commit = must(o.cwd, ['rev-parse', 'HEAD']);
      must(o.cwd, ['update-ref', tracking, commit]);
      o.log(`pushed ${short(commit)} to ${o.remote}/${o.branch}${squashed ? ' (with the squash, --force-with-lease)' : ''}`);
      return { state: 'pushed', putBack, changed, squashed, squashCount: squashed ? look.run : 0, squashWhy: look.why, commit };
    }
    if (squashed) {
      // the branch moved after the look: nothing is rewritten, the plain data commit goes on top of the new tip
      must(o.cwd, ['reset', '-q', '--soft', own]);
      squashed = false;
      o.log(`squash: push refused (${pushed.err.split('\n')[0]}), ${o.remote}/${o.branch} moved: nothing rewritten, the next run squashes`);
    } else {
      o.log(`push rejected: rebasing onto ${o.remote}/${o.branch} (attempt ${attempt})`);
    }
    const fetched = git(o.cwd, ['fetch', '-q', o.remote, `+refs/heads/${o.branch}:${tracking}`], true);
    if (!fetched.ok) throw new Error(`git fetch failed: ${fetched.err}`);
    const onto = must(o.cwd, ['rev-parse', tracking]);
    const before = must(o.cwd, ['rev-parse', 'HEAD']);
    // only our own commits (base..HEAD) are replayed, never the ones a squash took off the branch. Fresh data wins a conflict
    // (-X theirs = the commit being replayed); other dirty files are stashed around the rebase
    const rebased = git(o.cwd, ['rebase', '-q', '--autostash', '-X', 'theirs', '--onto', onto, base]);
    if (!rebased.ok) {
      git(o.cwd, ['rebase', '--abort']);
      throw new Error(`rebase onto ${o.remote}/${o.branch} failed, the data commit stays local: ${rebased.err.split('\n')[0]}`);
    }
    // two runs were merged line by line: what was checked before the commit is not what would be pushed now
    const errors = [...brokenJson(o.cwd, base, onto), ...(o.recheck?.() ?? [])];
    if (errors.length) {
      git(o.cwd, ['reset', '-q', '--keep', before]);
      throw new Error(`the data merged with ${o.remote}/${o.branch} fail the check (${errors.length} error(s): ${errors.slice(0, 3).join('; ')}): nothing pushed, the data commit stays local, run the update again`);
    }
    base = onto;
    // the owner published while this run was working: the tickers held on the new tip stay as they are there
    if (o.hold && holdFeeds(o, paths, onto)) {
      must(o.cwd, ['add', '-A', '--', ...paths]);
      if (git(o.cwd, ['diff', '--cached', '--quiet', onto]).ok) {
        must(o.cwd, ['reset', '-q', '--keep', onto]);
        o.log('no data change');
        return nothing;
      }
      must(o.cwd, ['commit', '-q', '--amend', '--no-edit']);
    }
  }
  throw new Error('push failed 4 times, the data commit stays local');
}

/** argv after the script: paths and options. */
export function parseArgs(argv: readonly string[], env: Record<string, string | undefined>): Omit<DataCommitOptions, 'cwd' | 'log'> {
  const paths: string[] = [];
  const volatile: string[] = [];
  let skipCi = false, push = true, final = isOn(env.FINAL);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--skip-ci') skipCi = true;
    else if (a === '--no-push') push = false;
    else if (a === '--final') final = true;
    else if (a === '--volatile') volatile.push(...(argv[++i] ?? '').split(',').map((k) => k.trim()).filter(Boolean));
    else if (a.startsWith('--volatile=')) volatile.push(...a.slice(11).split(',').map((k) => k.trim()).filter(Boolean));
    else if (a.startsWith('-')) throw new Error(`unknown option ${a}`);
    else paths.push(a);
  }
  return {
    paths, volatile, skipCi, push, final,
    ...((env.GITHUB_ACTIONS ?? '').trim() ? { hold: true } : {}),
    after: parseSquashAfter(env.SQUASH_AFTER),
    branch: (env.SQUASH_BRANCH || env.GITHUB_REF_NAME || 'main').trim(),
    remote: (env.SQUASH_REMOTE || 'origin').trim(),
    dryRun: isOn(env.DRY_RUN),
  };
}

if (require.main === module) {
  try {
    // the repo this script belongs to, whatever folder it is started from
    dataCommit({ ...parseArgs(process.argv.slice(2), process.env), cwd: join(__dirname, '..'), log: (line) => console.log(line) });
  } catch (e) {
    console.error(`data-commit: ${(e as Error).message}`);
    process.exit(1);
  }
}
