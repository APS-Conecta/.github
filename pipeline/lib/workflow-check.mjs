// SPDX-FileCopyrightText: 2026 APS Conecta
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Self-test of the ticket run (../ticket.workflow.js, spec APS-Conecta/.github#80). The script runs as the Workflow
// tool runs it (./test-kit.mjs's runWorkflow). Stub agents answer by label with canned results that must fit the
// schema each call sends, and every record passes ./record.mjs's check of the workflow's part. Paths: ready (green and signed), question, parked after 3 rounds, a resume on a ruling file, waiting on
// slow checks, a failed step and a bad brief. Static checks: no nested Workflow call, no owner identity or box path, rules.md names every step. No
// model, no network.

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { OUTCOMES, validate } from './record.mjs'
import { role } from './run.mjs'
import { runWorkflow } from './test-kit.mjs'

const SCRIPT = new URL('../ticket.workflow.js', import.meta.url)
const RULES = new URL('../rules.md', import.meta.url)
const SKILL = new URL('../skills/aps-pipeline/SKILL.md', import.meta.url)
// The agent() options the script may pass.
const OPTION_KEYS = new Set(['label', 'phase', 'schema', 'model', 'effort'])
// The workflow's part of the result record (./record.mjs); `end` adds the tokens.
const RECORD = ['outcome', 'ticket', 'pr', 'sha', 'tier', 'rounds', 'ruling', 'reason', 'question']
// Each agent's model and effort by the role `end` files its tokens under (./run.mjs, spec #80): the waits and PR-text
// edits are mechanical, Sonnet builds, Opus judges.
const MODELS = { ci: ['sonnet', 'low'], body: ['sonnet', 'low'], implement: ['sonnet', 'medium'], fix: ['sonnet', 'medium'],
  review: ['opus', 'medium'], ruling: ['opus', 'medium'], sign: ['opus', 'medium'] }
const STEPS = ['Claim', 'Graph first', 'Resume', 'Test first', 'Static gates', 'Draft PR', 'CI', 'Review', 'Fix', 'Sign']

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
    assert.deepEqual(extra, [], `${opts.label}: an option the script never passes`)
    const filed = role({ description: opts.label, workflowPhase: opts.phase })
    assert.deepEqual([opts.model, opts.effort], MODELS[filed], `${opts.label}: model and effort for role ${filed}`)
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
const wait = (head, green = true) => ({ head, green, pending: false, pending_checks: [], failed: green ? [] : ['Seam: FAILURE https://ci/job/9'],
  summary: 'waited 4 min' })
const REVIEW = { verdict: 'changes', findings: ['must-fix lib/a.js:3: off by one => compare with <='] }
const ruling = (n, head) => ({ approve: n === 0, required_changes: Array.from({ length: n }, (_, i) => `change ${i + 1}`),
  body_replacements: [], contested: false, escalate_full: false, rationale: 'dropped one nit', head })
const fixed = (before, head) => ({ head_before: before, head, summary: `fixed on ${head}`, preexisting_ticket: 0, blocked: '' })
const signed = (approve, head) => ({ approve, head, missing: approve ? [] : ['gap'], rerun_jobs: [], rationale: 'read the diff' })

export async function selfTest() {
  const source = readFileSync(SCRIPT, 'utf8')
  const rules = readFileSync(RULES, 'utf8')
  // start's input (lib/run.mjs): the brief is the coordinator's, as rules.md § Brief lists it.
  const brief = 'Kind: enhancement; spec APS-Conecta/farmacia#1. Mode auto, merge squash, lock /work/locks/farmacia-instance.lock.\n'
    + 'Clone: /work/farmacia-5. Graph: /graph/graph.json.'
  const args = { ticket: 'APS-Conecta/farmacia#5', owner: 'APS-Conecta', repo: 'farmacia', number: 5, brief, run: 'farmacia-5-p1', rules }
  const run = async (answers, extra = {}) => {
    const answer = label => answers[label]
    const { result: record, calls } = await runWorkflow(SCRIPT, { ...args, ...extra }, opts => answer(opts.label))
    const out = { record, calls }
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
  // Review round 1 never reads a head that conflicts with main: the implementer checks with merge-tree last.
  assert.match(ok.brief('implement'), /full head sha, after § Draft PR's no-conflict check;/)
  assert.match(ok.brief('implement'), /^- No conflict before review .*`git fetch -q origin main && git merge-tree --write-tree origin\/main HEAD`/m)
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

  // A run after a park whose brief names a ruling file and the head it ruled on: no review; the fixer applies the
  // file, then the sign.
  const rf = '/work/runs/farmacia-5-ruling.md'
  const re = await run({ implement: { ...IMPL, ruling_file: rf }, 'ci-wait implement 1': wait(h(1)), 'fix r1': fixed(h(1), h(2)),
    'ci-wait r1 1': wait(h(2)), 'sign r1': signed(true, h(2)) }, { brief: `${brief}\nRuling file: ${rf}.\nRuled head: ${h(1)}` })
  assert.deepEqual(re.labels, ['implement', 'ci-wait implement 1', 'fix r1', 'ci-wait r1 1', 'sign r1'])
  assert.deepEqual([re.record.outcome, re.record.sha, re.record.ruling], ['ready', h(2), 'coordinator ruling; sign r1: approved'])
  assert.ok(re.brief('fix r1').includes(`1. Each change the coordinator's ruling file ${rf} lists`))

  // Commits after the ruled head (here, up to h(2)), which no judge has read: the sign reads them too, from the ruled head.
  const mv = await run({ implement: { ...IMPL, head: h(2), ruling_file: rf }, 'ci-wait implement 1': wait(h(2)), 'fix r1': fixed(h(2), h(3)),
    'ci-wait r1 1': wait(h(3)), 'sign r1': signed(true, h(3)) }, { brief: `${brief}\nRuling file: ${rf}.\nRuled head: ${h(1)}` })
  assert.match(mv.brief('sign r1'), new RegExp(`on top of ${h(1)};[\\s\\S]*1\\. Every commit after the ruled head ${h(1)}: .*\n2\\. Each change the coordinator's ruling file`))

  // The coordinator takes that head from the last ruling or sign comment: the record's sha can be a later fix's.
  assert.match(readFileSync(SKILL, 'utf8'), /`Ruled head: <full sha>` \(the head the ticket's last «Pipeline ruling» or «Pipeline sign» comment names, not the record's sha/)

  // A ruling file with no ruled head (a park before any ruling, so no reviewed diff) still runs the review.
  const nr = await run({ implement: { ...IMPL, ruling_file: rf }, 'ci-wait implement 1': wait(h(1)), 'standards r1': REVIEW,
    'spec r1': REVIEW, 'neutral r1': ruling(0, h(1)) }, { brief: `${brief}\nRuling file: ${rf}.` })
  assert.deepEqual([nr.labels, nr.record.outcome], [['implement', 'ci-wait implement 1', 'standards r1', 'spec r1', 'neutral r1'], 'ready'])

  // One body replacement and two changes: the workflow applies the replacement, then the fixer gets only the two, and
  // the sign reads all three.
  const mixed = { ...ruling(3, h(1)), required_changes: ['PR body: «old» => «new»', 'change 1', 'change 2'],
    body_replacements: [{ old: 'old', new: 'new' }] }
  const bf = await run({ implement: IMPL, 'ci-wait implement 1': wait(h(1)), 'standards r1': REVIEW, 'spec r1': REVIEW,
    'neutral r1': mixed, 'body r1': { applied: true, detail: '1 of 1' }, 'fix r1': fixed(h(1), h(2)), 'ci-wait r1 1': wait(h(2)),
    'sign r1': signed(true, h(2)) })
  assert.deepEqual(bf.labels, ['implement', 'ci-wait implement 1', 'standards r1', 'spec r1', 'neutral r1', 'body r1', 'fix r1',
    'ci-wait r1 1', 'sign r1'])
  assert.match(bf.brief('fix r1'), /make exactly these changes \(§ Fix\):\n1\. change 1\n2\. change 2\nTicket:/)
  assert.match(bf.brief('sign r1'), new RegExp(`on top of ${h(1)};[\\s\\S]*1\\. PR body: «old» => «new»\n2\\. change 1\n3\\. change 2\n`))
  // Each fixer re-reads the PR body against the head it pushed, and keeps the red proof's run id and the CI spans.
  for (const l of ['fix r1', 'ci-fix r1 1']) assert.match(ok.brief(l), /^- After each push, re-read the PR body against your new head.*\(a red proof's run id and the `<!--ci:…-->` spans stay\)/m, l)

  // A step with no result (died, missed its schema, or hit a usage limit) parks the run and names the step.
  const d = await run({ implement: IMPL, 'standards r1': REVIEW, 'spec r1': REVIEW })
  assert.deepEqual([d.record.outcome, d.record.pr, d.record.sha], ['parked', 7, h(1)])
  assert.match(d.record.reason, /^step "ci-wait implement 1" failed/)

  // A bad brief (here, rules without § Brief) parks before any agent runs.
  const b = await run({}, { rules: rules.replace('\n## Brief\n', '\n## Brief notes\n') })
  assert.deepEqual([b.labels, b.record.outcome, b.record.reason], [[], 'parked', 'bad brief: args.rules lacks Brief'])

  // Only slow checks still pending and none failed: the run ends waiting, with no park; a pending check that is not
  // slow still parks.
  const slow = ['Clean-machine acceptance', 'A staging certificate']
  const queued = names => ({ ...wait(h(1), false), pending: true, pending_checks: names, failed: [] })
  const review1 = { implement: IMPL, 'standards r1': REVIEW, 'spec r1': REVIEW }
  const w = await run({ ...review1, 'ci-wait implement 1': queued(['Clean-machine acceptance / The one command on a fresh Debian 12 VM']) }, { slow })
  assert.deepEqual([w.labels, w.record.outcome, w.record.pr, w.record.sha, w.record.reason],
    [['implement', 'ci-wait implement 1', 'standards r1', 'spec r1'], 'waiting', 7, h(1), 'slow checks pending: Clean-machine acceptance'])
  assert.match(w.brief('ci-wait implement 1'), /Slow checks, each a check whose name starts with: «Clean-machine acceptance», «A staging certificate»\./)
  const wp = await run({ ...review1, 'ci-wait implement 1': queued(['Clean-machine acceptance / VM', 'Static gates']) }, { slow })
  assert.deepEqual([wp.record.outcome, wp.record.reason], ['parked', 'CI still running after the waiter (implement): waited 4 min'])
  // The same after a sign's rerun of a job that ran no test: waiting, and no fix round.
  const wr = await run({ ...review1, 'ci-wait implement 1': wait(h(1)), 'neutral r1': ruling(1, h(1)), 'fix r1': fixed(h(1), h(2)),
    'ci-wait r1 1': wait(h(2)), 'sign r1': { ...signed(false, h(2)), rerun_jobs: ['9/1'] },
    'sign r1 rerun': { ...queued(['Clean-machine acceptance / VM']), head: h(2) } }, { slow })
  assert.deepEqual([wr.labels.at(-1), wr.record.outcome, wr.record.sha, wr.record.reason],
    ['sign r1 rerun', 'waiting', h(2), 'slow checks pending: Clean-machine acceptance'])

  // Nothing replays differently on a resume, models are named by alias only, and no nested run, trailer or
  // millisecond timeout is left.
  assert.doesNotMatch(source, /\bDate\.now\(|new Date\(\s*\)|Math\.random\(/, 'a call that breaks resume')
  assert.doesNotMatch(source, /claude-[a-z]+-\d/, 'a pinned model id: the script names sonnet and opus')
  assert.doesNotMatch(source, /\bWorkflow\(|run_in_background|aps-tokens|Co-Authored-By|Generated with \[Claude|\b\d{5,} ?ms\b|timeout \d{5,}/,
    'a nested run, trailer or millisecond timeout')
  // No owner identity or box path: no email, no home or root path, and no name of this repo's commit authors.
  assert.doesNotMatch(source, /[\w.+-]+@[\w-]+\.[a-z]{2,}|\/root\b|\/home\/|noreply/i, 'an email or a box path')
  for (const name of authors()) assert.ok(!source.includes(name), 'an author name in the script')

  // The rules text names every step and gives each its own section.
  const steps = rules.split('\n## Steps\n')[1].split('\n## ')[0]
  for (const s of STEPS) {
    assert.ok(steps.includes(`**${s}**`), `rules.md Steps names ${s}`)
    assert.match(rules, new RegExp(`^## ${s}$`, 'm'), `rules.md has a ${s} section`)
  }
  // § After the run says what the coordinator does with every outcome a record can hold.
  const after = rules.split('\n## After the run\n')[1]
  for (const o of OUTCOMES) assert.match(after, new RegExp(`^- ${o}: `, 'm'), `rules.md After the run names ${o}`)
}

// Names (with a space, so a bot's one-word name cannot match prose) and emails of this checkout's recent authors.
function authors() {
  try {
    const out = execFileSync('git', ['log', '-n', '50', '--format=%an%n%ae'], {
      cwd: fileURLToPath(new URL('.', import.meta.url)), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    return [...new Set(out.split('\n').filter(a => a.includes(' ') || a.includes('@')))]
  } catch { return [] }
}
