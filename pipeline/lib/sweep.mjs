// SPDX-FileCopyrightText: 2026 APS Conecta
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The sweep (APS-Conecta/.github#64, spec #57): GLM re-checks the old ready tickets against today's code before the
// first wave; Claude decides each one (the run skill's Sweep section). Nothing here writes to GitHub or to a repo.
//
//   sweep [repo | ticket ...] [--batch N] [--before YYYY-MM-DD] [--plan]
//     Lists the open ready-for-agent tickets created before the cutoff (default today, UTC), narrowed as `queue`
//     narrows. Specs and repos in skip mode or outside repos.json are left out, as the queue leaves them out; blocked
//     tickets and drafts repos are swept. Splits them into batches of N (default 10), by repo and number. --plan prints
//     {batches, skipped} and starts nothing. Otherwise it clones each repo's default branch from the org mirror into
//     $APS_PIPELINE_WORK/sweep/<repo> (a local clone: hard links, no network), then starts one pi run of
//     pi/sweep.workflow.js per batch through the driver, at most laneCap at a time. A run checks its tickets one at a
//     time, so the sweep's GLM load fits the lanes. Each run's driver ticket is the tracking issue #17, since a batch
//     has no one ticket. It waits for the runs (a stale one is stopped; after a GLM limit no batch starts) and prints
//     {runs, left, skipped}; left lists the tickets of the batches it did not start.
//   sweep-report [--markdown] <run> ...
//     The ended runs' records as one table, JSON {records, counts, tokens, toolCalls, runs}; with --markdown, the body
//     of the one #17 comment. Every briefed ticket gets one record, the last when a later run swept it again. A record
//     that fails validate, or that its run never returned (a crash, a limit, a stop), turns needs_triage with a note
//     that says why.
//
// Record: {ticket, verdict: valid | done | outdated | needs_triage, evidence, touches, note}. evidence: entries
// `<sha>:<path>:<line>[-<line>]` or PR or commit URLs, separated by spaces; required unless needs_triage. touches: the
// proposed Touches line (queue.mjs's format), required for valid, else "". note: why; required for needs_triage.
//
// Env: APS_ORG_MIRROR (default ~/aps-conecta), the org mirror: one clone per live repo on its default branch, kept
// fetched; APS_GRAPH (default ~/aps-graph/graphify-out/graph.json), the org graph the agents ask first, left out when
// missing; and the driver's APS_PIPELINE_WORK and APS_PIPELINE_RUNS.

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import vm from 'node:vm'
import { output, start, status, stop, work } from './driver.mjs'
import { gh as realGh, loadTable, readyTickets, unworkable } from './queue.mjs'

const TRACKING = 'APS-Conecta/.github#17'
const BATCH = 10
const POLL_MS = 30e3
const WORKFLOW = new URL('../pi/sweep.workflow.js', import.meta.url)
const QUEUE_FIXTURE = new URL('../../tests/pipeline/queue/issues.json', import.meta.url)
const RUNS_FIXTURE = new URL('../../tests/pipeline/sweep/runs.json', import.meta.url)

export const VERDICTS = ['valid', 'done', 'outdated', 'needs_triage']
const str = v => typeof v === 'string'
const FIELDS = {
  ticket: v => str(v) && /^[\w.-]+\/[\w.-]+#\d+$/.test(v),
  verdict: v => VERDICTS.includes(v),
  evidence: str,
  touches: str,
  note: str,
}
const PROOF = /^([0-9a-f]{7,40}:[^:\s]+:\d+(-\d+)?|https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(pull\/\d+|commit\/[0-9a-f]{7,40}))$/

// Checks one sweep record (record.mjs's style): one error that lists every problem; returns the record.
export function validate(record) {
  const r = record ?? {}
  const problems = Object.keys(FIELDS).filter(k => !FIELDS[k](r[k])).map(k => `${k}: ${JSON.stringify(r[k])}`)
  const proofs = str(r.evidence) ? r.evidence.split(/[\s,;]+/).filter(Boolean) : []
  if (['valid', 'done', 'outdated'].includes(r.verdict) && !(proofs.length && proofs.every(p => PROOF.test(p))))
    problems.push(`${r.verdict} needs evidence: sha:path:line or a PR or commit URL`)
  if (r.verdict === 'valid' && !/^Touches:\s*\S/.test(r.touches)) problems.push('valid needs a Touches line')
  if (r.verdict === 'needs_triage' && !r.note?.trim()) problems.push('needs_triage needs a note')
  if (problems.length) throw new Error(`invalid sweep record: ${problems.join('; ')}`)
  return record
}

// The tickets to sweep, in batches of `batch` by repo and number, and the ready tickets left out, with the reason.
export async function planSweep({ gh = realGh, table, narrow = [], before, batch }) {
  const skipped = [], tickets = []
  for (const t of await readyTickets(gh, narrow)) {
    const reason = unworkable(t, table) ?? (t.created < before ? null : `created on or after ${before}`)
    if (reason) skipped.push({ ticket: t.ref, reason }); else tickets.push(t)
  }
  const list = tickets.sort((a, b) => a.repo.localeCompare(b.repo) || a.number - b.number)
    .map(t => ({ ticket: t.ref, repo: t.repo, title: t.title }))
  const batches = []
  for (let i = 0; i < list.length; i += batch) batches.push(list.slice(i, i + batch))
  return { batches, skipped }
}

// Starts the batches (io.start: one run each, its id back), at most `cap` live at a time, and waits for them. A stale
// run is stopped; after a run ends limited (GLM's limit) no batch starts. Returns the run ids and the unstarted tickets.
export async function drive(batches, cap, io) {
  const runs = [], live = []
  let next = 0, limited = false
  for (;;) {
    while (!limited && next < batches.length && live.length < cap) {
      const id = io.start(batches[next++])
      runs.push(id)
      live.push(id)
    }
    if (!live.length) break
    await io.pause()
    for (const id of [...live]) {
      const s = io.status(id)
      if (s === 'stale') io.stop(id)
      else if (s !== 'running') { live.splice(live.indexOf(id), 1); limited ||= s === 'limited' }
    }
  }
  return { runs, left: batches.slice(next).flat().map(t => t.ticket) }
}

// The sweep's table from its runs' output ({run, brief, value, failure, tokens, toolCalls}): one record per briefed
// ticket, the last when runs swept it again. A record that fails validate, or that a run never returned, turns
// needs_triage with a note that says why.
export function report(runs) {
  const triage = (ticket, note) => ({ ticket, verdict: 'needs_triage', evidence: '', touches: '', note })
  const all = runs.flatMap(o => o.brief.tickets.map(({ ticket }) => {
    const r = (Array.isArray(o.value) ? o.value : []).find(x => x?.ticket === ticket)
    if (!r) return triage(ticket, `sweep run failed: ${o.run} (${o.failure?.outcome ?? 'no record'})`)
    try { return validate(r) } catch (e) { return triage(ticket, e.message) }
  }))
  const records = [...new Map(all.map(r => [r.ticket, r])).values()]
  const counts = Object.fromEntries(VERDICTS.map(v => [v, records.filter(r => r.verdict === v).length]))
  const sum = f => runs.reduce((n, o) => n + f(o), 0)
  const tokens = Object.fromEntries(['input', 'output', 'cacheRead', 'cacheWrite'].map(k => [k, sum(o => o.tokens[k])]))
  return { records, counts, tokens, toolCalls: sum(o => o.toolCalls),
    runs: runs.map(({ run, brief, failure, tokens, toolCalls }) => ({ run, tickets: brief.tickets.length, failure, tokens, toolCalls })) }
}

// The report as the one #17 comment's body.
export function markdown({ records, counts, tokens, toolCalls, runs }) {
  const cell = s => String(s).replace(/\s+/g, ' ').replaceAll('|', '\\|')
  return [`Pipeline sweep: ${records.length} tickets · ${VERDICTS.map(v => `${counts[v]} ${v.replace('_', ' ')}`).join(', ')}`,
    `GLM ${tokens.input} in / ${tokens.output} out tokens, ${toolCalls} tool calls`,
    `Runs: ${runs.map(r => r.run + (r.failure ? ` (${r.failure.outcome}: ${cell(r.failure.reason)})` : '')).join('; ')}`,
    '', '| Ticket | Verdict | Evidence | Touches line · note |', '| --- | --- | --- | --- |',
    ...records.map(r => `| ${r.ticket} | ${r.verdict} | ${cell(r.evidence)} | ${cell([r.touches, r.note].filter(Boolean).join(' · '))} |`),
  ].join('\n') + '\n'
}

// Each ended sweep run's output (the driver's), as report() reads it.
export const gather = ids => ids.map(run => {
  const o = output(run, v => { if (!Array.isArray(v)) throw new Error('a sweep RESULT is a list of records'); return v })
  return { run, ...o, brief: JSON.parse(o.brief) }
})

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim()

// The repo's default branch, read-only, cloned from the org mirror; kept and refreshed from one sweep to the next.
function checkout(root, repo) {
  const dir = join(root, repo), mirror = process.env.APS_ORG_MIRROR || join(homedir(), 'aps-conecta')
  if (!existsSync(dir)) git('clone', '-q', '--no-checkout', join(mirror, repo), dir)
  git('-C', dir, 'fetch', '-q', 'origin')
  git('-C', dir, 'checkout', '-q', '--force', '--detach', 'origin/HEAD')
  return { checkout: dir, sha: git('-C', dir, 'rev-parse', 'HEAD') }
}

function options(args) {
  const o = { narrow: [], batch: BATCH, before: new Date().toISOString().slice(0, 10), plan: false }
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--batch') o.batch = Number(args[++i])
    else if (args[i] === '--before') o.before = args[++i]
    else if (args[i] === '--plan') o.plan = true
    else o.narrow.push(args[i])
  }
  return Number.isInteger(o.batch) && o.batch > 0 && /^\d{4}-\d{2}-\d{2}$/.test(o.before) ? o : null
}

const usage = use => { console.error(`usage: aps-pipeline.mjs ${use}`); return 2 }
export const commands = {
  async sweep(args) {
    const o = options(args)
    if (!o) return usage('sweep [repo | ticket ...] [--batch N] [--before YYYY-MM-DD] [--plan]')
    const table = await loadTable()
    const plan = await planSweep({ table, ...o })
    if (o.plan) { console.log(JSON.stringify(plan, null, 2)); return 0 }
    const root = join(work(), 'sweep')
    mkdirSync(root, { recursive: true })
    const repos = Object.fromEntries([...new Set(plan.batches.flat().map(t => t.repo))].map(r => [r, checkout(root, r)]))
    const org = process.env.APS_GRAPH || join(homedir(), 'aps-graph', 'graphify-out', 'graph.json')
    const graph = existsSync(org) ? org : null
    let n = 0
    const run = batch => {
      const file = join(root, `batch-${++n}.json`)
      writeFileSync(file, JSON.stringify({ graph, tickets: batch.map(t => ({ ...t, ...repos[t.repo] })) }, null, 1))
      const id = start(TRACKING, file, 'sweep.workflow.js')
      console.error(`sweep: ${id} checks ${batch.map(t => t.ticket).join(', ')}`)
      return id
    }
    const pause = () => new Promise(r => setTimeout(r, POLL_MS))
    const done = await drive(plan.batches, table.laneCap, { start: run, status, stop, pause })
    console.log(JSON.stringify({ ...done, skipped: plan.skipped }, null, 2))
    return 0
  },
  async 'sweep-report'(args) {
    const ids = args.filter(a => a !== '--markdown')
    if (!ids.length) return usage('sweep-report [--markdown] <run> ...')
    const rep = report(gather(ids))
    process.stdout.write(args.includes('--markdown') ? markdown(rep) : JSON.stringify(rep, null, 2) + '\n')
    return 0
  },
}

export async function selfTest() {
  const fx = JSON.parse(await readFile(QUEUE_FIXTURE, 'utf8'))
  const gh = async path => { if (path === 'search/issues') return [{ items: fx.search }]; throw new Error(`unexpected gh call: ${path}`) }
  const table = await loadTable()
  const refs = b => b.map(t => t.ticket.replace('APS-Conecta/', ''))

  // Listing: ready tickets created before the cutoff; specs, skip-mode repos and repos outside the table are out.
  // Blocked tickets and drafts repos are swept. Batches of --batch tickets, by repo, then number.
  const plan = await planSweep({ gh, table, before: '2026-11-01', batch: 5 })
  assert.deepEqual(plan.batches.map(refs), [
    ['aps-common#11', 'aps-common#12', 'aps-common#14', 'buscador-documental#30', 'buscador-documental#31'],
    ['documentation#50', 'farmacia#2', 'farmacia#3', 'farmacia#5', 'farmacia#6'],
    ['farmacia#10', 'farmacia#13']])
  assert.deepEqual(Object.fromEntries(plan.skipped.map(s => [s.ticket.replace('APS-Conecta/', ''), s.reason])), {
    'farmacia#1': 'spec', 'documentation#51': 'spec', 'territorio#20': 'repo mode skip', 'pwm#1': 'repo not in repos.json',
    'farmacia#4': 'created on or after 2026-11-01' })
  assert.deepEqual(plan.batches[0][0], { ticket: 'APS-Conecta/aps-common#11', repo: 'aps-common', title: 'refactor: tidy fold helpers' })

  // A repo or ticket list narrows it, as it narrows the queue.
  const docs = await planSweep({ gh, table, narrow: ['documentation'], before: '2026-12-16', batch: 5 })
  assert.deepEqual([docs.batches.map(refs), docs.skipped], [[['documentation#50']], [{ ticket: 'APS-Conecta/documentation#51', reason: 'spec' }]])

  // Record schema: evidence is sha:path:line or a PR/commit URL; valid needs a Touches line; needs_triage, a note.
  const valid = { ticket: 'APS-Conecta/aps-common#26', verdict: 'valid', evidence: '0822bc2:lib/fold.js:12-14 0822bc2:README.md:3',
    touches: 'Touches: lib/fold.js, tests/fold.test.js', note: 'fold() still keeps the BOM.' }
  validate(valid)
  validate({ ...valid, verdict: 'done', touches: '', evidence: 'https://github.com/APS-Conecta/aps-common/pull/31' })
  validate({ ...valid, verdict: 'outdated', touches: '', evidence: 'https://github.com/APS-Conecta/aps-common/commit/0822bc269edd' })
  validate({ ticket: valid.ticket, verdict: 'needs_triage', evidence: '', touches: '', note: 'Two designs, no pick.' })
  const bad = (record, want) => assert.throws(() => validate(record), want)
  bad({ ...valid, verdict: 'maybe', ticket: 'aps-common#26' }, /^Error: invalid sweep record: ticket: "aps-common#26"; verdict: "maybe"$/)
  bad({ ...valid, note: undefined }, /note: undefined/)
  bad({ ...valid, verdict: 'done', evidence: 'see lib/fold.js' }, /done needs evidence: sha:path:line or a PR or commit URL/)
  bad({ ...valid, verdict: 'outdated', evidence: '' }, /outdated needs evidence/)
  bad({ ...valid, touches: 'lib/fold.js' }, /valid needs a Touches line/)
  bad({ ...valid, verdict: 'needs_triage', note: ' ' }, /needs_triage needs a note/)

  // Report: one record per briefed ticket; an invalid record and a failed run's tickets turn needs_triage.
  const runs = Object.entries(JSON.parse(await readFile(RUNS_FIXTURE, 'utf8'))).map(([run, o]) => ({ run, ...o }))
  const rep = report(runs)
  const fixtureValue = runs[0].value
  assert.deepEqual(rep.records, [fixtureValue[0], fixtureValue[1],
    { ticket: 'APS-Conecta/aps-common#14', verdict: 'needs_triage', evidence: '', touches: '',
      note: 'invalid sweep record: outdated needs evidence: sha:path:line or a PR or commit URL' },
    fixtureValue[3],
    { ticket: 'APS-Conecta/farmacia#2', verdict: 'needs_triage', evidence: '', touches: '', note: 'sweep run failed: github-17-20261216120001-bbbb (limit)' },
    { ticket: 'APS-Conecta/farmacia#3', verdict: 'needs_triage', evidence: '', touches: '', note: 'sweep run failed: github-17-20261216120001-bbbb (limit)' }])
  assert.deepEqual([rep.counts, rep.tokens, rep.toolCalls], [{ valid: 1, done: 1, outdated: 0, needs_triage: 4 },
    { input: 31000, output: 4100, cacheRead: 1000, cacheWrite: 0 }, 53])
  assert.deepEqual(rep.runs.map(r => [r.run, r.tickets, r.failure]), [['github-17-20261216120000-aaaa', 4, null],
    ['github-17-20261216120001-bbbb', 2, runs[1].failure]])
  assert.equal(markdown(rep), `Pipeline sweep: 6 tickets · 1 valid, 1 done, 0 outdated, 4 needs triage
GLM 31000 in / 4100 out tokens, 53 tool calls
Runs: github-17-20261216120000-aaaa; github-17-20261216120001-bbbb (limit: GLM limit: 429: {"code":"1308","message":"Usage limit reached for 5 hour. Your limit will reset at 2026-12-16 18:00:00"})

| Ticket | Verdict | Evidence | Touches line · note |
| --- | --- | --- | --- |
| APS-Conecta/aps-common#11 | valid | 0822bc2:lib/fold.js:12-14 | Touches: lib/fold.js, tests/fold.test.js · fold() still keeps the \\| BOM. |
| APS-Conecta/aps-common#12 | done | https://github.com/APS-Conecta/aps-common/pull/31 | slug() folds ñ since PR #31. |
| APS-Conecta/aps-common#14 | needs_triage |  | invalid sweep record: outdated needs evidence: sha:path:line or a PR or commit URL |
| APS-Conecta/documentation#50 | needs_triage |  | sweep agent failed |
| APS-Conecta/farmacia#2 | needs_triage |  | sweep run failed: github-17-20261216120001-bbbb (limit) |
| APS-Conecta/farmacia#3 | needs_triage |  | sweep run failed: github-17-20261216120001-bbbb (limit) |
`)

  // A ticket swept again (a later run) keeps its last record, in its first place.
  const again = { ticket: 'APS-Conecta/farmacia#2', verdict: 'done', evidence: 'https://github.com/APS-Conecta/farmacia/pull/9', touches: '', note: 'Shipped.' }
  const rerun = report([...runs, { run: 'github-17-20261216180500-dddd', brief: { tickets: [{ ticket: again.ticket }] }, value: [again],
    failure: null, tokens: { input: 5, output: 1, cacheRead: 0, cacheWrite: 0 }, toolCalls: 2 }])
  assert.deepEqual([rerun.records.length, rerun.records[4], rerun.counts.done, rerun.toolCalls], [6, again, 2, 55])

  // Runs: at most laneCap live; a stale run is stopped; after a GLM limit no batch starts, and `left` lists its tickets.
  const script = [{ r1: 'running', r2: 'stale' }, { r1: 'ended', r2: 'ended' }, { r3: 'limited', r4: 'running' }, { r4: 'ended' }]
  const live = new Set(), stopped = []
  let poll = 0, most = 0
  const batches = [1, 2, 3, 4, 5].map(n => [{ ticket: `APS-Conecta/farmacia#${n}` }])
  const io = {
    start: b => { const id = `r${b[0].ticket.split('#')[1]}`; live.add(id); most = Math.max(most, live.size); return id },
    status: id => { const s = script[poll - 1][id]; if (s !== 'running' && s !== 'stale') live.delete(id); return s },
    stop: id => stopped.push(id),
    pause: async () => { poll++ },
  }
  assert.deepEqual(await drive(batches, 2, io), { runs: ['r1', 'r2', 'r3', 'r4'], left: ['APS-Conecta/farmacia#5'] })
  assert.deepEqual([most, stopped, poll], [2, ['r2'], 4])

  // The sweep run, as pi's workflow tool runs it (meta's export stripped, the body in an async function): one aps-worker
  // agent per ticket, one at a time; an agent with no result gives needs_triage, "sweep agent failed".
  const calls = [], answer = { verdict: 'valid', evidence: '0822bc2:lib/fold.js:12', touches: 'Touches: lib/fold.js', note: 'Still missing.' }
  const ctx = vm.createContext({ log: () => {}, phase: () => {},
    args: { ticket: TRACKING, run: 'github-17-x', brief: JSON.stringify({ graph: '/graph/graph.json', tickets: runs[0].brief.tickets.slice(0, 2) }) },
    agent: async (prompt, opts) => { calls.push({ prompt, opts }); return calls.length === 1 ? answer : null } })
  const source = (await readFile(WORKFLOW, 'utf8')).replace(/^export const meta\b/m, 'const meta')
  const swept = JSON.parse(JSON.stringify(await vm.runInContext(`(async () => {\n${source}\n})()`, ctx)))
  assert.deepEqual(swept, [{ ticket: 'APS-Conecta/aps-common#11', ...answer },
    { ticket: 'APS-Conecta/aps-common#12', verdict: 'needs_triage', evidence: '', touches: '', note: 'sweep agent failed' }])
  swept.forEach(validate)
  const { schema, ...opts } = JSON.parse(JSON.stringify(calls[0].opts))
  assert.deepEqual([opts, schema.required, schema.properties.verdict.enum], [{ label: 'sweep aps-common#11', phase: 'Sweep',
    agentType: 'aps-worker', model: 'zai/glm-5.3', effort: 'high' }, ['verdict', 'evidence', 'touches', 'note'], VERDICTS])
  for (const want of ['gh issue view 12 -R APS-Conecta/aps-common --comments', '/work/sweep/aps-common, a clone of the repo\'s default '
    + 'branch at 0822bc269edd28613d469e7528b8f90f3cad2907', 'graphify query "<question>" --graph /graph/graph.json', '`0822bc2:<path>:<line>`'])
    assert.ok(calls[1].prompt.includes(want), `the sweep brief names ${want}`)

  // sweep-report reads an ended run's RESULT and brief through the driver.
  const tmp = mkdtempSync(join(tmpdir(), 'aps-sweep-')), saved = process.env.APS_PIPELINE_RUNS
  process.env.APS_PIPELINE_RUNS = tmp
  try {
    const id = 'github-17-20261216130000-cccc', d = join(tmp, id), record = fixtureValue[1]
    mkdirSync(join(d, 'sessions'), { recursive: true })
    writeFileSync(join(d, 'run.json'), JSON.stringify({ run: id, ticket: TRACKING }))
    writeFileSync(join(d, 'brief.md'), JSON.stringify({ graph: null, tickets: [runs[0].brief.tickets[1]] }))
    const progress = [{ type: 'workflow_agent', index: 0, label: 'sweep aps-common#12', agentType: 'aps-worker', toolCalls: 7 },
      { type: 'workflow_log', message: `RESULT ${JSON.stringify([record])}` }]
    writeFileSync(join(d, 'events.jsonl'), [{ type: 'entry_appended', entry: { customType: 'subagents:workflow', data: { status: 'completed', progress } } },
      { type: 'driver_exit', code: 0 }].map(e => JSON.stringify(e) + '\n').join(''))
    const read = report(gather([id]))
    assert.deepEqual([read.records, read.runs[0].failure, read.toolCalls], [[record], null, 7])
  } finally {
    if (saved === undefined) delete process.env.APS_PIPELINE_RUNS; else process.env.APS_PIPELINE_RUNS = saved
    rmSync(tmp, { recursive: true, force: true })
  }
}
