// SPDX-FileCopyrightText: 2026 APS Conecta
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The ticket run (spec APS-Conecta/.github#80): one Claude Workflow takes ONE ticket to a draft PR that is green and
// signed on its exact head. Land, merges, tracking, spec closing and retros are the coordinator's (the Claude session
// that starts the run), so no agent here merges. The steps and every rule the agents follow live in ../rules.md; each
// agent's prompt inlines the sections its step needs. Sonnet builds (implement, CI wait, fix, PR-text edits); Opus
// judges (review, ruling, sign). Self-test: ../lib/workflow-check.mjs.
//
// input, baked in by `start` (../lib/run.mjs):
//   ticket  'APS-Conecta/<repo>#<n>', and its parts: owner, repo, number
//   brief   the coordinator's brief (markdown): what rules.md § Brief lists, an answer or a ruling included. Every
//           agent reads it whole.
//   run     the run id, for claim comments and scratch dir names
//   rules   the text of ../rules.md
//   slow    the names the repo's slow checks start with (../repos.json), [] when it lists none
// The implementer reports what the later steps need: the clone, the PR, its branch and head, the tier, and the
// coordinator ruling file the brief names.
//
// Returns the workflow's part of the result record (../lib/record.mjs): {outcome, ticket, pr, sha, tier, rounds,
// ruling, reason, question}. outcome: ready | question | parked | already_done (reason: its evidence) | waiting
// (reason: the slow checks still running). A failed agent() is null here whatever the cause (a usage limit included)
// and parks the run. `end` adds the tokens.
export const meta = {
  name: 'aps-ticket',
  description: 'APS pipeline (APS-Conecta/.github#80): one ticket to a draft PR that is green and signed on its head',
  phases: [
    { title: 'Implement', detail: 'claim, graph first, resume, test first, static gates, draft PR' },
    { title: 'CI', detail: 'conflict first, then blocking waits; a red goes to a CI fix' },
    { title: 'Review', detail: 'full: Standards and Spec in parallel, light: one reviewer; then the neutral rules' },
    { title: 'Fix', detail: 'a fixer applies the ruling; at most 3 rounds' },
    { title: 'Sign', detail: 'the neutral signs off on the head' },
  ],
}

const ORG = 'APS-Conecta'
const ROUNDS = 3
const CI_FIXES = 2
const TEST_SKILL = '`tdd` for an enhancement, `diagnosing-bugs` for a bug (the kind in your brief)'

const input = args || {}
const REPO = input.owner === ORG ? input.repo : null
const SLOW = input.slow || []
const RULES = sections(input.rules || '', '## ')
// What the run knows of its PR so far; the record reports it.
const state = { clone: null, pr: null, branch: null, head: null, tier: null, rounds: 0, reviewed: false }
const rulings = []
// Edits no judge has read yet, and the head before the first of them: what the next sign signs.
const unsigned = { base: null, edits: [] }

function sections(text, mark) {
  const out = {}
  for (const part of ('\n' + text).split('\n' + mark).slice(1)) {
    const i = part.indexOf('\n')
    out[part.slice(0, i).trim()] = part.slice(i + 1).trim()
  }
  return out
}

class Park extends Error {}
// The run ends waiting, not parked: only slow checks still run on its head and none failed (retro run-end 2026-12-21,
// lesson 1). The coordinator restarts it once they conclude.
class Wait extends Park {}
const isSlow = name => SLOW.some(s => name.startsWith(s))
const waitSlow = ci => {
  if (ci.pending && !ci.failed.length && ci.pending_checks.length && ci.pending_checks.every(isSlow))
    throw new Wait(`slow checks pending: ${SLOW.filter(s => ci.pending_checks.some(n => n.startsWith(s))).join(', ')}`)
}
const park = reason => { throw new Park(String(reason || 'no reason given').slice(0, 600)) }
// parallel() turns a throw into null: keep the Park (or the error) as the thunk's value, then throw it again.
const settle = thunk => () => thunk().catch(e => e)
const rethrow = (...xs) => { for (const x of xs) if (x instanceof Error) throw x }
const said = s => !!s && !/^\s*(none|no|n\/?a|null|false|nothing|-)?\s*\.?\s*$/i.test(String(s))
const numbered = xs => xs.map((x, i) => `${i + 1}. ${x}`).join('\n')
const mainRed = n => `main is red: ${ORG}/${REPO}#${n}`

// Sonnet builds, Opus judges; the CI waits and the ruled PR-text edits are mechanical (spec #80).
async function run(label, phase, prompt, schema) {
  const judge = phase === 'Review' || phase === 'Sign', mechanical = phase === 'CI' || label.startsWith('body')
  const r = await agent(prompt, { label, phase, schema, model: judge ? 'opus' : 'sonnet', effort: mechanical ? 'low' : 'medium' })
  if (judge) state.reviewed = true
  if (r == null) park(`step "${label}" failed: no result (the agent died, missed its schema or hit a limit)`)
  return r
}

const noteEdit = (before, lines) => { unsigned.base = unsigned.base || before || state.head; unsigned.edits.push(...lines) }
const judged = () => { unsigned.base = null; unsigned.edits = [] }

// Schemas: flat, every field required; "" and 0 stand for none, so no field needs a null type.
const obj = props => ({ type: 'object', properties: props, required: Object.keys(props) })
const str = { type: 'string' }, int = { type: 'integer' }, bool = { type: 'boolean' }, strs = { type: 'array', items: str }
const IMPL = obj({ clone: str, pr: int, branch: str, head: str, tier: { type: 'string', enum: ['full', 'light'] },
  ruling_file: str, already_done: str, question: str, options: strs, pick: str, preexisting_ticket: int, blocked: str,
  summary: str })
const CIW = obj({ head: str, green: bool, pending: bool, pending_checks: strs, failed: strs, summary: str })
const FIX = obj({ head_before: str, head: str, summary: str, preexisting_ticket: int, blocked: str })
const REVIEW = obj({ verdict: { type: 'string', enum: ['approve', 'changes'] }, findings: strs })
const RULING = obj({ approve: bool, required_changes: strs, body_replacements: { type: 'array', items: obj({ old: str, new: str }) },
  contested: bool, escalate_full: bool, rationale: str, head: str })
const SIGN = obj({ approve: bool, head: str, missing: strs, rerun_jobs: strs, rationale: str })
const BODY = obj({ applied: bool, detail: str })

// Prompts: the step, the facts, what to return, then the coordinator's brief and the rules sections the step follows.
const rules = (...names) => [`## Your brief (from the coordinator; binding)\n\n${input.brief.trim()}`,
  ...['Brief', ...names].map(n => `## ${n}\n\n${RULES[n]}`),
  `## Repo notes: ${REPO}\n\n${sections(RULES['Repo notes'] || '', '### ')[REPO] || 'None.'}`].join('\n\n')
const facts = () => `Ticket: ${input.ticket}; repo ${ORG}/${REPO}; run ${input.run}.${state.clone ? ` Clone: ${state.clone}` : ''}${
  state.branch ? `; branch ${state.branch}` : ''}${state.pr ? `; draft PR #${state.pr}` : ''}${state.head ? `; head ${state.head}` : ''}.`
const skills = (...xs) => `Skills (read each SKILL.md and follow it): ${xs.filter(Boolean).join(', ')}.`
const settledText = s => s.length ? `Earlier rulings on this PR are settled; reopen one only with a fact it lacked, and say which:\n${
  s.map(x => `- Round ${x.round}: required ${JSON.stringify(x.required_changes)}; rationale: ${x.rationale}`).join('\n')}` : ''

const IMPL_RETURN = `Return:
- clone: the absolute path of the clone you worked in;
- pr, branch, head: the draft PR's number (0 when there is none), its branch and its full head sha, after § Draft PR's no-conflict check;
- tier: "full" or "light", as § Draft PR says (a tier your brief names wins);
- ruling_file: the coordinator ruling file your brief names, else "";
- already_done: the merged commit that already does what the ticket asks, with its evidence (sha, file:line), else "";
- question, options, pick: as § Questions says, else "", [] and "";
- preexisting_ticket: the number of this repo's ticket for a red on main (§ Claim), else 0;
- blocked: why you stopped short of a draft PR, else "";
- summary: at most 4 lines: what changed, the red test, the run ids that started on the head.`

const implementPrompt = () => `You implement ${input.ticket} end to end, up to a draft PR on ${ORG}/${REPO} that is ready for review. Nothing else runs on this ticket.
${facts()}
${skills('`graphify`', TEST_SKILL, '`ponytail` (the smallest change that solves the ticket)', '`pr` (the PR body)')}
When your brief names this ticket's open draft PR (a run after a park or a question), do § Resume; a ruling file it names goes on the ticket, and § Resume says who applies it. Else do § Claim, § Graph first, § Test first, § Static gates and § Draft PR, in order. When the ticket is unclear or two designs compete, stop before writing code, as § Questions says.
${IMPL_RETURN}

${rules('Every step', 'Budgets', 'Claim', 'Resume', 'Graph first', 'Test first', 'Static gates', 'Draft PR', 'Fix', 'Questions', 'Ticket shapes')}`

const waitPrompt = (rerun = []) => `You are the CI waiter for draft PR #${state.pr} on ${ORG}/${REPO} (${input.ticket}). Do § CI's waiter steps and nothing else.${
  rerun.length ? ` First rerun exactly these jobs, which ran no test: ${rerun.join(', ')}.` : ''}${
  SLOW.length ? ` Slow checks, each a check whose name starts with: ${SLOW.map(s => `«${s}»`).join(', ')}.` : ''} Run: ${input.run}.
Return head (the full head sha you waited on), green, pending (true only if something still ran when you stopped), pending_checks (the name of each check still pending then, else []), failed (one line per failed check, as § CI says) and summary (one line: what you waited on and for how long).

${rules('Every step', 'CI')}`

const ciFixPrompt = ci => `CI is red on draft PR #${state.pr} on ${ORG}/${REPO} (${input.ticket}), head ${ci.head}. The CI waiter reported:
${ci.failed.map(f => '- ' + f).join('\n')}
${facts()}
${skills('`diagnosing-bugs`', '`ponytail`')} Do § CI's steps for a red.
Return head_before (the head before your first commit; the red head when you push nothing), head (the head you leave), summary (one line per fix or re-run), preexisting_ticket (this repo's ticket for a red on main, else 0) and blocked (else "").

${rules('Every step', 'Budgets', 'CI', 'Fix', 'Test first', 'Static gates')}`

const AXES = { standards: 'You review on the Standards axis.', spec: 'You review on the Spec axis.',
  review: 'You are the one reviewer of this light-tier change, on both axes.' }
const reviewPrompt = (axis, settled) => `${AXES[axis]} Draft PR #${state.pr} on ${ORG}/${REPO} (${input.ticket}). Do § Review; your worktree is ${state.clone}-${axis}.
${facts()}
${skills('`code-review` (your axis only; spawn no agent)')}
${settledText(settled)}
Return verdict ("approve" when nothing must change, else "changes") and findings: one line each, «<must-fix|should-fix|nit> <file:line>: <issue> => <required change>».

${rules('Every step', 'Review', 'Test first', 'Static gates', 'Draft PR', 'Ticket shapes')}`

const neutralPrompt = (reports, settled, round) => `You are the neutral judge of draft PR #${state.pr} on ${ORG}/${REPO} (${input.ticket}), round ${round}. Do § Ruling.
${facts()}
${settledText(settled)}
Reports: ${JSON.stringify(reports)}
Return approve, required_changes, body_replacements ([] unless § Ruling asks for them), contested, escalate_full, rationale (what you dropped and why) and head (the full head sha you ruled on).

${rules('Every step', 'Ruling', 'Review', 'Test first', 'Draft PR', 'Ticket shapes')}`

const fixPrompt = changes => `In ${state.clone} (branch ${state.branch}, draft PR #${state.pr} on ${ORG}/${REPO}; ${input.ticket}), make exactly these changes (§ Fix):
${numbered(changes)}
${facts()}
${skills('`ponytail`', TEST_SKILL)}
Return head_before (the full head sha before your first commit), head (the head you pushed), summary (one line per change), preexisting_ticket (0 unless § CI's red-on-main rule applies) and blocked (else "").

${rules('Every step', 'Budgets', 'Fix', 'Test first', 'Static gates', 'Draft PR')}`

const signPrompt = (changes, before) => `You are the neutral judge of draft PR #${state.pr} on ${ORG}/${REPO} (${input.ticket}). These edits were made on top of ${before}; sign only them (§ Sign).
${facts()}
Changes:
${numbered(changes)}
Return approve, head (the full head sha you read), missing (each gap), rerun_jobs («<run id>/<job id>» for each job that ran no test, as § Sign says, else []) and rationale.

${rules('Every step', 'Sign')}`

const bodyPrompt = reps => `Apply exactly these PR-body replacements to draft PR #${state.pr} on ${ORG}/${REPO} (${input.ticket}); change nothing else and read nothing else. Replacements (JSON list of {old, new}): ${JSON.stringify(reps)}
1. In one bash command under \`set -euo pipefail\`, in a fresh \`mktemp -d\` directory: fetch the body (\`gh pr view ${state.pr} -R ${ORG}/${REPO} --json body -q .body > body.md\`), write the list to reps.json, and run one python3 that checks each old occurs exactly once in body.md (else it prints every count and exits 3 before writing anything), writes new.md with each old replaced by its new in order, and checks that new.md starts with body.md's first line; then \`gh pr edit ${state.pr} -R ${ORG}/${REPO} --body-file new.md\`. If the command exits non-zero, return applied=false with its output in detail.
2. Read the body back and check each new occurs in it; applied=true only if all do.
3. Comment on the ticket: «Pipeline: ruled body replacements applied by the workflow (run ${input.run}): <n> of <n>, head <sha> unchanged.»
About 4 tool calls.

${rules('Every step')}`

// CI: conflict first, then the waiter's blocking waits; a red goes to a CI fix, at most CI_FIXES times. Returns the fix count.
async function ciGate(ph) {
  for (let k = 0; ; k++) {
    const ci = await run(`ci-wait ${ph} ${k + 1}`, 'CI', waitPrompt(), CIW)
    state.head = ci.head || state.head
    if (ci.green) return k
    waitSlow(ci)
    if (ci.pending) park(`CI still running after the waiter (${ph}): ${ci.summary}`)
    if (k === CI_FIXES) park(`CI red after ${CI_FIXES} fixes (${ph}): ${ci.failed.join('; ')}`)
    const fx = await run(`ci-fix ${ph} ${k + 1}`, 'Fix', ciFixPrompt(ci), FIX)
    if (fx.preexisting_ticket) park(mainRed(fx.preexisting_ticket))
    if (said(fx.blocked)) park(fx.blocked)
    noteEdit(fx.head_before, [`CI fix: ${fx.summary}`])
    state.head = fx.head || state.head
  }
}

async function review(settled, round) {
  if (state.tier !== 'full') return { review: await run(`review r${round}`, 'Review', reviewPrompt('review', settled), REVIEW) }
  const [standards, spec] = await parallel(['standards', 'spec'].map(axis =>
    settle(() => run(`${axis} r${round}`, 'Review', reviewPrompt(axis, settled), REVIEW))))
  rethrow(standards, spec)
  return { standards, spec }
}

async function rule(label, reports, settled, round) {
  const r = await run(label, 'Review', neutralPrompt(reports, settled, round), RULING)
  state.head = r.head || state.head
  rulings.push(`${label}: ${r.approve ? 'approve' : r.contested ? 'contested' : `${r.required_changes.length} changes`}${r.rationale ? ` (${r.rationale.slice(0, 200)})` : ''}`)
  if (r.contested) park(`${label} contested: ${r.rationale}`)
  return r
}

// The sign reads the edits since a judge last read the head; a gap closed only by rerunning jobs that ran no test
// goes to the waiter, then the same sign runs again (retro 41b lesson 3).
async function sign(label) {
  const changes = unsigned.edits.length ? unsigned.edits : ['None: the head is the one last ruled on; check it and its CI.']
  const before = unsigned.base || state.head
  let sg = await run(label, 'Sign', signPrompt(changes, before), SIGN)
  if (!sg.approve && sg.rerun_jobs.length) {
    const w = await run(`${label} rerun`, 'CI', waitPrompt(sg.rerun_jobs), CIW)
    waitSlow(w)
    if (w.green) sg = await run(`${label} again`, 'Sign', signPrompt(changes, before), SIGN)
  }
  judged()
  state.head = sg.head || state.head
  rulings.push(`${label}: ${sg.approve ? 'approved' : `${sg.missing.length} gaps`}`)
  return sg
}

// The ruled changes go to a fixer; a blocked fixer gets one re-rule (and a re-rule that approves signs as is).
async function fix(changes, settled, round, once) {
  let fx = await run(`fix r${round}`, 'Fix', fixPrompt(changes), FIX)
  if (said(fx.blocked) && !once.reruled) {
    once.reruled = true
    const re = await rule(`neutral r${round} re-rule`, { fixer_blocked: fx.blocked, changes }, settled, round)
    if (re.approve) { noteEdit(fx.head_before, ['None ruled: the re-rule approved; sign any commit the blocked fixer left.']); return }
    settled.push({ round, required_changes: re.required_changes, rationale: re.rationale })
    changes = re.required_changes
    fx = await run(`fix r${round} re-rule`, 'Fix', fixPrompt(changes), FIX)
  }
  if (fx.preexisting_ticket) park(mainRed(fx.preexisting_ticket))
  if (said(fx.blocked)) park(fx.blocked)
  noteEdit(fx.head_before, changes)
  state.head = fx.head || state.head
}

// The workflow applies the ruled PR-body replacements, which required_changes lists first (§ Ruling), with no fixer; an
// old that does not occur exactly once goes back to the neutral once (retro rp5o lesson 3). Returns the changes left
// for a fixer, those after the replacements (retro run-end 2026-12-21, lesson 3), or null when none are left.
async function applyBody(r, settled, round, once) {
  let reps = r.body_replacements || [], changes = r.required_changes
  const unusable = () => !reps.length || reps.length > changes.length
  if (unusable()) return changes
  let ap = await run(`body r${round}`, 'Fix', bodyPrompt(reps), BODY)
  if (!ap.applied && !once.bodyReruled) {
    once.bodyReruled = true
    const rr = await rule(`neutral r${round} body`, { body_replacements_failed: ap.detail, changes }, settled, round)
    if (rr.approve) { noteEdit(state.head, ['None: the re-rule approved the PR as it is.']); return null }
    changes = rr.required_changes
    settled[settled.length - 1] = { round, required_changes: changes, rationale: rr.rationale }
    reps = rr.body_replacements || []
    if (unusable()) return changes
    ap = await run(`body r${round} again`, 'Fix', bodyPrompt(reps), BODY)
  }
  if (!ap.applied) return changes
  noteEdit(state.head, changes.slice(0, reps.length))
  return changes.length > reps.length ? changes.slice(reps.length) : null
}

async function ticket() {
  const im = await run('implement', 'Implement', implementPrompt(), IMPL)
  Object.assign(state, { clone: im.clone || null, pr: im.pr || null, branch: im.branch || null, head: im.head || null, tier: im.tier || 'full' })
  if (said(im.question)) return { outcome: 'question', question: { text: im.question, options: im.options, pick: im.pick } }
  if (said(im.already_done) && !state.pr) return { outcome: 'already_done', reason: im.already_done }
  if (im.preexisting_ticket) park(mainRed(im.preexisting_ticket))
  if (said(im.blocked)) park(im.blocked)
  if (!state.pr) park(`no PR opened: ${im.summary}`)

  const settled = [], once = {}
  let changes = null, early = null
  // A coordinator ruling replaces review only when it names the pushed head it ruled on; one written for a park before
  // any ruling has no reviewed diff behind it (retro run-end 2026-12-21, lesson 3).
  const ruled = /^\W*Ruled head: ([0-9a-f]{40})\b/m.exec(input.brief)?.[1]
  if (said(im.ruling_file) && ruled) {
    changes = [`Each change the coordinator's ruling file ${im.ruling_file} lists, and nothing it says not to touch.`]
    settled.push({ round: 0, required_changes: changes, rationale: 'the coordinator ruled after a park' })
    rulings.push('coordinator ruling')
    if (ruled !== state.head) noteEdit(ruled, [`Every commit after the ruled head ${ruled}: inside the ticket, no test or gate weakened.`])
    await ciGate('implement')
  } else {
    // Round 1's review reads the draft's head while the waiter waits on it; a CI fix that moves the head drops that
    // review, and the round reviews the new head (retros 41a-3, rr1a-3).
    const [fixes, reports] = await parallel([settle(() => ciGate('implement')), settle(() => review(settled, 1))])
    rethrow(fixes)
    if (fixes === 0 && !(reports instanceof Error)) early = reports
  }
  for (let round = 1; round <= ROUNDS; round++) {
    state.rounds = round
    if (!changes) {
      const reports = early || await review(settled, round)
      early = null
      const r = await rule(`neutral r${round}`, reports, settled, round)
      judged()
      if (r.escalate_full && state.tier === 'light') { state.tier = 'full'; round--; continue }
      // An approve ruling reads the whole PR on a head the waiter saw green, and its comment is the sign (§ Ruling).
      if (r.approve) return ready()
      settled.push({ round, required_changes: r.required_changes, rationale: r.rationale })
      changes = await applyBody(r, settled, round, once)
    }
    if (changes) await fix(changes, settled, round, once)
    await ciGate(`r${round}`)
    const sg = await sign(`sign r${round}`)
    if (sg.approve) return ready()
    if (round === ROUNDS) park(`sign gaps after ${ROUNDS} rounds: ${sg.missing.join('; ')}`)
    changes = sg.missing
  }
  park('the rounds ended without a sign')
}

const ready = () => ({ outcome: 'ready' })

function brief() {
  const missing = ['Brief', 'Every step', 'Budgets', 'Claim', 'Graph first', 'Resume', 'Test first', 'Static gates', 'Draft PR',
    'CI', 'Review', 'Ruling', 'Fix', 'Sign', 'Questions', 'Ticket shapes', 'Repo notes'].filter(n => !RULES[n])
  if (!REPO) return `args name no ${ORG} repo`
  if (!input.run || !String(input.brief || '').trim()) return 'args lack the run id or the brief'
  if (missing.length) return `args.rules lacks ${missing.join(', ')}`
  return null
}

const bad = brief()
log(`${input.ticket || 'no ticket'}: ${bad ? 'bad brief' : 'starts'}`)
const out = bad ? { outcome: 'parked', reason: `bad brief: ${bad}` }
  : await ticket().catch(e => { if (e instanceof Park) return { outcome: e instanceof Wait ? 'waiting' : 'parked', reason: e.message }; throw e })
log(`${input.ticket}: ${out.outcome}${state.pr ? ` (PR #${state.pr}, head ${state.head})` : ''}${out.reason ? `: ${out.reason}` : ''}`)
return {
  outcome: out.outcome,
  ticket: input.ticket || null,
  pr: state.pr || null,
  sha: state.head || null,
  tier: state.reviewed ? state.tier : null,
  rounds: state.rounds,
  ruling: rulings.join('; '),
  reason: out.reason || null,
  question: out.question || null,
}
