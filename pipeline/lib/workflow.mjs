// SPDX-FileCopyrightText: 2026 APS Conecta
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Self-test of the ticket run (../pi/ticket.workflow.js, APS-Conecta/.github#61). The script runs the way pi's
// workflow tool runs it: `export` stripped from meta, the body wrapped in an async function, in a vm context that
// holds only pi's workflow globals, with Date.now and Math.random throwing. Stub agents answer by label with canned
// results that must fit the schema each call sends, and every record passes ./record.mjs's check of the workflow's
// part. Paths: ready (green and signed), question, parked after 3 rounds, a resume on a ruling file, a failed step and
// a bad brief. Static checks: no Claude-only call, no owner identity or box path, rules.md names every step. No
// model, no network.

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { AGENT } from './driver.mjs'
import { validate } from './record.mjs'

const SCRIPT = new URL('../pi/ticket.workflow.js', import.meta.url)
const RULES = new URL('../rules.md', import.meta.url)
// pi-subagents' workflow API (docs/workflows.md): an agent() option outside OPTION_KEYS throws at the call.
const OPTION_KEYS = new Set(['label', 'phase', 'agentType', 'model', 'effort', 'isolation', 'gate', 'resume', 'schema'])
// The workflow's part of the result record (./record.mjs); the driver adds tokens, toolCalls and session.
const RECORD = ['outcome', 'ticket', 'pr', 'sha', 'tier', 'rounds', 'ruling', 'reason', 'question']
// A model no script names: the workflow takes the model from the driver's input.
const MODEL = 'zai/model-under-test'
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

function checkCalls(calls, answer, brief) {
  for (const { prompt, opts } of calls) {
    const extra = Object.keys(opts).filter(k => !OPTION_KEYS.has(k))
    assert.deepEqual(extra, [], `${opts.label}: options pi rejects`)
    // Every agent is the driver's: aps-worker, the model the driver passes, max thinking (spec APS-Conecta/.github#57).
    assert.deepEqual([opts.agentType, opts.model, opts.effort], ['aps-worker', MODEL, 'max'], `${opts.label}: agent`)
    assert.ok(opts.schema, `${opts.label}: schema`)
    assert.doesNotMatch(prompt, /undefined|\[object Object\]/, `${opts.label}: an empty slot in the brief`)
    assert.match(prompt, /## Every step\n\n- Task:/, `${opts.label}: the rules are inlined`)
    assert.ok(prompt.includes(`## Your brief (from the coordinator; binding)\n\n${brief}`), `${opts.label}: the brief`)
    const r = answer(opts.label)
    if (r) fits(r, opts.schema, opts.label)
  }
}

// Canned results; h(k) is a head sha.
const h = k => String(k).repeat(40)
const IMPL = { clone: '/work/farmacia-5', pr: 7, branch: 'feat/5-export', head: h(1), tier: 'full', ruling_file: '',
  already_done: '', question: '', options: [], pick: '', preexisting_ticket: 0, blocked: '', summary: 'red test, then the fix' }
const wait = (head, green = true) => ({ head, green, pending: false, failed: green ? [] : ['Seam: FAILURE https://ci/job/9'], summary: 'waited 4 min' })
const REVIEW = { verdict: 'changes', findings: ['must-fix lib/a.js:3: off by one => compare with <='] }
const ruling = (n, head) => ({ approve: n === 0, required_changes: Array.from({ length: n }, (_, i) => `change ${i + 1}`),
  body_replacements: [], contested: false, escalate_full: false, rationale: 'dropped one nit', head })
const fixed = (before, head) => ({ head_before: before, head, summary: `fixed on ${head}`, preexisting_ticket: 0, blocked: '' })
const signed = (approve, head) => ({ approve, head, missing: approve ? [] : ['gap'], rerun_jobs: [], rationale: 'read the diff' })

export async function selfTest() {
  const source = readFileSync(SCRIPT, 'utf8')
  const rules = readFileSync(RULES, 'utf8')
  // The driver's input (lib/driver.mjs): the brief is the coordinator's, as rules.md § Brief lists it.
  const brief = 'Kind: enhancement; spec APS-Conecta/farmacia#1. Mode auto, merge squash, lock /work/locks/farmacia-instance.lock.\n'
    + 'Clone: /work/farmacia-5. Graph: /graph/graph.json.'
  const args = { ticket: 'APS-Conecta/farmacia#5', owner: 'APS-Conecta', repo: 'farmacia', number: 5, brief, run: 'farmacia-5-p1',
    rules, agent: { ...AGENT, model: MODEL } }
  const run = async (answers, extra = {}) => {
    const answer = label => answers[label]
    const out = await runTicket(source, { ...args, ...extra }, answer)
    checkCalls(out.calls, answer, brief)
    assert.deepEqual(Object.keys(out.record), RECORD)
    validate(out.record, { workflow: true })
    return { ...out, labels: out.calls.map(c => c.opts.label), brief: l => out.calls.find(c => c.opts.label === l).prompt }
  }

  // ready: full tier, one ruled change, a red CI head fixed once, then a sign on the green head.
  const ok = await run({
    implement: IMPL, 'ci-wait implement 1': wait(h(1)), 'standards r1': REVIEW, 'spec r1': REVIEW,
    'neutral r1': ruling(1, h(1)), 'fix r1': fixed(h(1), h(2)), 'ci-wait r1 1': wait(h(2), false),
    'ci-fix r1 1': fixed(h(2), h(3)), 'ci-wait r1 2': wait(h(3)), 'sign r1': signed(true, h(3)),
  })
  assert.deepEqual(ok.labels, ['implement', 'ci-wait implement 1', 'standards r1', 'spec r1', 'neutral r1', 'fix r1',
    'ci-wait r1 1', 'ci-fix r1 1', 'ci-wait r1 2', 'sign r1'])
  assert.equal(ok.record.outcome, 'ready')
  assert.deepEqual([ok.record.pr, ok.record.sha, ok.record.tier, ok.record.rounds, ok.record.reason, ok.record.question],
    [7, h(3), 'full', 1, null, null])
  assert.match(ok.record.ruling, /neutral r1: 1 changes.*sign r1: approved/)
  assert.match(ok.brief('implement'), /^Skills \(read each SKILL\.md and follow it\): `graphify`, `tdd` for an enhancement, `diagnosing-bugs` for a bug .*, `ponytail` \(.*\), `pr` \(/m)
  for (const s of ['## Brief', '## Claim', '## Resume', '## Graph first', '## Test first', '## Static gates', '## Draft PR',
    '## Questions', '## Repo notes: farmacia']) assert.ok(ok.brief('implement').includes(`\n${s}\n`), s)
  // The claim is a comment: the ticket keeps ready-for-agent, and the queue skips it while its run lives.
  assert.match(ok.brief('implement'), /^4\. Claim: comment «Pipeline: started \(run <run id>\)\.» on the ticket\. Leave its ready-for-agent label/m)
  assert.doesNotMatch(ok.brief('implement'), /remove-label ready-for-agent|hands the label back/)
  assert.ok(ok.brief('spec r1').includes('your worktree is /work/farmacia-5-spec.') && ok.brief('spec r1').includes('`code-review`'))
  assert.ok(ok.brief('ci-fix r1 1').includes('`diagnosing-bugs`') && ok.brief('fix r1').startsWith('In /work/farmacia-5 (branch feat/5-export'))
  // The sign reads every edit since the ruling, from the fixer's base: the ruled change and the CI fix.
  assert.match(ok.brief('sign r1'), new RegExp(`on top of ${h(1)};[\\s\\S]*1\\. change 1\n2\\. CI fix: fixed on ${h(3)}`))

  // question: an unclear ticket stops at implement, before any PR, with its options and pick.
  const q = await run({ implement: { ...IMPL, pr: 0, head: '', question: 'Which file holds the export?', options: ['a.csv', 'b.csv'], pick: 'a.csv' } })
  assert.deepEqual(q.labels, ['implement'])
  assert.deepEqual([q.record.outcome, q.record.pr, q.record.sha, q.record.tier, q.record.rounds, q.record.ruling, q.record.reason],
    ['question', null, null, null, 0, '', null])
  assert.deepEqual(q.record.question, { text: 'Which file holds the export?', options: ['a.csv', 'b.csv'], pick: 'a.csv' })

  // parked: light tier (one reviewer); every sign finds a gap, so the third round parks.
  const answers = { implement: { ...IMPL, tier: 'light' }, 'ci-wait implement 1': wait(h(1)), 'review r1': REVIEW, 'neutral r1': ruling(2, h(1)) }
  for (const r of [1, 2, 3]) Object.assign(answers, { [`fix r${r}`]: fixed(h(r), h(r + 1)), [`ci-wait r${r} 1`]: wait(h(r + 1)), [`sign r${r}`]: signed(false, h(r + 1)) })
  const p = await run(answers)
  assert.deepEqual([p.record.outcome, p.record.rounds, p.record.tier, p.record.sha], ['parked', 3, 'light', h(4)])
  assert.equal(p.record.reason, 'sign gaps after 3 rounds: gap')
  assert.match(p.brief('fix r2'), /make exactly these changes \(§ Fix\):\n1\. gap\n/)

  // A run after a park whose brief names a ruling file: no review; the fixer applies the file, then the sign.
  const rf = '/work/runs/farmacia-5-ruling.md'
  const re = await run({ implement: { ...IMPL, ruling_file: rf }, 'ci-wait implement 1': wait(h(1)), 'fix r1': fixed(h(1), h(2)),
    'ci-wait r1 1': wait(h(2)), 'sign r1': signed(true, h(2)) })
  assert.deepEqual(re.labels, ['implement', 'ci-wait implement 1', 'fix r1', 'ci-wait r1 1', 'sign r1'])
  assert.deepEqual([re.record.outcome, re.record.sha, re.record.ruling], ['ready', h(2), 'coordinator ruling; sign r1: approved'])
  assert.ok(re.brief('fix r1').includes(`1. Each change the coordinator's ruling file ${rf} lists`))

  // A step with no result (died, missed its schema, or hit GLM's limit) parks the run and names the step.
  const d = await run({ implement: IMPL, 'standards r1': REVIEW, 'spec r1': REVIEW })
  assert.deepEqual([d.record.outcome, d.record.pr, d.record.sha], ['parked', 7, h(1)])
  assert.match(d.record.reason, /^step "ci-wait implement 1" failed/)

  // A bad brief (here, rules without § Brief; input without the agent settings) parks before any agent runs.
  const b = await run({}, { rules: rules.replace('\n## Brief\n', '\n## Brief notes\n') })
  assert.deepEqual([b.labels, b.record.outcome, b.record.reason], [[], 'parked', 'bad brief: args.rules lacks Brief'])
  const noAgent = await run({}, { agent: undefined })
  assert.deepEqual([noAgent.labels, noAgent.record.reason], [[], 'bad brief: args lack the agent settings'])

  // No Claude-only call or mechanic is left, and nothing replays differently (pi's determinism rule).
  assert.doesNotMatch(source, /\bDate\.now\(|new Date\(\s*\)|Math\.random\(/, 'a call pi refuses (breaks resume)')
  assert.doesNotMatch(source, /zai\/|glm-\d/i, 'a model name: the driver passes it')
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
