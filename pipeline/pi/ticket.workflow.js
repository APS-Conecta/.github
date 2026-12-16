// SPDX-FileCopyrightText: 2026 APS Conecta
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The ticket run (APS-Conecta/.github#61, spec #57): pi takes ONE ticket to a draft PR that is green and signed on
// its exact head. A port of the pipeline's last Claude Code Workflow script (tr10) to pi-subagents' workflow tool,
// which runs it unchanged. Land, merges, tracking, spec closing and retros are the coordinator's (the Claude
// session that drives pi), so pi never merges. The steps and every rule the agents follow live in ../rules.md;
// each brief inlines the sections its step needs. Self-test: ../lib/workflow.mjs.
//
// args, baked in by the driver's wrapper:
//   ticket    'APS-Conecta/<repo>#<n>'
//   kind      'bug' | 'enhancement' | 'docs' (the queue's kind)
//   spec      the parent spec's ref, or null
//   repo      the repo's row of ../repos.json, {mode, merge, lock}, with lock resolved to the instance lock file
//   work      the ticket's clone (a fresh path)
//   identity  {name, email} of origin/main's last commit (git log -1 --format='%an%n%ae' origin/main)
//   rules     the text of ../rules.md
//   graph     the org graph's graph.json, or null
//   run       the run id, for claim comments and scratch dir names
//   optional: tier (the coordinator's hint, full | light), notes (binding coordinator notes); to resume: pr, branch,
//   park (the park reason), ruling (the coordinator's ruling file), answer (its answer to this ticket's question)
//
// Returns the result record the driver reads (lib/record.mjs): {outcome, ticket, pr, head, tier, rounds, ruling,
// reason, question: {text, options, pick} | null, tool_calls}. outcome: ready | question | parked | already_done.
// `limit` is the driver's: a failed agent() is null here whatever the cause, and only the run's progress entries
// tell GLM's rate limit apart. tool_calls is null for the same reason: the driver sums the entries' toolCalls.
export const meta = {
  name: 'aps-ticket',
  description: 'APS pipeline (APS-Conecta/.github#61): pi takes one ticket to a draft PR that is green and signed on its head',
  phases: [
    { title: 'Implement', detail: 'claim, graph first, resume, test first, static gates, draft PR' },
    { title: 'CI', detail: 'conflict first, then blocking waits; a red goes to a CI fix' },
    { title: 'Review', detail: 'full: Standards and Spec in parallel, light: one reviewer; then the neutral rules' },
    { title: 'Fix', detail: 'a fixer applies the ruling; at most 3 rounds' },
    { title: 'Sign', detail: 'the neutral signs off on the head' },
  ],
}

const ORG = 'APS-Conecta'
const AGENT = 'aps-worker'
const MODEL = 'zai/glm-5.3'
// Thinking (glm-5.3 has low, high and max): max to build and to judge, high to wait on CI and apply ruled body text.
const BUILD = 'max', JUDGE = 'max', WAIT = 'high'
const ROUNDS = 3
const CI_FIXES = 2
const TEST_SKILL = { bug: '`diagnosing-bugs`', enhancement: '`tdd`' }

const A = args || {}
const [, REPO, NUM] = /^APS-Conecta\/([\w.-]+)#(\d+)$/.exec(A.ticket || '') || []
const RULES = sections(A.rules || '', '## ')
const S = { pr: A.pr || null, branch: A.branch || null, head: null, tier: null, rounds: 0 }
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
const park = reason => { throw new Park(String(reason || 'no reason given').slice(0, 600)) }
// parallel() turns a throw into null: keep the Park (or the error) as the thunk's value, then throw it again.
const settle = thunk => () => thunk().catch(e => e)
const rethrow = (...xs) => { for (const x of xs) if (x instanceof Error) throw x }
const said = s => !!s && !/^\s*(none|no|n\/?a|null|false|nothing|-)?\s*\.?\s*$/i.test(String(s))
const numbered = xs => xs.map((x, i) => `${i + 1}. ${x}`).join('\n')
const mainRed = n => `main is red: ${ORG}/${REPO}#${n}`

async function run(label, phase, prompt, schema, effort) {
  const r = await agent(prompt, { label, phase, schema, effort, agentType: AGENT, model: MODEL })
  if (r == null) park(`step "${label}" failed: no result (the agent died, missed its schema or hit a limit)`)
  return r
}

const noteEdit = (before, lines) => { unsigned.base = unsigned.base || before || S.head; unsigned.edits.push(...lines) }
const judged = () => { unsigned.base = null; unsigned.edits = [] }

// Schemas: flat, every field required; "" and 0 stand for none, so no field needs a null type.
const obj = props => ({ type: 'object', properties: props, required: Object.keys(props) })
const str = { type: 'string' }, int = { type: 'integer' }, bool = { type: 'boolean' }, strs = { type: 'array', items: str }
const IMPL = obj({ pr: int, branch: str, head: str, tier: { type: 'string', enum: ['full', 'light'] }, already_done: str,
  question: str, options: strs, pick: str, preexisting_ticket: int, blocked: str, summary: str })
const CIW = obj({ head: str, green: bool, pending: bool, failed: strs, summary: str })
const FIX = obj({ head_before: str, head: str, summary: str, preexisting_ticket: int, blocked: str })
const REVIEW = obj({ verdict: { type: 'string', enum: ['approve', 'changes'] }, findings: strs })
const RULING = obj({ approve: bool, required_changes: strs, body_replacements: { type: 'array', items: obj({ old: str, new: str }) },
  contested: bool, escalate_full: bool, rationale: str, head: str })
const SIGN = obj({ approve: bool, head: str, missing: strs, rerun_jobs: strs, rationale: str })
const BODY = obj({ applied: bool, detail: str })

// Briefs: the step, the facts, what to return, then the rules sections the step follows.
const rules = (...names) => [...names.map(n => `## ${n}\n\n${RULES[n]}`),
  `## Repo notes: ${REPO}\n\n${sections(RULES['Repo notes'] || '', '### ')[REPO] || 'None.'}`].join('\n\n')
const facts = () => [
  `Ticket: ${A.ticket} (${A.kind}${A.spec ? `; spec ${A.spec}` : ''}). Repo ${ORG}/${REPO}: mode ${A.repo.mode}, merges by ${A.repo.merge}, instance lock ${A.repo.lock}.`,
  `Clone: ${A.work}${S.branch ? `; branch ${S.branch}` : ''}${S.pr ? `; draft PR #${S.pr}` : ''}${S.head ? `; head ${S.head}` : ''}. Commit as ${A.identity.name} <${A.identity.email}>. Run: ${A.run}.`,
  A.notes ? `Coordinator notes (binding):\n${A.notes}` : '',
].filter(Boolean).join('\n')
const context = () => [
  A.park ? `It parked before: ${A.park}` : '',
  A.ruling ? `The coordinator's ruling file (what to change, what not to touch; binding): ${A.ruling}` : '',
  A.answer ? `The coordinator's answer to this ticket's question (binding): ${A.answer}` : '',
].filter(Boolean).join('\n')
const skills = (...xs) => `Skills (read each SKILL.md and follow it): ${xs.filter(Boolean).join(', ')}.`
const graph = () => `Graph: ${A.graph ? `\`graphify query "<question>" --graph ${A.graph}\`` : 'none in this brief; find code with git grep'}.`
const settledText = s => s.length ? `Earlier rulings on this PR are settled; reopen one only with a fact it lacked, and say which:\n${
  s.map(x => `- Round ${x.round}: required ${JSON.stringify(x.required_changes)}; rationale: ${x.rationale}`).join('\n')}` : ''

const IMPL_RETURN = `Return:
- pr, branch, head: the draft PR's number (0 when there is none), its branch and its full head sha;
- tier: "full" or "light", as § Draft PR says (the coordinator's hint: ${A.tier || 'none'});
- already_done: the merged commit that already does what the ticket asks, with its evidence (sha, file:line), else "";
- question, options, pick: as § Questions says, else "", [] and "";
- preexisting_ticket: the number of this repo's ticket for a red on main (§ Claim), else 0;
- blocked: why you stopped short of a draft PR, else "";
- summary: at most 4 lines: what changed, the red test, the run ids that started on the head.`

const implementPrompt = () => `You implement ${A.ticket} end to end, up to a draft PR on ${ORG}/${REPO} that is ready for review. Nothing else runs on this ticket.
${facts()}
${context()}
${skills('`graphify`', TEST_SKILL[A.kind], '`ponytail` (the smallest change that solves the ticket)', '`pr` (the PR body)')} ${graph()}
Do § Claim, § Graph first, § Test first, § Static gates and § Draft PR, in order. When the ticket is unclear or two designs compete, stop before writing code, as § Questions says.
${IMPL_RETURN}

${rules('Every step', 'Budgets', 'Claim', 'Graph first', 'Test first', 'Static gates', 'Draft PR', 'Questions', 'Ticket shapes')}`

const resumePrompt = () => `You resume ${A.ticket} on its open draft PR #${S.pr} on ${ORG}/${REPO}.
${facts()}
${context()}
${skills('`graphify`', TEST_SKILL[A.kind], '`ponytail`')} ${graph()}
Do § Resume.${A.ruling ? ' Post the ruling file on the ticket as § Resume says; the Fix step applies it, so change no code for it here.' : ''}
${IMPL_RETURN} The summary says in one line what this resume changed.

${rules('Every step', 'Budgets', 'Resume', 'Graph first', 'Test first', 'Static gates', 'Draft PR', 'Fix', 'Questions')}`

const waitPrompt = (rerun = []) => `You are the CI waiter for draft PR #${S.pr} on ${ORG}/${REPO} (${A.ticket}). Do § CI's waiter steps and nothing else.${
  rerun.length ? ` First rerun exactly these jobs, which ran no test: ${rerun.join(', ')}.` : ''} Run: ${A.run}.
Return head (the full head sha you waited on), green, pending (true only if something still ran when you stopped), failed (one line per failed check, as § CI says) and summary (one line: what you waited on and for how long).

${rules('Every step', 'CI')}`

const ciFixPrompt = ci => `CI is red on draft PR #${S.pr} on ${ORG}/${REPO} (${A.ticket}), head ${ci.head}. The CI waiter reported:
${ci.failed.map(f => '- ' + f).join('\n')}
${facts()}
${skills('`diagnosing-bugs`', '`ponytail`')} Do § CI's steps for a red.
Return head_before (the head before your first commit; the red head when you push nothing), head (the head you leave), summary (one line per fix or re-run), preexisting_ticket (this repo's ticket for a red on main, else 0) and blocked (else "").

${rules('Every step', 'Budgets', 'CI', 'Fix', 'Test first', 'Static gates')}`

const AXES = { standards: 'You review on the Standards axis.', spec: 'You review on the Spec axis.',
  review: 'You are the one reviewer of this light-tier change, on both axes.' }
const reviewPrompt = (axis, settled) => `${AXES[axis]} Draft PR #${S.pr} on ${ORG}/${REPO} (${A.ticket}). Do § Review; your worktree is ${A.work}-${axis}.
${facts()}
${skills('`code-review` (your axis only; spawn no agent)')}
${settledText(settled)}
Return verdict ("approve" when nothing must change, else "changes") and findings: one line each, «<must-fix|should-fix|nit> <file:line>: <issue> => <required change>».

${rules('Every step', 'Review', 'Test first', 'Static gates', 'Draft PR', 'Ticket shapes')}`

const neutralPrompt = (reports, settled, round) => `You are the neutral judge of draft PR #${S.pr} on ${ORG}/${REPO} (${A.ticket}), round ${round}. Do § Ruling.
${facts()}
${settledText(settled)}
Reports: ${JSON.stringify(reports)}
Return approve, required_changes, body_replacements ([] unless § Ruling asks for them), contested, escalate_full, rationale (what you dropped and why) and head (the full head sha you ruled on).

${rules('Every step', 'Ruling', 'Review', 'Test first', 'Draft PR', 'Ticket shapes')}`

const fixPrompt = changes => `In ${A.work} (branch ${S.branch}, draft PR #${S.pr} on ${ORG}/${REPO}; ${A.ticket}), make exactly these changes (§ Fix):
${numbered(changes)}
${facts()}
${skills('`ponytail`', TEST_SKILL[A.kind])}
Return head_before (the full head sha before your first commit), head (the head you pushed), summary (one line per change), preexisting_ticket (0 unless § CI's red-on-main rule applies) and blocked (else "").

${rules('Every step', 'Budgets', 'Fix', 'Test first', 'Static gates', 'Draft PR')}`

const signPrompt = (changes, before) => `You are the neutral judge of draft PR #${S.pr} on ${ORG}/${REPO} (${A.ticket}). These edits were made on top of ${before}; sign only them (§ Sign).
${facts()}
Changes:
${numbered(changes)}
Return approve, head (the full head sha you read), missing (each gap), rerun_jobs («<run id>/<job id>» for each job that ran no test, as § Sign says, else []) and rationale.

${rules('Every step', 'Sign')}`

const bodyPrompt = reps => `Apply exactly these PR-body replacements to draft PR #${S.pr} on ${ORG}/${REPO} (${A.ticket}); change nothing else and read nothing else. Replacements (JSON list of {old, new}): ${JSON.stringify(reps)}
1. In one bash command under \`set -euo pipefail\`, in a fresh \`mktemp -d\` directory: fetch the body (\`gh pr view ${S.pr} -R ${ORG}/${REPO} --json body -q .body > body.md\`), write the list to reps.json, and run one python3 that checks each old occurs exactly once in body.md (else it prints every count and exits 3 before writing anything), writes new.md with each old replaced by its new in order, and checks that new.md starts with body.md's first line; then \`gh pr edit ${S.pr} -R ${ORG}/${REPO} --body-file new.md\`. If the command exits non-zero, return applied=false with its output in detail.
2. Read the body back and check each new occurs in it; applied=true only if all do.
3. Comment on the ticket: «Pipeline: ruled body replacements applied by the workflow (run ${A.run}): <n> of <n>, head <sha> unchanged.»
About 4 tool calls.

${rules('Every step')}`

// CI: conflict first, then the waiter's blocking waits; a red goes to a CI fix, at most CI_FIXES times. Returns the fix count.
async function ciGate(ph) {
  for (let k = 0; ; k++) {
    const ci = await run(`ci-wait ${ph} ${k + 1}`, 'CI', waitPrompt(), CIW, WAIT)
    S.head = ci.head || S.head
    if (ci.green) return k
    if (ci.pending) park(`CI still running after the waiter (${ph}): ${ci.summary}`)
    if (k === CI_FIXES) park(`CI red after ${CI_FIXES} fixes (${ph}): ${ci.failed.join('; ')}`)
    const fx = await run(`ci-fix ${ph} ${k + 1}`, 'Fix', ciFixPrompt(ci), FIX, BUILD)
    if (fx.preexisting_ticket) park(mainRed(fx.preexisting_ticket))
    if (said(fx.blocked)) park(fx.blocked)
    noteEdit(fx.head_before, [`CI fix: ${fx.summary}`])
    S.head = fx.head || S.head
  }
}

async function review(settled, round) {
  if (S.tier !== 'full') return { review: await run(`review r${round}`, 'Review', reviewPrompt('review', settled), REVIEW, JUDGE) }
  const [standards, spec] = await parallel(['standards', 'spec'].map(axis =>
    settle(() => run(`${axis} r${round}`, 'Review', reviewPrompt(axis, settled), REVIEW, JUDGE))))
  rethrow(standards, spec)
  return { standards, spec }
}

async function rule(label, reports, settled, round) {
  const r = await run(label, 'Review', neutralPrompt(reports, settled, round), RULING, JUDGE)
  S.head = r.head || S.head
  rulings.push(`${label}: ${r.approve ? 'approve' : r.contested ? 'contested' : `${r.required_changes.length} changes`}${r.rationale ? ` (${r.rationale.slice(0, 200)})` : ''}`)
  if (r.contested) park(`${label} contested: ${r.rationale}`)
  return r
}

// The sign reads the edits since a judge last read the head; a gap closed only by rerunning jobs that ran no test
// goes to the waiter, then the same sign runs again (retro 41b lesson 3).
async function sign(label) {
  const changes = unsigned.edits.length ? unsigned.edits : ['None: the head is the one last ruled on; check it and its CI.']
  const before = unsigned.base || S.head
  let sg = await run(label, 'Sign', signPrompt(changes, before), SIGN, JUDGE)
  if (!sg.approve && sg.rerun_jobs.length) {
    const w = await run(`${label} rerun`, 'CI', waitPrompt(sg.rerun_jobs), CIW, WAIT)
    if (w.green) sg = await run(`${label} again`, 'Sign', signPrompt(changes, before), SIGN, JUDGE)
  }
  judged()
  S.head = sg.head || S.head
  rulings.push(`${label}: ${sg.approve ? 'approved' : `${sg.missing.length} gaps`}`)
  return sg
}

// The ruled changes go to a fixer; a blocked fixer gets one re-rule (and a re-rule that approves signs as is).
async function fix(changes, settled, round, state) {
  let fx = await run(`fix r${round}`, 'Fix', fixPrompt(changes), FIX, BUILD)
  if (said(fx.blocked) && !state.reruled) {
    state.reruled = true
    const re = await rule(`neutral r${round} re-rule`, { fixer_blocked: fx.blocked, changes }, settled, round)
    if (re.approve) { noteEdit(fx.head_before, ['None ruled: the re-rule approved; sign any commit the blocked fixer left.']); return }
    settled.push({ round, required_changes: re.required_changes, rationale: re.rationale })
    changes = re.required_changes
    fx = await run(`fix r${round} re-rule`, 'Fix', fixPrompt(changes), FIX, BUILD)
  }
  if (fx.preexisting_ticket) park(mainRed(fx.preexisting_ticket))
  if (said(fx.blocked)) park(fx.blocked)
  noteEdit(fx.head_before, changes)
  S.head = fx.head || S.head
}

// When every ruled change is a plain PR-body replacement, the workflow applies them with no fixer; an old that does
// not occur exactly once goes back to the neutral once (retro rp5o lesson 3). Returns the changes left for a fixer.
async function applyBody(r, settled, round, state) {
  let reps = r.body_replacements || [], changes = r.required_changes
  if (!reps.length || reps.length !== changes.length) return changes
  let ap = await run(`body r${round}`, 'Fix', bodyPrompt(reps), BODY, WAIT)
  if (!ap.applied && !state.bodyReruled) {
    state.bodyReruled = true
    const rr = await rule(`neutral r${round} body`, { body_replacements_failed: ap.detail, changes }, settled, round)
    if (rr.approve) { noteEdit(S.head, ['None: the re-rule approved the PR as it is.']); return null }
    changes = rr.required_changes
    settled[settled.length - 1] = { round, required_changes: changes, rationale: rr.rationale }
    reps = rr.body_replacements || []
    if (!reps.length || reps.length !== changes.length) return changes
    ap = await run(`body r${round} again`, 'Fix', bodyPrompt(reps), BODY, WAIT)
  }
  if (!ap.applied) return changes
  noteEdit(S.head, changes)
  return null
}

async function ticket() {
  const resumed = !!S.pr
  const im = await run(resumed ? 'resume' : 'implement', 'Implement', resumed ? resumePrompt() : implementPrompt(), IMPL, BUILD)
  Object.assign(S, { pr: im.pr || S.pr, branch: im.branch || S.branch, head: im.head || S.head, tier: A.tier || im.tier || 'full' })
  if (said(im.question)) return { outcome: 'question', reason: im.summary, question: { text: im.question, options: im.options, pick: im.pick || null } }
  if (said(im.already_done) && !resumed) return { outcome: 'already_done', reason: im.already_done }
  if (im.preexisting_ticket) park(mainRed(im.preexisting_ticket))
  if (said(im.blocked)) park(im.blocked)
  if (!S.pr) park(`no PR opened: ${im.summary}`)

  const settled = [], state = {}
  let changes = null, early = null
  if (A.ruling && resumed) {
    changes = [`Each change the coordinator's ruling file ${A.ruling} lists, and nothing it says not to touch.`]
    settled.push({ round: 0, required_changes: changes, rationale: 'the coordinator ruled after a park' })
    rulings.push('coordinator ruling')
    await ciGate('implement')
  } else {
    // Round 1's review reads the draft's head while the waiter waits on it; a CI fix that moves the head drops that
    // review, and the round reviews the new head (retros 41a-3, rr1a-3).
    const [fixes, reports] = await parallel([settle(() => ciGate('implement')), settle(() => review(settled, 1))])
    rethrow(fixes)
    if (fixes === 0 && !(reports instanceof Error)) early = reports
  }
  for (let round = 1; round <= ROUNDS; round++) {
    S.rounds = round
    if (!changes) {
      const reports = early || await review(settled, round)
      early = null
      const r = await rule(`neutral r${round}`, reports, settled, round)
      judged()
      if (r.escalate_full && S.tier === 'light') { S.tier = 'full'; round--; continue }
      // An approve ruling reads the whole PR on a head the waiter saw green, and its comment is the sign (§ Ruling).
      if (r.approve) return ready()
      settled.push({ round, required_changes: r.required_changes, rationale: r.rationale })
      changes = await applyBody(r, settled, round, state)
    }
    if (changes) await fix(changes, settled, round, state)
    await ciGate(`r${round}`)
    const sg = await sign(`sign r${round}`)
    if (sg.approve) return ready()
    if (round === ROUNDS) park(`sign gaps after ${ROUNDS} rounds: ${sg.missing.join('; ')}`)
    changes = sg.missing
  }
  park('the rounds ended without a sign')
}

const ready = () => ({ outcome: 'ready', reason: `draft PR #${S.pr} is green and signed on ${S.head}` })

function brief() {
  const missing = ['Every step', 'Budgets', 'Claim', 'Graph first', 'Resume', 'Test first', 'Static gates', 'Draft PR', 'CI',
    'Review', 'Ruling', 'Fix', 'Sign', 'Questions', 'Ticket shapes', 'Repo notes'].filter(n => !RULES[n])
  if (!REPO) return 'args.ticket is not APS-Conecta/<repo>#<n>'
  if (!A.work || !A.run || !A.repo || !A.identity) return 'args lack work, run, repo or identity'
  if (missing.length) return `args.rules lacks ${missing.join(', ')}`
  return null
}

const bad = brief()
log(`${A.ticket || 'no ticket'}: ${bad ? 'bad brief' : 'starts'}`)
const out = bad ? { outcome: 'parked', reason: `bad brief: ${bad}` }
  : await ticket().catch(e => { if (e instanceof Park) return { outcome: 'parked', reason: e.message }; throw e })
log(`${A.ticket}: ${out.outcome}${S.pr ? ` (PR #${S.pr})` : ''}: ${out.reason || ''}`)
return {
  outcome: out.outcome,
  ticket: A.ticket || null,
  pr: S.pr || null,
  head: S.head || null,
  tier: S.tier,
  rounds: S.rounds,
  ruling: rulings.length ? rulings.join('; ') : null,
  reason: out.reason || null,
  question: out.question || null,
  tool_calls: null,
}
