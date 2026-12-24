// SPDX-FileCopyrightText: 2026 APS Conecta
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// queue [repo | spec | ticket ...]: the ready frontier and the lane plan, as JSON (APS-Conecta/.github#58, #80):
//   {frontier: [{ticket, title, kind, spec, mode, merge, lock, touches}], running: [ticket], lanes: [ticket],
//    signed: [{ticket, pr}], skipped: [{ticket, reason}]}
// An argument narrows the queue: a repo (`farmacia`) or refs (`farmacia#3`, `APS-Conecta/farmacia#3`, comma or space
// separated); a ref keeps that ticket and the tickets whose spec it is.
// Hold file, $APS_PIPELINE_WORK/holds (default ~/aps-pipeline/holds), shared by every session on the box: one
// `<repo | ticket> · <who> · <why>` per line, for a question waiting for its answer, a park being ruled, or a fence
// (a release round, hand work). Its repos' tickets and its tickets are skipped and hold no lane; the session that
// wrote a line removes it.
//
// Repo table, ../repos.json: each repo's mode (auto: worked and merged; drafts: worked to a signed draft PR; skip: not
// worked), merge method (squash | merge | rebase) and instance lock name, plus laneCap (never more than 5).
// To change how a repo is treated, change its "mode" there in a PR on this repo. A repo missing from it is skipped.
//
// Frontier: open issues labelled ready-for-agent across the org (a claim keeps the label), minus, each with its reason:
// specs (sub-issues, or a "Spec:" title); tickets a live run claims (`claimed`: ./run.mjs's claims(), every
// session's) or the hold file names; tickets with an open blocker (native dependencies; the body's "Blocked by" line or section only
// when there are none); a drafts ticket whose open closing PR a "Pipeline sign: approved" ticket comment names by its
// head sha (first 7 characters).
// Order: kind, then the spec's age (a ticket without one counts its own), then the ticket's age, since to-tickets
// publishes tickets in blocked-by order. Kind: the label bug, enhancement or documentation; else the title's
// Conventional prefix: fix or bug -> bug, docs -> docs, anything else -> enhancement.
//
// Touches line: one body line `Touches: <entry>, <entry>, ...` (bold, a list marker and backticks allowed), each entry
// a repo path or a named area, e.g. `Touches: lib/Export/, src/export.js, the CSV dialect`. An entry covers itself and
// everything under it; a glob covers what starts with the text before its first `*`.
// Lanes: the claimed tickets are `running` and hold lanes; new `lanes` take the frontier in order while running plus
// new stay within the cap. Two tickets of one repo, running or new, share the lanes only when both have the line, no
// entry of one covers an entry of the other, and neither names a serialized file (CHANGELOG, migrations, release
// metadata, lockfiles). A ticket with an open closing PR holds its Touches the same way until the PR merges, so a
// signed, parked or held PR keeps its files. A lane ticket whose open closing PR is signed on its head goes to `signed` instead (the
// coordinator's last look), and the next ticket takes the lane.

import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import { claims, fullRef, readHolds } from './run.mjs'

const exec = promisify(execFile)
const ORG = 'APS-Conecta'
const TABLE = new URL('../repos.json', import.meta.url)
const FIXTURE = new URL('../../tests/pipeline/queue/issues.json', import.meta.url)

// The one place gh runs: `gh api <path>` with -f/-F fields, parsed as JSON. The self-test swaps it.
export async function gh(path, { fields = {}, paginate = false } = {}) {
  const args = ['api', ...(paginate ? ['--paginate', '--slurp'] : []), ...(path === 'graphql' ? [] : ['-X', 'GET']), path]
  for (const [k, v] of Object.entries(fields)) args.push(typeof v === 'number' ? '-F' : '-f', `${k}=${v}`)
  return JSON.parse((await exec('gh', args, { maxBuffer: 64 << 20 })).stdout)
}

const ticket = i => {
  const repo = i.repository_url.split('/').pop()
  const parent = i.parent_issue_url?.match(/repos\/(.+)\/issues\/(\d+)$/)
  return {
    ref: `${ORG}/${repo}#${i.number}`, repo, number: i.number, title: i.title, body: i.body || '', created: i.created_at,
    labels: (i.labels || []).map(l => l.name), spec: parent ? `${parent[1]}#${parent[2]}` : null,
    subIssues: i.sub_issues_summary?.total || 0, native: i.issue_dependencies_summary || {},
  }
}

// Refs on the body's "Blocked by" line, or under a "Blocked by" heading up to the next heading.
function blockedByLine({ body, repo }) {
  const lines = body.split('\n')
  const i = lines.findIndex(l => /^[\s>*-]*(#+\s*)?(\*\*)?blocked by\b/i.test(l))
  if (i < 0) return []
  const end = /^\s*#/.test(lines[i]) ? lines.findIndex((l, j) => j > i && /^\s*#/.test(l)) : i + 1
  const text = lines.slice(i, end < 0 ? undefined : end).join('\n')
  return [...text.matchAll(/(?:([\w-]+)\/)?([\w.-]*)#(\d+)/g)].map(m => `${m[1] || ORG}/${m[2] || repo}#${m[3]}`)
}

const kind = ({ labels, title }) =>
  labels.includes('bug') ? 'bug' : labels.includes('enhancement') ? 'enhancement' : labels.includes('documentation') ? 'docs'
    : /^(fix|bug)[(!:]/i.test(title) ? 'bug' : /^docs[(!:]/i.test(title) ? 'docs' : 'enhancement'

// The entries of the body's Touches line, or null when it has none.
function touches({ body }) {
  const line = body.match(/^[\s>*-]*Touches\**:\**(.*)$/im)
  const list = line ? line[1].split(',').map(e => e.replace(/`/g, '').trim()).filter(Boolean) : []
  return list.length ? list : null
}

const SERIALIZED = /(^|\/)(CHANGELOG[^/]*|migrations?(\/.*)?|appinfo\/info\.xml|\.?release-please[^/]*\.json|package-lock\.json|composer\.lock|yarn\.lock|pnpm-lock\.yaml|[^/]*\.lock)$/i

// An entry covers itself and what lies under it; a glob, whatever starts with the text before its first `*`.
const entry = s => {
  const p = s.replace(/^\.?\//, ''), star = p.indexOf('*')
  return star < 0 ? { p: p.replace(/\/+$/, ''), glob: false } : { p: p.slice(0, star), glob: true }
}
const covers = (e, x) => x === e.p || x.startsWith(e.p + '/') || (e.glob && x.startsWith(e.p))

// Two tickets of one repo share the lanes only when both name what they touch, apart, and no serialized file.
function apart(a, b) {
  if (!a.touches || !b.touches) return false
  const [ea, eb] = [a.touches.map(entry), b.touches.map(entry)]
  if ([...ea, ...eb].some(e => SERIALIZED.test(e.p))) return false
  return !ea.some(x => eb.some(y => covers(x, y.p) || covers(y, x.p)))
}

const SIGNS = `query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { issue(number: $number) {
  closedByPullRequestsReferences(first: 10) { nodes { number headRefOid } } comments(last: 100) { nodes { body } } } } }`

// The open PR closing the ticket that a "Pipeline sign: approved" ticket comment names by its head sha.
async function signedPr(api, t) {
  if (t.signed !== undefined) return t.signed
  const { data } = await api('graphql', { fields: { query: SIGNS, owner: ORG, name: t.repo, number: t.number } })
  const { closedByPullRequestsReferences: prs, comments } = data.repository.issue
  const signs = comments.nodes.map(c => c.body).filter(b => b.startsWith('Pipeline sign: approved'))
  t.signed = prs.nodes.find(p => signs.some(b => b.includes(p.headRefOid.slice(0, 7))))?.number ?? null
  return t.signed
}

const OPEN_PRS = `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) {
  pullRequests(states: OPEN, first: 100) { nodes { closingIssuesReferences(first: 10) { nodes { number } } } } } }`

// The numbers of a repo's tickets that an open PR closes: each holds what it touches until its PR merges.
async function prTickets(api, repo) {
  const { data } = await api('graphql', { fields: { query: OPEN_PRS, owner: ORG, name: repo } })
  return new Set(data.repository.pullRequests.nodes.flatMap(p => p.closingIssuesReferences.nodes.map(i => i.number)))
}

export const loadTable = async () => JSON.parse(await readFile(TABLE, 'utf8'))
export const laneCap = table => Math.min(table.laneCap, 5)

// Repos and refs, comma or space separated, in full: `farmacia#3` -> `APS-Conecta/farmacia#3`, a repo by its name.
const refs = args => args.flatMap(a => a.split(',')).filter(Boolean).map(fullRef)

// Open ready-for-agent issues across the org, as tickets, narrowed by a repo or refs (see the header).
export async function readyTickets(api = gh, narrow = []) {
  const q = `org:${ORG} label:ready-for-agent is:open is:issue archived:false`
  const only = refs(narrow)
  return (await api('search/issues', { fields: { q, per_page: 100 }, paginate: true })).flatMap(p => p.items).map(ticket)
    .filter(t => !only.length || only.some(a => a === t.repo || a === t.ref || a === t.spec))
}

// Why a ticket is never worked (its repo has no row or is in skip mode, or it is a spec), else null.
export const unworkable = (t, table) => !table.repos[t.repo] ? 'repo not in repos.json'
  : table.repos[t.repo].mode === 'skip' ? 'repo mode skip' : t.subIssues || /^spec:/i.test(t.title) ? 'spec' : null

export async function buildQueue({ gh: api = gh, table, narrow = [], claimed = new Set(), held = new Map() } = {}) {
  table ??= await loadTable()
  const tickets = await readyTickets(api, narrow)
  const seen = new Map(tickets.map(t => [t.ref, { state: 'open', created_at: t.created }]))
  const issue = ref => {
    if (!seen.has(ref)) seen.set(ref, api(`repos/${ref.replace('#', '/issues/')}`))
    return seen.get(ref)
  }
  const why = async t => {
    const never = unworkable(t, table)
    if (never) return never
    const repo = table.repos[t.repo]
    if (claimed.has(t.ref)) return 'claimed by a live run'
    const hold = held.get(t.ref) ?? held.get(t.repo)
    if (hold) return `held: ${hold}`
    if (t.native.total_blocked_by) {
      if (t.native.blocked_by) return `blocked by native dependencies (${t.native.blocked_by} open)`
    } else for (const b of blockedByLine(t)) if ((await issue(b)).state !== 'closed') return `blocked by ${b} (Blocked by line)`
    const pr = repo.mode === 'drafts' && await signedPr(api, t)
    return pr ? `drafts PR #${pr} signed on its head` : null
  }
  const reasons = await Promise.all(tickets.map(why))
  const skipped = tickets.flatMap((t, i) => reasons[i] ? [{ ticket: t.ref, reason: reasons[i] }] : [])
  const frontier = tickets.filter((t, i) => !reasons[i])
  const KINDS = ['bug', 'enhancement', 'docs']
  await Promise.all(frontier.map(async t => {
    Object.assign(t, { kind: kind(t), touches: touches(t) })
    t.rank = [KINDS.indexOf(t.kind), t.spec ? (await issue(t.spec)).created_at : t.created, t.created, t.ref]
  }))
  frontier.sort((a, b) => { const i = a.rank.findIndex((x, j) => x !== b.rank[j]); return i < 0 ? 0 : a.rank[i] < b.rank[i] ? -1 : 1 })
  const running = await Promise.all([...claimed].map(async ref => {
    const t = tickets.find(x => x.ref === ref) ?? ticket(await api(`repos/${ref.replace('#', '/issues/')}`))
    return { ...t, touches: touches(t) }
  }))
  const withPr = Object.fromEntries(await Promise.all([...new Set(frontier.map(t => t.repo))].map(async r => [r, await prTickets(api, r)])))
  const holding = tickets.filter(t => withPr[t.repo]?.has(t.number) && !claimed.has(t.ref)).map(t => ({ ...t, touches: touches(t) }))
  const lanes = [], signed = []
  for (const t of frontier) {
    if (running.length + lanes.length >= laneCap(table)) break
    if (![...running, ...lanes, ...holding].every(u => u.repo !== t.repo || u.ref === t.ref || apart(t, u))) continue
    const pr = await signedPr(api, t)
    if (pr) signed.push({ ticket: t.ref, pr }); else lanes.push(t)
  }
  return {
    frontier: frontier.map(({ ref, title, kind, spec, repo, touches }) => ({ ticket: ref, title, kind, spec, ...table.repos[repo], touches })),
    running: running.map(t => t.ref),
    lanes: lanes.map(t => t.ref),
    signed,
    skipped,
  }
}

export const commands = {
  async queue(args) {
    console.log(JSON.stringify(await buildQueue({ narrow: args, claimed: claims(), held: readHolds() }), null, 2))
    return 0
  },
}

// The fixture stands in for gh: the search, single issues (a searched one too), and the signs GraphQL read.
function fakeGh(fx) {
  return async (path, { fields = {} } = {}) => {
    if (path === 'search/issues') return [{ items: fx.search }]
    const m = path.match(/^repos\/(.+)\/issues\/(\d+)$/)
    const hit = m && (fx.issues[`${m[1]}#${m[2]}`] || fx.search.find(i => i.repository_url.endsWith(`/repos/${m[1]}`) && i.number === +m[2]))
    if (hit) return hit
    if (path === 'graphql' && fields.query.includes('pullRequests(')) {
      const nodes = (fx.openPrs?.[`${fields.owner}/${fields.name}`] || []).map(n => ({ closingIssuesReferences: { nodes: [{ number: n }] } }))
      return { data: { repository: { pullRequests: { nodes } } } }
    }
    if (path === 'graphql') {
      const empty = { closedByPullRequestsReferences: { nodes: [] }, comments: { nodes: [] } }
      return { data: { repository: { issue: fx.signs[`${fields.owner}/${fields.name}#${fields.number}`] || empty } } }
    }
    throw new Error(`unexpected gh call: ${path}`)
  }
}

export async function selfTest() {
  const gh = fakeGh(JSON.parse(await readFile(FIXTURE, 'utf8')))
  // The real table, with buscador-documental pinned to drafts and territorio to skip: the cases don't follow live modes.
  const real = await loadTable()
  const bd = { ...real.repos['buscador-documental'], mode: 'drafts' }
  const table = { ...real, repos: { ...real.repos, 'buscador-documental': bd, territorio: { ...real.repos.territorio, mode: 'skip' } } }
  const run = (opts = {}) => buildQueue({ gh, table: { ...table, laneCap: 5 }, ...opts })
  const reasons = q => Object.fromEntries(q.skipped.map(s => [s.ticket, s.reason]))
  const all = await run()
  const why = reasons(all)

  // A spec (sub-issues, or a "Spec:" title) is never queued.
  assert.equal(why['APS-Conecta/farmacia#1'], 'spec')
  assert.equal(why['APS-Conecta/documentation#51'], 'spec')

  // An open blocker holds a ticket: native first; the body's "Blocked by" line only when there are none.
  assert.equal(why['APS-Conecta/farmacia#2'], 'blocked by native dependencies (1 open)')
  assert.equal(why['APS-Conecta/farmacia#5'], 'blocked by APS-Conecta/aps-common#7 (Blocked by line)')
  const queued = all.frontier.map(f => f.ticket)
  assert.ok(queued.includes('APS-Conecta/farmacia#3'), 'closed native blockers win over an open body line')
  assert.ok(queued.includes('APS-Conecta/farmacia#6'), 'a closed Blocked by line holds nothing')

  // A skip repo (territorio, pinned above) and a repo outside the table are skipped; buscador-documental is drafts.
  assert.equal(why['APS-Conecta/territorio#20'], 'repo mode skip')
  assert.equal(why['APS-Conecta/pwm#1'], 'repo not in repos.json')
  assert.deepEqual(all.frontier.find(f => f.ticket === 'APS-Conecta/buscador-documental#31'),
    { ticket: 'APS-Conecta/buscador-documental#31', title: 'Chunker', kind: 'enhancement', spec: null, mode: 'drafts',
      merge: 'squash', lock: 'buscador-documental-instance', touches: ['buscador/chunk/'] })

  // A drafts ticket whose open PR has "Pipeline sign: approved" on its head is skipped; a sign on an older head is not.
  assert.equal(why['APS-Conecta/buscador-documental#30'], 'drafts PR #40 signed on its head')

  // Order: bugs, enhancements, docs (labels, else the title's prefix); then the oldest spec, then the oldest ticket.
  assert.deepEqual(queued, ['aps-common#14', 'farmacia#4', 'aps-common#12', 'farmacia#3', 'farmacia#10', 'farmacia#13',
    'aps-common#11', 'buscador-documental#31', 'documentation#50', 'farmacia#6'].map(r => `APS-Conecta/${r}`))

  // Lanes, cap 5: farmacia#10 overlaps farmacia#3 (lib/Export/), farmacia#13 names CHANGELOG.md, aps-common#11 has
  // no Touches line; the cap then stops documentation#50 and farmacia#6. A cap of 1 takes the head.
  assert.deepEqual(all.lanes, ['aps-common#14', 'farmacia#4', 'aps-common#12', 'farmacia#3', 'buscador-documental#31']
    .map(r => `APS-Conecta/${r}`))
  assert.deepEqual((await buildQueue({ gh, table: { ...table, laneCap: 1 } })).lanes, ['APS-Conecta/aps-common#14'])

  // A repo, a spec or a ticket list narrows the queue.
  const only = async narrow => { const q = await run({ narrow }); return [q.frontier.map(f => f.ticket), reasons(q)] }
  assert.deepEqual(await only(['aps-common']),
    [['APS-Conecta/aps-common#14', 'APS-Conecta/aps-common#12', 'APS-Conecta/aps-common#11'], {}])
  assert.deepEqual(await only(['APS-Conecta/farmacia#1']), [['APS-Conecta/farmacia#3'],
    { 'APS-Conecta/farmacia#1': 'spec', 'APS-Conecta/farmacia#2': 'blocked by native dependencies (1 open)' }])
  assert.deepEqual(await only(['documentation#50,farmacia#4']), [['APS-Conecta/farmacia#4', 'APS-Conecta/documentation#50'], {}])

  // A ticket a live run claims (run.mjs supplies the set) keeps ready-for-agent, so the search still finds it: it
  // is skipped, and it holds a lane. farmacia#10 overlaps the running farmacia#3 (lib/Export/), so it waits; running
  // plus new lanes stay within the cap.
  const claimed = await run({ claimed: new Set(['APS-Conecta/farmacia#3']) })
  assert.equal(reasons(claimed)['APS-Conecta/farmacia#3'], 'claimed by a live run')
  assert.ok(!claimed.frontier.some(f => f.ticket === 'APS-Conecta/farmacia#3'))
  assert.deepEqual([claimed.running, claimed.lanes], [['APS-Conecta/farmacia#3'],
    ['aps-common#14', 'farmacia#4', 'aps-common#12', 'buscador-documental#31'].map(r => `APS-Conecta/${r}`)])
  // A running ticket outside the narrowed queue still counts against the cap.
  const narrowed = await buildQueue({ gh, table: { ...table, laneCap: 2 }, narrow: ['aps-common'], claimed: new Set(['APS-Conecta/farmacia#4']) })
  assert.deepEqual([narrowed.running, narrowed.lanes], [['APS-Conecta/farmacia#4'], ['APS-Conecta/aps-common#14']])

  // The cap is repos.json's laneCap (3, spec APS-Conecta/.github#80), never more than 5.
  assert.equal(laneCap(real), 3)
  assert.equal((await buildQueue({ gh, table: { ...table, laneCap: 9 } })).lanes.length, 5)

  // A held ticket, and every ticket of a held repo, is skipped with its reason and holds no lane (the hold file).
  const holds = readHolds('farmacia#4 · session A · question waiting\n\nAPS-Conecta/aps-common · release round · tags not cut\n')
  assert.deepEqual([...holds], [['APS-Conecta/farmacia#4', 'question waiting (session A)'], ['aps-common', 'tags not cut (release round)']])
  const held = await run({ held: holds })
  assert.equal(reasons(held)['APS-Conecta/farmacia#4'], 'held: question waiting (session A)')
  assert.equal(reasons(held)['APS-Conecta/aps-common#14'], 'held: tags not cut (release round)')
  assert.ok(!held.lanes.some(l => /farmacia#4|aps-common/.test(l)), 'a held ticket takes no lane')
  assert.deepEqual([...readHolds('ia#3\nia#5 ·s·  why · with a dot')], [['APS-Conecta/ia#3', 'no reason given (unknown)'],
    ['APS-Conecta/ia#5', 'why · with a dot (s)']])

  // A ticket with an open closing PR holds what it touches until the PR merges, run or no run: farmacia#10's open PR
  // keeps farmacia#3 (lib/Export/) out of the lanes, and farmacia#10 itself may resume from its PR.
  const open = JSON.parse(await readFile(FIXTURE, 'utf8'))
  open.openPrs = { 'APS-Conecta/farmacia': [10] }
  assert.deepEqual((await buildQueue({ gh: fakeGh(open), table: { ...table, laneCap: 5 } })).lanes,
    ['aps-common#14', 'farmacia#4', 'aps-common#12', 'farmacia#10', 'buscador-documental#31'].map(r => `APS-Conecta/${r}`))

  // An auto ticket whose open PR carries the sign on its head takes no lane: it is listed in signed, for the
  // coordinator's last look (it kept ready-for-agent, so the search finds it), and the next ticket takes the lane.
  const signs = JSON.parse(await readFile(FIXTURE, 'utf8'))
  signs.signs['APS-Conecta/aps-common#12'] = signs.signs['APS-Conecta/buscador-documental#30']
  const signed = await buildQueue({ gh: fakeGh(signs), table: { ...table, laneCap: 5 } })
  assert.deepEqual([signed.signed, signed.lanes], [[{ ticket: 'APS-Conecta/aps-common#12', pr: 40 }],
    ['aps-common#14', 'farmacia#4', 'farmacia#3', 'buscador-documental#31', 'documentation#50'].map(r => `APS-Conecta/${r}`)])
}
