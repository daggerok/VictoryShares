#!/usr/bin/env bun
/// <reference types="bun" />
/// <reference types="node" />
/**
 * =============================================================================
 * slot-guard - one successful data run per slot, one retry on a fresh runner (shared etf-std block, scripts/slot-guard.ts)
 * =============================================================================
 *
 * Byte-identical in every repo with a computed data schedule: installed by
 * `.claude/tools/etfs/etf-std/apply-slot-guard.ts`, checked by `check-scripts.ts`, never edited in one repo.
 * Plans: `.claude/docs/plans/data-update-schedule.md` sections 4.2 and 4.3, `.claude/docs/plans/data-update-rounds.md` section 6.
 *
 * SLOTS (New York time): the repo's OWN cron lines are the truth. The guard job checks out this file and the workflow file
 * (named by GITHUB_WORKFLOW_REF, default update-data.yml) and reads its `- cron: '<m> <h> * * <days>'` lines (single minute,
 * single hour, days as a-b, a list or *, followed by `timezone: America/New_York`). A slot runs from one planned start to the
 * next one (Friday's last slot until Saturday's first start, or until Monday for a repo with 1-5 lines only). GitHub may
 * start a cron hours late: a late start serves the slot it lands in, and the next cron in that slot is a no-op.
 *
 * guard   first job of update-data.yml. An AUTOMATIC start (event `schedule`, or a dispatch whose `advanced` input
 *         carries `"starter"`, e.g. the Mac's `{"starter":"mac"}`) asks the API for the newest successful run of this
 *         workflow; when that run started inside the current slot, or less than the quiet time ago (a quarter of the smallest distance
 *         between two planned minutes of the repo, at most 60 minutes), it prints `slot already served by run <id>` and
 *         writes `run=false` (the update job is skipped, the run ends green in seconds). A manual run (no starter) and a
 *         retry (`"attempt": 2`) always run. A failed run never serves a slot, and neither does a manual run with its own
 *         inputs (a ticker, a batch size): `run-name` of the workflow puts the inputs of a manual run in brackets into its
 *         title, because the runs API does not return them. An API error, or no readable cron line, answers "not
 *         served": a doubled run is cheaper than a missed slot.
 * retry   last step of the update job of a spec with `retryWhenAllFailed` (the jina brands). It reads the updater log;
 *         when the shared `[ done ] N funds: ... F failed` line has F == N > 0, it dispatches this workflow ONCE more
 *         (`"attempt": 2` in `advanced`, the other inputs as given) with the run's own GITHUB_TOKEN: a new run gets a
 *         new runner, so normally a new IP. A run with attempt 2 never dispatches again. Both print the runner IP.
 *         `"retry_test": 1` in `advanced` acts as if every fund failed (gate B2: proves the dispatch without breaking
 *         a source); it is kept in the retry, which still stops at attempt 2.
 *
 * USAGE (in the workflow; env GITHUB_* of the runner, GH_TOKEN = github.token, DISPATCH_INPUTS = toJSON(inputs))
 *   bun ./scripts/slot-guard.ts guard
 *   bun ./scripts/slot-guard.ts retry <updater log file>
 *   bun ./scripts/slot-guard.ts slot [ISO time]          # prints the slot of now (or of the time) and the next start, for a local look
 * =============================================================================
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const SLOT_TIMEZONE = 'America/New_York';
const MINUTE = 60_000;
/** The longest quiet time after a run, in minutes. */
export const QUIET_MAX = 60;

/** Wall-clock minutes of `at` in New York, as a sortable number (minutes of Date.UTC of the local parts). */
export function wallMinutes(at: Date): number {
  const parts: Record<string, string> = {};
  new Intl.DateTimeFormat('en-US', { timeZone: SLOT_TIMEZONE, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    .formatToParts(at).forEach((p) => { parts[p.type] = p.value; });
  return Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute)) / MINUTE;
}

/** One planned start: minute of the day, and the weekdays it applies to (0 = Sunday, as getUTCDay of the wall-clock date). */
export type Planned = { minute: number; days: number[] };

function parseDays(field: string): number[] | null {
  if (field === '*') return [0, 1, 2, 3, 4, 5, 6];
  const out = new Set<number>();
  for (const part of field.split(',')) {
    const m = part.match(/^(\d)(?:-(\d))?$/);
    if (!m) return null;
    const a = Number(m[1]), b = m[2] === undefined ? a : Number(m[2]);
    if (a > 7 || b > 7 || a > b) return null;
    for (let d = a; d <= b; d++) out.add(d % 7);
  }
  return Array.from(out);
}

/** The planned starts of a workflow file: every `- cron: '<m> <h> * * <days>'` line that is followed by `timezone: America/New_York`.
 *  A line it cannot read (other shape, other timezone) is left out; the result may be empty. */
export function parseCrons(text: string): Planned[] {
  const lines = text.split('\n');
  const out: Planned[] = [];
  lines.forEach((line, i) => {
    const c = line.match(/^\s*-\s*cron:\s*['"]([^'"]+)['"]\s*(?:#.*)?$/);
    if (!c) return;
    const tz = (lines[i + 1] ?? '').match(/^\s*timezone:\s*['"]?([^'"\s#]+)/);
    if (!tz || tz[1] !== SLOT_TIMEZONE) return;
    const f = c[1].trim().split(/\s+/);
    if (f.length !== 5 || !/^\d{1,2}$/.test(f[0]) || !/^\d{1,2}$/.test(f[1]) || f[2] !== '*' || f[3] !== '*') return;
    const minute = Number(f[0]), hour = Number(f[1]), days = parseDays(f[4]);
    if (minute > 59 || hour > 23 || !days) return;
    out.push({ minute: hour * 60 + minute, days });
  });
  return out;
}

export type Slot = { start: number; next: number; label: string };

const dateOf = (day: number) => new Date(day * 1440 * MINUTE).toISOString().slice(0, 10);
const clock = (minuteOfDay: number) => `${Math.floor(minuteOfDay / 60)}:${String(minuteOfDay % 60).padStart(2, '0')}`;
/** `2026-12-10 12:19` of a wall-clock minute number. */
export const wallLabel = (wall: number) => `${dateOf(Math.floor(wall / 1440))} ${clock(wall % 1440)}`;

/** The slot `now` belongs to: from the latest planned start at or before it until the next one (New York wall clock). */
export function slotOf(now: Date, planned: Planned[]): Slot {
  const wall = wallMinutes(now);
  const day = Math.floor(wall / 1440);
  const starts = (d: number) => planned.filter((p) => p.days.includes(new Date(d * 1440 * MINUTE).getUTCDay())).map((p) => d * 1440 + p.minute).sort((a, b) => a - b);
  let start: number | null = null, next: number | null = null;
  for (let back = 0; back <= 8 && start === null; back++) start = starts(day - back).filter((t) => t <= wall).pop() ?? null;
  for (let fwd = 0; fwd <= 8 && next === null; fwd++) next = starts(day + fwd).find((t) => t > wall) ?? null;
  if (start === null || next === null) throw new Error(`no planned start within 8 days around ${now.toISOString()}`);
  return { start, next, label: wallLabel(start) };
}

/** Quiet time in minutes: a quarter of the smallest distance between two planned minutes of the day, at most QUIET_MAX. */
export function quietMinutes(planned: Planned[]): number {
  const m = Array.from(new Set(planned.map((p) => p.minute))).sort((a, b) => a - b);
  let gap = Infinity;
  for (let i = 1; i < m.length; i++) gap = Math.min(gap, m[i] - m[i - 1]);
  return Math.min(QUIET_MAX, Math.floor(gap / 4));
}

/** True when a successful run that started at `lastSuccess` lies inside the slot of `now`, or started less than the quiet time ago. */
export function served(lastSuccess: Date | null, now: Date, planned: Planned[]): boolean {
  if (lastSuccess === null || Number.isNaN(lastSuccess.getTime())) return false;
  return wallMinutes(lastSuccess) >= slotOf(now, planned).start || now.getTime() - lastSuccess.getTime() < quietMinutes(planned) * MINUTE;
}

export type RunOptions = { starter: string; attempt: number; retryTest: boolean; inputs: Record<string, string>; advanced: Record<string, unknown> };

/** Run options out of `toJSON(inputs)`: `starter`, `attempt` and `retry_test` live in the `advanced` JSON (every brand
 *  already has 24 individual inputs + advanced, GitHub's limit of 25). Bad JSON counts as no options. */
export function runOptions(dispatchInputs: string | undefined): RunOptions {
  let inputs: Record<string, string> = {};
  try { inputs = JSON.parse(dispatchInputs || '{}') || {}; } catch { inputs = {}; }
  let advanced: Record<string, unknown> = {};
  try { const a = JSON.parse(inputs.advanced || '{}'); if (a && typeof a === 'object' && !Array.isArray(a)) advanced = a; } catch { advanced = {}; }
  const attempt = Number(advanced.attempt ?? 1);
  return {
    starter: typeof advanced.starter === 'string' ? advanced.starter.trim() : '',
    attempt: Number.isInteger(attempt) && attempt > 1 ? attempt : 1,
    retryTest: ['1', 'true', 'yes'].includes(String(advanced.retry_test ?? '').toLowerCase()),
    inputs,
    advanced,
  };
}

export type GuardDecision = { check: boolean; why: string };

/** Whether a start is automatic (the slot is asked) or always runs. */
export function guardDecision(event: string, options: RunOptions): GuardDecision {
  if (options.attempt > 1) return { check: false, why: `retry attempt ${options.attempt}: always runs` };
  if (event === 'schedule') return { check: true, why: 'scheduled start' };
  if (event === 'workflow_dispatch' && options.starter) return { check: true, why: `automatic start by ${options.starter}` };
  return { check: false, why: `manual ${event || 'start'}: always runs` };
}

/** Counts of the shared `[ done ] N funds: a updated, ..., f failed in Ts` line (etf-std output-block); null without it. */
export function doneCounts(log: string): { funds: number; failed: number } | null {
  const lines = log.split('\n').filter((l) => /\[ done\s+\] \d+ funds?: /.test(l));
  if (!lines.length) return null;
  const m = lines[lines.length - 1].match(/\[ done\s+\] (\d+) funds?: (.*) in [\d.]+s/);
  if (!m) return null;
  const failed = m[2].match(/(\d+) failed/);
  return { funds: Number(m[1]), failed: failed ? Number(failed[1]) : 0 };
}

export function allFailed(log: string): boolean {
  const c = doneCounts(log);
  return c !== null && c.funds > 0 && c.failed === c.funds;
}

/** `gh workflow run` arguments of the one retry: the given inputs, advanced with attempt 2. */
export function retryArgs(workflow: string, ref: string, options: RunOptions): string[] {
  const args = ['workflow', 'run', workflow, '--ref', ref];
  Object.keys(options.inputs).sort().forEach((k) => {
    const v = options.inputs[k];
    if (k !== 'advanced' && v !== null && v !== undefined && String(v) !== '') args.push('-f', `${k}=${v}`);
  });
  args.push('-f', `advanced=${JSON.stringify({ ...options.advanced, attempt: 2 })}`);
  return args;
}

function workflowFile(env: NodeJS.ProcessEnv): string {
  const m = (env.GITHUB_WORKFLOW_REF ?? '').match(/\/([^/@]+\.ya?ml)@/);
  return m ? m[1] : 'update-data.yml';
}

/** The text of this repo's workflow file (the repo root is the parent of scripts/), or null when it cannot be read. */
export function readWorkflow(env: NodeJS.ProcessEnv = process.env): string | null {
  const file = join(__dirname, '..', '.github', 'workflows', workflowFile(env));
  try { return existsSync(file) ? readFileSync(file, 'utf8') : null; } catch { return null; }
}

async function runnerIp(): Promise<string> {
  try {
    const r = await fetch('https://checkip.amazonaws.com', { signal: AbortSignal.timeout(5000) });
    return r.ok ? (await r.text()).trim() : `unknown (HTTP ${r.status})`;
  } catch (e) { return `unknown (${e instanceof Error ? e.message : String(e)})`; }
}

type LastRun = { id: number; startedAt: Date } | null;

/** Whether a run took every fund, by its title (`Update AAM ETF data [<all inputs>]` of a manual run, no brackets otherwise):
 *  only blank inputs and an `advanced` JSON with nothing but run options (starter, attempt, retry_test) make a full run. */
export function fullRun(title: string | null | undefined): boolean {
  const inputs = /\[([\s\S]*)\]\s*$/.exec(title ?? '')?.[1].trim();
  if (!inputs) return true;
  try {
    const advanced: unknown = JSON.parse(inputs);
    return !!advanced && typeof advanced === 'object' && !Array.isArray(advanced) && Object.keys(advanced).every((k) => ['starter', 'attempt', 'retry_test'].includes(k));
  } catch { return false; }
}

async function lastSuccessfulRun(env: NodeJS.ProcessEnv): Promise<LastRun> {
  const api = env.GITHUB_API_URL || 'https://api.github.com';
  const branch = env.GITHUB_REF_NAME ? `&branch=${encodeURIComponent(env.GITHUB_REF_NAME)}` : '';
  const url = `${api}/repos/${env.GITHUB_REPOSITORY}/actions/workflows/${workflowFile(env)}/runs?status=success&per_page=30&exclude_pull_requests=true${branch}`;
  const r = await fetch(url, { headers: { Authorization: `Bearer ${env.GH_TOKEN || env.GITHUB_TOKEN || ''}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' }, signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`HTTP ${r.status} from the runs API`);
  const runs: { id: number; display_title?: string; run_started_at?: string; created_at: string }[] = (await r.json()).workflow_runs ?? [];
  const run = runs.find((x) => fullRun(x.display_title));
  return run ? { id: run.id, startedAt: new Date(run.run_started_at || run.created_at) } : null;
}

function output(env: NodeJS.ProcessEnv, line: string): void {
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `${line}\n`);
}

export async function guard(env: NodeJS.ProcessEnv = process.env, now = new Date(), last: (env: NodeJS.ProcessEnv) => Promise<LastRun> = lastSuccessfulRun, workflow: (env: NodeJS.ProcessEnv) => string | null = readWorkflow): Promise<boolean> {
  const decision = guardDecision(env.GITHUB_EVENT_NAME ?? '', runOptions(env.DISPATCH_INPUTS));
  let run = true;
  let planned: Planned[] = [];
  try { planned = parseCrons(workflow(env) ?? ''); } catch { planned = []; }
  let label = '(no planned start)';
  if (planned.length) label = slotOf(now, planned).label;
  if (!decision.check) console.log(`slot ${label}: ${decision.why}`);
  else if (!planned.length) console.log(`slot ${label}: no readable cron line in the workflow file, ${decision.why} runs`);
  else {
    try {
      const prev = await last(env);
      if (prev && served(prev.startedAt, now, planned)) { run = false; console.log(`slot ${label}: slot already served by run ${prev.id} (started ${prev.startedAt.toISOString()}), ${decision.why} ends here`); }
      else console.log(`slot ${label}: not served yet${prev ? ` (last successful run ${prev.id} started ${prev.startedAt.toISOString()})` : ''}, ${decision.why} runs`);
    } catch (e) {
      console.log(`slot ${label}: cannot read the last successful run (${e instanceof Error ? e.message : String(e)}), ${decision.why} runs`);
    }
  }
  output(env, `run=${run}`);
  return run;
}

export async function retry(logFile: string, env: NodeJS.ProcessEnv = process.env, dispatch: (args: string[]) => number = ghRun): Promise<boolean> {
  const options = runOptions(env.DISPATCH_INPUTS);
  const log = logFile && existsSync(logFile) ? readFileSync(logFile, 'utf8') : '';
  const counts = doneCounts(log);
  const seen = counts ? `${counts.failed} of ${counts.funds} funds failed` : 'no [ done ] line in the updater log';
  if (options.attempt > 1) { console.log(`retry: attempt ${options.attempt} on runner ip ${await runnerIp()} (${seen}), never retried again`); return false; }
  const why = allFailed(log) ? `every fund failed (${seen})` : options.retryTest ? `retry_test set (${seen})` : '';
  if (!why) { console.log(`retry: not needed, ${seen}`); return false; }
  const args = retryArgs(workflowFile(env), env.GITHUB_REF_NAME || 'main', options);
  console.log(`retry: ${why} on runner ip ${await runnerIp()}: dispatching attempt 2 on a fresh runner`);
  const status = dispatch(args);
  if (status !== 0) { console.error(`retry: gh workflow run failed (exit ${status})`); process.exitCode = 1; return false; }
  console.log('retry: attempt 2 dispatched');
  return true;
}

function ghRun(args: string[]): number {
  const r = spawnSync('gh', args, { stdio: 'inherit' });
  return r.status ?? 1;
}

async function main(): Promise<void> {
  const [cmd, arg] = process.argv.slice(2);
  if (cmd === 'guard') await guard();
  else if (cmd === 'retry') await retry(arg ?? '');
  else if (cmd === 'slot') {
    const planned = parseCrons(readWorkflow() ?? '');
    if (!planned.length) { console.error('slot: no readable cron line in the workflow file'); process.exitCode = 1; return; }
    const s = slotOf(arg ? new Date(arg) : new Date(), planned);
    console.log(`${s.label} (since ${clock(s.start % 1440)} New York), next start ${wallLabel(s.next)}, quiet time ${quietMinutes(planned)} min`);
  }
  else { console.error('usage: bun ./scripts/slot-guard.ts guard | retry <log> | slot [ISO time]'); process.exitCode = 2; }
}

if (require.main === module) main().catch((err: unknown) => { console.error(`slot-guard: ${err instanceof Error ? err.message : String(err)}`); process.exitCode = 1; });
