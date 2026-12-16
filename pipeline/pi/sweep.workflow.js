// SPDX-FileCopyrightText: 2026 APS Conecta
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The sweep run (APS-Conecta/.github#64, spec #57): GLM re-checks a batch of old ready tickets against today's code,
// one aps-worker agent per ticket, one at a time (a run is one lane). It changes nothing on GitHub or in any repo.
// ../lib/sweep.mjs starts it through the driver, reads what it returns and runs it in its self-test.
//
// args, baked in by the driver's wrapper: ticket (the tracking issue), run, agent ({agentType, model, effort}: every
// agent() call's) and brief, a JSON text:
//   {graph: the org graph's graph.json or null, tickets: [{ticket, owner, repo, number, title, checkout, sha}]}
//   where checkout is a read-only clone of the ticket's repo at sha, the head of its default branch.
// Returns one record per ticket, in order: {ticket, verdict: valid | done | outdated | needs_triage, evidence, touches,
// note}, which ../lib/sweep.mjs checks. An agent with no result (it died, missed its schema or hit a limit) gives
// needs_triage with the note "sweep agent failed".
export const meta = {
  name: 'aps-sweep',
  description: "APS pipeline sweep (APS-Conecta/.github#64): GLM re-checks old ready tickets against today's code",
  phases: [{ title: 'Sweep', detail: 'one read-only check per ticket, one at a time' }],
}

const { graph, tickets } = JSON.parse(args.brief)
const str = { type: 'string' }
const SCHEMA = {
  type: 'object',
  properties: { verdict: { type: 'string', enum: ['valid', 'done', 'outdated', 'needs_triage'] }, evidence: str, touches: str, note: str },
  required: ['verdict', 'evidence', 'touches', 'note'],
}

const brief = ({ ticket, owner, repo, number: n, title, checkout, sha }) => `You check one old APS Conecta ticket against today's code, for the pipeline's one-time sweep. Read only: change nothing in any repo or on GitHub (no edit, commit, push, comment, label, close or PR).

Ticket: ${ticket}, «${title}». Read it with its comments: \`unset GITHUB_TOKEN GH_TOKEN; gh issue view ${n} -R ${owner}/${repo} --comments\`.
Code: ${checkout}, a clone of the repo's default branch at ${sha}. Read it with git grep, git log and your read tools; write nothing there.
${graph ? `Graph first: before reading files, ask the org graph where the ticket's area lives: \`graphify query "<question>" --graph ${graph}\` (and \`graphify explain "<node>"\` with the same --graph).` : 'Find the code with git grep.'}
Merged work that may already do it: \`unset GITHUB_TOKEN GH_TOKEN; gh pr list -R ${owner}/${repo} --state merged --search "${n}" --json number,title,url\` and \`git -C ${checkout} log --oneline -i --grep "#${n}"\`.

Verdict:
- valid: what the ticket asks is still missing, and it still fits the code as it is;
- done: the code already does what the ticket asks;
- outdated: the ticket no longer applies as written: what it names was removed or replaced, or a later decision overrode it;
- needs_triage: the ticket is unclear, too big for one PR, or you cannot tell.

Return:
- verdict;
- evidence: for valid, done and outdated, where the code shows it, as \`${sha.slice(0, 7)}:<path>:<line>\` (the path from the repo root; a range as <line>-<line>), or the URL of the merged PR or commit; several separated by spaces. For valid, point at the code the change would start from. For needs_triage, the same or "";
- touches: for valid, the line the ticket gets for lane planning, \`Touches: <entry>, <entry>\`, each entry a repo path the change would edit (a file, or a directory ending in /); else "";
- note: one or two sentences on why; for needs_triage, what a person must settle.`

const records = []
for (const t of tickets) {
  const r = await agent(brief(t), { label: `sweep ${t.repo}#${t.number}`, phase: 'Sweep', ...args.agent, schema: SCHEMA })
    .catch(() => null)
  records.push(r ? { ticket: t.ticket, verdict: r.verdict, evidence: r.evidence, touches: r.touches, note: r.note }
    : { ticket: t.ticket, verdict: 'needs_triage', evidence: '', touches: '', note: 'sweep agent failed' })
  log(`${t.ticket}: ${records.at(-1).verdict}`)
}
return records
