// SPDX-FileCopyrightText: 2026 APS Conecta
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Self-test of the ticket run (../pi/ticket.workflow.js, APS-Conecta/.github#61). The script runs the way pi's
// workflow tool runs it: `export` stripped from meta, the body wrapped in an async function, in a vm context that
// holds only pi's workflow globals, with Date.now and Math.random throwing. Stub agents answer by label with canned
// results that must fit the schema each call sends. Paths: ready (green and signed), question, parked after 3
// rounds, and a failed step. Static checks: no Claude-only call, no owner identity or box path, rules.md names every
// step. No model, no network.

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const SCRIPT = new URL('../pi/ticket.workflow.js', import.meta.url)
const RULES = new URL('../rules.md', import.meta.url)
// pi-subagents' workflow API (docs/workflows.md): an agent() option outside OPTION_KEYS throws at the call.
const OPTION_KEYS = new Set(['label', 'phase', 'agentType', 'model', 'effort', 'isolation', 'gate', 'resume', 'schema'])
// The result record (spec APS-Conecta/.github#57, «Ticket run»); the driver adds tokens and the session id.
const RECORD = ['outcome', 'ticket', 'pr', 'head', 'tier', 'rounds', 'ruling', 'reason', 'question', 'tool_calls']
const OUTCOMES = ['ready', 'question', 'parked', 'limit', 'already_done']
const STEPS = ['Claim', 'Graph first', 'Resume', 'Test first', 'Static gates', 'Draft PR', 'CI', 'Review', 'Fix', 'Sign']

// Runs the script with `answer(label)` as every agent's result; returns the record and the calls made.
async function runTicket(source, args, answer) {
  const calls = []
  const ctx = vm.createContext({
    args,
    budget: { total: null, spent: () => 0, remaining: () => Infinity },
    log: () => {},
    phase: () => {},
    agent: async (prompt, opts = {}) => {
      calls.push({ prompt, opts })
      return answer(opts.label) ?? null
    },
    parallel: thunks => Promise.all(thunks.map(t => Promise.resolve().then(t).catch(() => null))),
    pipeline: () => { throw new Error('the ticket run uses no pipeline()') },
    workflow: () => { throw new Error("workflow() is the driver's wrapper's, not the ticket run's") },
  }, { codeGeneration: { strings: false, wasm: false } })
  vm.runInContext("Date.now = Math.random = () => { throw new Error('unavailable in workflow scripts') }", ctx)
  const body = source.replace(/^export const meta\b/m, 'const meta')
  const record = await vm.runInContext(`(async () => {\n${body}\n})()`, ctx)
  return { record: JSON.parse(JSON.stringify(record)), calls }
}

// The canned result fits the call's schema: every required field, of its type and enum.
function fits(value, schema, where) {
  const type = Array.isArray(value) ? 'array' : Number.isInteger(value) ? 'integer' : typeof value
  assert.equal(type, schema.type, `${where}: ${JSON.stringify(value)} is not ${schema.type}`)
  if (schema.enum) assert.ok(schema.enum.includes(value), `${where}: ${value} not in ${schema.enum}`)
  if (type === 'array') value.forEach((v, i) => fits(v, schema.items, `${where}[${i}]`))
  if (type === 'object') for (const k of schema.required) fits(value[k], schema.properties[k], `${where}.${k}`)
}

function checkCalls(calls, answer) {
  for (const { prompt, opts } of calls) {
    const extra = Object.keys(opts).filter(k => !OPTION_KEYS.has(k))
    assert.deepEqual(extra, [], `${opts.label}: options pi rejects`)
    assert.equal(opts.agentType, 'aps-worker', `${opts.label}: agentType`)
    assert.equal(opts.model, 'zai/glm-5.3', `${opts.label}: model`)
    assert.equal(opts.effort, /^(ci-wait|body)|rerun$/.test(opts.label) ? 'high' : 'max', `${opts.label}: thinking`)
    assert.ok(opts.schema, `${opts.label}: schema`)
    assert.doesNotMatch(prompt, /undefined|\[object Object\]/, `${opts.label}: an empty slot in the brief`)
    assert.match(prompt, /## Every step\n\n- Task:/, `${opts.label}: the rules are inlined`)
    const r = answer(opts.label)
    if (r) fits(r, opts.schema, opts.label)
  }
}

function checkRecord(r) {
  assert.deepEqual(Object.keys(r), RECORD)
  assert.ok(OUTCOMES.includes(r.outcome), r.outcome)
  assert.equal(typeof r.ticket, 'string')
  for (const k of ['pr', 'tool_calls']) assert.ok(r[k] === null || Number.isInteger(r[k]), k)
  for (const k of ['head', 'ruling', 'reason']) assert.ok(r[k] === null || typeof r[k] === 'string', k)
  assert.ok([null, 'full', 'light'].includes(r.tier), r.tier)
  assert.ok(Number.isInteger(r.rounds) && r.rounds >= 0 && r.rounds <= 3, `rounds ${r.rounds}`)
  if (r.question !== null) {
    assert.deepEqual(Object.keys(r.question), ['text', 'options', 'pick'])
    assert.ok(typeof r.question.text === 'string' && r.question.options.every(o => typeof o === 'string'))
  }
}

// Canned results.
const IMPL = { pr: 7, branch: 'feat/5-export', head: 'h1', tier: 'full', already_done: '', question: '', options: [],
  pick: '', preexisting_ticket: 0, blocked: '', summary: 'red test, then the fix' }
const wait = (head, green = true) => ({ head, green, pending: false, failed: green ? [] : ['Seam: FAILURE https://ci/job/9'], summary: 'waited 4 min' })
const REVIEW = { verdict: 'changes', findings: ['must-fix lib/a.js:3: off by one => compare with <='] }
const ruling = (n, head) => ({ approve: n === 0, required_changes: Array.from({ length: n }, (_, i) => `change ${i + 1}`),
  body_replacements: [], contested: false, escalate_full: false, rationale: 'dropped one nit', head })
const fixed = (before, head) => ({ head_before: before, head, summary: `fixed on ${head}`, preexisting_ticket: 0, blocked: '' })
const signed = (approve, head) => ({ approve, head, missing: approve ? [] : ['gap'], rerun_jobs: [], rationale: 'read the diff' })

export async function selfTest() {
  const source = readFileSync(SCRIPT, 'utf8')
  const rules = readFileSync(RULES, 'utf8')
  const args = {
    ticket: 'APS-Conecta/farmacia#5', kind: 'enhancement', spec: 'APS-Conecta/farmacia#1',
    repo: { mode: 'auto', merge: 'squash', lock: '/locks/farmacia-instance.lock' }, work: '/work/farmacia-5',
    identity: { name: 'Main Author', email: 'author@example.invalid' }, rules, graph: '/graph/graph.json', run: 'p1-farmacia-5',
  }
  const run = async (answers, extra = {}) => {
    const answer = label => answers[label]
    const out = await runTicket(source, { ...args, ...extra }, answer)
    checkCalls(out.calls, answer)
    checkRecord(out.record)
    return { ...out, labels: out.calls.map(c => c.opts.label), brief: l => out.calls.find(c => c.opts.label === l).prompt }
  }

  // ready: full tier, one ruled change, a red CI head fixed once, then a sign on the green head.
  const ok = await run({
    implement: IMPL, 'ci-wait implement 1': wait('h1'), 'standards r1': REVIEW, 'spec r1': REVIEW,
    'neutral r1': ruling(1, 'h1'), 'fix r1': fixed('h1', 'h2'), 'ci-wait r1 1': wait('h2', false),
    'ci-fix r1 1': fixed('h2', 'h3'), 'ci-wait r1 2': wait('h3'), 'sign r1': signed(true, 'h3'),
  })
  assert.deepEqual(ok.labels, ['implement', 'ci-wait implement 1', 'standards r1', 'spec r1', 'neutral r1', 'fix r1',
    'ci-wait r1 1', 'ci-fix r1 1', 'ci-wait r1 2', 'sign r1'])
  assert.equal(ok.record.outcome, 'ready')
  assert.deepEqual([ok.record.pr, ok.record.head, ok.record.tier, ok.record.rounds, ok.record.question, ok.record.tool_calls],
    [7, 'h3', 'full', 1, null, null])
  assert.match(ok.record.ruling, /neutral r1: 1 changes.*sign r1: approved/)
  assert.match(ok.brief('implement'), /^Skills \(read each SKILL\.md and follow it\): `graphify`, `tdd`, `ponytail` \(.*\), `pr` \(/m)
  for (const s of ['## Claim', '## Graph first', '## Test first', '## Static gates', '## Draft PR', '## Questions',
    '## Repo notes: farmacia', '/graph/graph.json', 'Main Author <author@example.invalid>']) assert.ok(ok.brief('implement').includes(s), s)
  assert.ok(ok.brief('spec r1').includes('`code-review`') && ok.brief('ci-fix r1 1').includes('`diagnosing-bugs`'))
  // The sign reads every edit since the ruling, from the fixer's base: the ruled change and the CI fix.
  assert.match(ok.brief('sign r1'), /on top of h1;[\s\S]*1\. change 1\n2\. CI fix: fixed on h3/)

  // question: an unclear ticket stops at implement, before any PR, with its options and pick.
  const q = await run({ implement: { ...IMPL, pr: 0, head: '', question: 'Which file holds the export?', options: ['a.csv', 'b.csv'], pick: 'a.csv' } })
  assert.deepEqual(q.labels, ['implement'])
  assert.deepEqual([q.record.outcome, q.record.pr, q.record.rounds], ['question', null, 0])
  assert.deepEqual(q.record.question, { text: 'Which file holds the export?', options: ['a.csv', 'b.csv'], pick: 'a.csv' })

  // parked: light tier (one reviewer); every sign finds a gap, so the third round parks.
  const answers = { implement: { ...IMPL, tier: 'light' }, 'ci-wait implement 1': wait('h1'), 'review r1': REVIEW, 'neutral r1': ruling(2, 'h1') }
  for (const r of [1, 2, 3]) Object.assign(answers, { [`fix r${r}`]: fixed(`h${r}`, `h${r + 1}`), [`ci-wait r${r} 1`]: wait(`h${r + 1}`), [`sign r${r}`]: signed(false, `h${r + 1}`) })
  const p = await run(answers, { kind: 'bug' })
  assert.deepEqual([p.record.outcome, p.record.rounds, p.record.tier, p.record.head], ['parked', 3, 'light', 'h4'])
  assert.equal(p.record.reason, 'sign gaps after 3 rounds: gap')
  assert.match(p.brief('implement'), /^Skills \(read each SKILL\.md and follow it\): `graphify`, `diagnosing-bugs`, `ponytail`/m)
  assert.match(p.brief('fix r2'), /make exactly these changes \(§ Fix\):\n1\. gap\n/)

  // A step with no result (died, missed its schema, or hit GLM's limit) parks the run and names the step.
  const d = await run({ implement: IMPL, 'standards r1': REVIEW, 'spec r1': REVIEW })
  assert.deepEqual([d.record.outcome, d.record.pr, d.record.head], ['parked', 7, 'h1'])
  assert.match(d.record.reason, /^step "ci-wait implement 1" failed/)

  // No Claude-only call or mechanic is left, and nothing replays differently (pi's determinism rule).
  assert.doesNotMatch(source, /\bDate\.now\(|new Date\(\s*\)|Math\.random\(/, 'a call pi refuses (breaks resume)')
  assert.doesNotMatch(source, /\bWorkflow\(|run_in_background|aps-tokens|Co-Authored-By|Generated with \[Claude|\b\d{5,} ?ms\b|timeout \d{5,}/,
    'a Claude-only call, trailer or millisecond timeout')
  // No owner identity or box path: no email, no home or root path, and no name of this repo's commit authors.
  assert.doesNotMatch(source, /[\w.+-]+@[\w-]+\.[a-z]{2,}|\/root\b|\/home\/|noreply/i, 'an email or a box path')
  for (const name of authors()) assert.ok(!source.includes(name), 'an author name in the script')

  // The rules text names every step and gives each its own section.
  const steps = rules.split('\n## Steps\n')[1].split('\n## ')[0]
  for (const s of STEPS) {
    assert.ok(steps.includes(`**${s}**`), `rules.md Steps names ${s}`)
    assert.match(rules, new RegExp(`^## ${s}$`, 'm'), `rules.md has a ${s} section`)
  }
}

// Names (with a space, so a bot's one-word name cannot match prose) and emails of this checkout's recent authors.
function authors() {
  try {
    const out = execFileSync('git', ['log', '-n', '50', '--format=%an%n%ae'], {
      cwd: fileURLToPath(new URL('.', import.meta.url)), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    return [...new Set(out.split('\n').filter(a => a.includes(' ') || a.includes('@')))]
  } catch { return [] }
}
