// SPDX-FileCopyrightText: 2026 APS Conecta
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The ticket runs (spec APS-Conecta/.github#80): the session starts each ticket as one Claude Workflow run.
//
//   start <ticket> <brief-file> [--over-cap]         claim the ticket, write the run's script; print {run, script}
//   end <run> <result-file> <workflow-run-id>        store the Workflow's return value as the run's result record
//                                                    (./record.mjs) with its tokens by role, release the claim
//   result <run>                                     the run's result record
//   status [run]                                     {run, ticket, status} per line: running | ended | dead | unknown
//
// Each run lives in $APS_PIPELINE_RUNS/<run>/ (default $APS_PIPELINE_WORK/runs; APS_PIPELINE_WORK defaults to
// ~/aps-pipeline): brief.md, ticket.workflow.js, claim.json until end, value.json (the Workflow's value, which the
// session writes), then result.json.
// ticket.workflow.js is ../ticket.workflow.js with its input baked in ({ticket, owner, repo, number, brief, run, rules,
// slow}; rules: the text of ../rules.md; slow: the repo's `slow` check names in ../repos.json, else []): the session
// runs it by the Workflow tool's scriptPath, so the input never passes through the session's own output.
// claim.json {ticket, run, pid, started}: pid is the nearest ancestor of `start` that runs Claude Code (the session
// whose Workflow runs the ticket) and started its start time (/proc/<pid>/stat field 22). A claim is live while both
// match: a session's Workflows stop with it, and a reused pid has another start time. claims() lists the tickets of
// live claims from every session: the queue's claimed set. start refuses a ticket that a live claim or the hold
// file names (readHolds; ./queue.mjs reads the same file), and one past the lane cap: it counts again once its claim
// is written, so of two sessions that take the last lane at once at least one withdraws, leaving no run behind.
// --over-cap skips the cap, for a run the owner allows more lanes.
// end's tokens sum each agent log of the Workflow run (<claude>/projects/*/*/subagents/workflows/<id>/agent-*.jsonl,
// each with a .meta.json naming its label and phase) by role, as {in, cached, out}: `cached` counts cache reads, `in`
// new input and cache writes.
// A missing or invalid result parks the run; its reason names fields, never the model's text.

import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseRef, validate } from './record.mjs'
import { runWorkflow, setEnv } from './test-kit.mjs'

const SCRIPT = fileURLToPath(new URL('../ticket.workflow.js', import.meta.url))
const RULES = fileURLToPath(new URL('../rules.md', import.meta.url))
const TABLE = new URL('../repos.json', import.meta.url)
const INPUT = 'const input = args || {}'
const ORG = 'APS-Conecta'

export const workDir = () => process.env.APS_PIPELINE_WORK || join(homedir(), 'aps-pipeline')
const runs = () => process.env.APS_PIPELINE_RUNS || join(workDir(), 'runs')
const dir = run => join(runs(), run)
const has = (run, file) => existsSync(join(dir(run), file))
const read = (run, file) => JSON.parse(readFileSync(join(dir(run), file), 'utf8'))
const json = v => JSON.stringify(v, null, 2) + '\n'
const parse = line => { try { return JSON.parse(line) } catch { return null } }
// /proc/<pid>/stat after the command name, split: field 4 (ppid) is [1], field 22 (start time) is [19].
const stat = pid => { try { const s = readFileSync(`/proc/${pid}/stat`, 'utf8'); return s.slice(s.lastIndexOf(')') + 2).split(' ') } catch { return null } }
const cmdline = pid => { try { return readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0') } catch { return [] } }
const startTime = pid => stat(pid)?.[19] ?? null
const live = c => c.started !== null && startTime(c.pid) === c.started

// A repo or ticket as the queue and the hold file name it: `farmacia#3` -> `APS-Conecta/farmacia#3`, a repo by its name.
export const fullRef = a => a.includes('#') ? (a.includes('/') ? a : `${ORG}/${a}`) : a.replace(`${ORG}/`, '')

// The hold file ($APS_PIPELINE_WORK/holds), shared by every session, as a map: repo or ticket -> `<why> (<who>)`.
export const readHolds = (text = existsSync(join(workDir(), 'holds')) ? readFileSync(join(workDir(), 'holds'), 'utf8') : '') =>
  new Map(text.split('\n').filter(l => l.trim()).map(l => {
    const [what, who, ...why] = l.split(/\s*·\s*/).map(x => x.trim())
    return [fullRef(what), `${why.join(' · ') || 'no reason given'} (${who || 'unknown'})`]
  }))

// A Claude Code process by its argv: `claude`, a process title that starts with it (`claude bg-spare`), or the npm cli.
export const isClaude = argv => argv.slice(0, 2).some(a => /^claude(\s|$)/.test(basename(a)) || a.includes('claude-code'))

// The Claude Code process this command runs under: the claim's owner.
export function session(pid = process.ppid) {
  for (let n = 0; pid > 1 && n < 30; n++, pid = Number(stat(pid)?.[1])) {
    if (isClaude(cmdline(pid))) return { pid, started: startTime(pid) }
  }
  throw new Error('start runs under no Claude Code process: run it from the session that runs the Workflow')
}

export const laneCap = table => Math.min(table.laneCap, 10)

export function start(ticket, brief, owner = session(), cap = laneCap(JSON.parse(readFileSync(TABLE, 'utf8')))) {
  const ref = parseRef(ticket)
  if (!ref) throw new Error(`a ticket reads owner/repo#n, not ${ticket}`)
  const held = readHolds(), hold = held.get(ticket) ?? held.get(ref.repo)
  if (hold || claims().has(ticket)) throw new Error(`${ticket} is ${hold ? `held: ${hold}` : 'claimed by a live run'}`)
  const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14)
  const run = `${ref.repo.replace(/^[^A-Za-z0-9]+/, '')}-${ref.number}-${stamp}-${randomBytes(2).toString('hex')}`
  const d = dir(run), script = join(d, 'ticket.workflow.js')
  const slow = JSON.parse(readFileSync(TABLE, 'utf8')).repos[ref.repo]?.slow || []
  const baked = bake(readFileSync(SCRIPT, 'utf8'), { ticket, ...ref, brief, run, rules: readFileSync(RULES, 'utf8'), slow })
  mkdirSync(d, { recursive: true })
  writeFileSync(join(d, 'brief.md'), brief)
  writeFileSync(script, baked)
  writeFileSync(join(d, 'claim.json'), json({ ticket, run, ...owner }))
  if (claims().size > cap) {
    rmSync(d, { recursive: true })
    throw new Error(`${ticket} finds no free lane: ${cap} are taken`)
  }
  return { run, script }
}

// The ticket workflow with the run's input baked in. The Workflow tool wants the script to begin with its meta, so
// the header comment stays in the source.
export function bake(source, input) {
  assert.ok(source.split(INPUT).length === 2 && source.includes('export const meta'), `the ticket workflow must hold its meta and "${INPUT}" once`)
  return source.slice(source.indexOf('export const meta')).replace(INPUT, () => `const input = ${JSON.stringify(input)}`)
}

const list = () => existsSync(runs()) ? readdirSync(runs()).filter(r => has(r, 'claim.json') || has(r, 'result.json')).sort() : []
export const claims = () => new Set(list().map(r => { try { return read(r, 'claim.json') } catch { return null } }).filter(c => c && live(c)).map(c => c.ticket))
export const status = run => has(run, 'result.json') ? 'ended' : !has(run, 'claim.json') ? 'unknown'
  : live(read(run, 'claim.json')) ? 'running' : 'dead'

// An agent's role, from its label and phase (../ticket.workflow.js names them).
export const role = ({ workflowPhase: p, description: l = '' }) => p === 'Implement' ? 'implement' : p === 'CI' ? 'ci' : p === 'Sign' ? 'sign'
  : p === 'Fix' ? (l.startsWith('body') ? 'body' : 'fix') : l.startsWith('neutral') ? 'ruling' : 'review'

export function tokens(workflowRun, root = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects')) {
  const subdirs = d => existsSync(d) ? readdirSync(d, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => join(d, e.name)) : []
  const at = subdirs(root).flatMap(subdirs).map(s => join(s, 'subagents', 'workflows', workflowRun)).find(d => existsSync(d))
  if (!at) return null
  const out = {}
  for (const f of readdirSync(at).filter(f => f.endsWith('.meta.json')).sort()) {
    const log = join(at, f.replace(/\.meta\.json$/, '.jsonl'))
    // A message is logged once per streamed chunk; its last line holds the final usage.
    const last = new Map((existsSync(log) ? readFileSync(log, 'utf8').split('\n') : []).map(parse)
      .filter(e => e?.message?.usage).map(e => [e.message.id, e.message.usage]))
    const t = out[role(JSON.parse(readFileSync(join(at, f), 'utf8')))] ??= { in: 0, cached: 0, out: 0 }
    for (const u of last.values()) {
      t.in += (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0)
      t.cached += u.cache_read_input_tokens ?? 0
      t.out += u.output_tokens ?? 0
    }
  }
  return out
}

export function end(run, text, workflowRun) {
  if (!has(run, 'claim.json')) throw new Error(`run ${run} has no claim: it ended already, or never started`)
  const { ticket } = read(run, 'claim.json')
  let value
  try { value = validate(JSON.parse(text), { workflow: true }) } catch (e) {
    value = { reason: !text.trim() ? 'no result' : e instanceof SyntaxError ? 'unparseable result' : e.message }
  }
  const record = validate({ outcome: 'parked', ticket, pr: null, sha: null, tier: null, rounds: 0, ruling: '', reason: null,
    question: null, ...value, ticket, tokens: tokens(workflowRun) || {} })
  writeFileSync(join(dir(run), 'result.json'), json(record))
  rmSync(join(dir(run), 'claim.json'))
  return record
}

const usage = use => { console.error(`usage: aps-pipeline.mjs ${use}`); return 2 }
export const commands = {
  async start([ticket, brief, over]) {
    if (!brief || (over && over !== '--over-cap')) return usage('start <ticket> <brief-file> [--over-cap]')
    console.log(JSON.stringify(start(ticket, readFileSync(brief, 'utf8'), undefined, over ? Infinity : undefined)))
    return 0
  },
  async end([run, file, workflowRun]) {
    if (!workflowRun) return usage('end <run> <result-file> <workflow-run-id>')
    const record = end(run, existsSync(file) ? readFileSync(file, 'utf8') : '', workflowRun)
    if (!Object.keys(record.tokens).length) console.error(`end: no agent logs for ${workflowRun}; tokens left empty`)
    console.log(json(record).trim())
    return 0
  },
  async result([run]) {
    if (!run) return usage('result <run>')
    if (!has(run, 'result.json')) { console.error(`run ${run} has no result: ${status(run)}`); return 1 }
    console.log(json(read(run, 'result.json')).trim())
    return 0
  },
  async status([run]) {
    for (const r of run ? [run] : list()) {
      const file = ['result.json', 'claim.json'].find(f => has(r, f))
      console.log(JSON.stringify({ run: r, ticket: file ? read(r, file).ticket : null, status: status(r) }))
    }
    return 0
  },
}

export async function selfTest() {
  const tmp = mkdtempSync(join(tmpdir(), 'aps-run-'))
  const restore = setEnv({ APS_PIPELINE_RUNS: join(tmp, 'runs'), APS_PIPELINE_WORK: tmp })
  try {
    // start: the claim names this process, live; the script begins with its meta and bakes the input.
    const me = { pid: process.pid, started: startTime(process.pid) }
    const { run, script } = start('APS-Conecta/farmacia#5', 'Kind: enhancement.\n', me)
    const text = readFileSync(script, 'utf8')
    assert.ok(text.startsWith('export const meta = {') && !text.includes(INPUT), 'the script begins with meta, input baked')
    const baked = s => JSON.parse(readFileSync(s, 'utf8').split('\n').find(l => l.startsWith('const input = ')).slice('const input = '.length))
    const input = baked(script)
    assert.deepEqual({ ...input, rules: input.rules.length > 0 }, { ticket: 'APS-Conecta/farmacia#5', owner: 'APS-Conecta',
      repo: 'farmacia', number: 5, brief: 'Kind: enhancement.\n', run, rules: true, slow: [] })
    // The baked script runs on its own input, with no args: here its first agent fails, so it parks at that step.
    const { result: ran } = await runWorkflow(script, undefined, () => null)
    assert.deepEqual([ran.outcome, ran.ticket], ['parked', 'APS-Conecta/farmacia#5'])
    assert.match(ran.reason, /^step "implement" failed/)
    assert.deepEqual([...claims()], ['APS-Conecta/farmacia#5'])
    assert.equal(status(run), 'running')
    // A claim whose pid now has another start time (a reused pid) or is gone holds nothing: dead.
    const reused = start('APS-Conecta/ia#3', 'b', { pid: process.pid, started: '0' }).run
    assert.deepEqual([...claims()], ['APS-Conecta/farmacia#5'])
    assert.equal(status(reused), 'dead')
    assert.throws(() => session(1), /no Claude Code process/)
    for (const argv of [['claude'], ['/usr/bin/claude', '--bg'], ['claude bg-spare', '--bg-spare'], ['node', '/x/claude-code/cli.js']]) assert.ok(isClaude(argv), argv[0])
    for (const argv of [['bash', '-c'], ['claudette'], ['/bin/sh', 'claude.sh']]) assert.ok(!isClaude(argv), argv[0])
    assert.equal(status('no-such-run'), 'unknown')
    assert.throws(() => bake(INPUT, {}), /must hold its meta/)
    // The CLI: end needs the workflow run id; result names a run with no result.
    const say = console.error
    console.error = () => {}
    try {
      assert.equal(await commands.end([run, 'value.json']), 2)
      assert.equal(await commands.result(['no-such-run']), 1)
    } finally { console.error = say }
    // start refuses a ticket a live claim holds, and one the hold file names, itself or by its repo.
    assert.throws(() => start('APS-Conecta/farmacia#5', 'b', me), /^Error: APS-Conecta\/farmacia#5 is claimed by a live run$/)
    writeFileSync(join(tmp, 'holds'), 'ia#9 · session B · question waiting\ntotem · release round · tags · not cut\n')
    assert.throws(() => start('APS-Conecta/ia#9', 'b', me), /is held: question waiting \(session B\)$/)
    assert.throws(() => start('APS-Conecta/totem#1', 'b', me), /is held: tags · not cut \(release round\)$/)
    rmSync(join(tmp, 'holds'))
    assert.throws(() => start('farmacia#5', 'b', me), /owner\/repo#n/)
    // start past the cap withdraws its claim and leaves no run; the owner's Infinity takes the lane.
    const before = readdirSync(runs())
    assert.throws(() => start('APS-Conecta/ia#7', 'b', me, 1), /^Error: APS-Conecta\/ia#7 finds no free lane: 1 are taken$/)
    assert.deepEqual([readdirSync(runs()), [...claims()]], [before, ['APS-Conecta/farmacia#5']])
    end(start('APS-Conecta/ia#7', 'b', me, Infinity).run, '', 'wf_none')

    // tokens: by role from the label and phase; a streamed message counts once, at its last usage.
    const at = join(tmp, 'projects', '-root', 'sess', 'subagents', 'workflows', 'wf_t')
    mkdirSync(at, { recursive: true })
    const agentLog = (name, meta, lines) => {
      writeFileSync(join(at, `${name}.meta.json`), JSON.stringify(meta))
      writeFileSync(join(at, `${name}.jsonl`), lines.map(l => JSON.stringify(l)).join('\n') + '\n')
    }
    const msg = (id, i, o, cr = 0) => ({ type: 'assistant', message: { id, usage: { input_tokens: i, output_tokens: o, cache_read_input_tokens: cr } } })
    agentLog('agent-a', { description: 'implement', workflowPhase: 'Implement' }, [msg('m1', 1, 5), msg('m1', 1, 9, 100), msg('m2', 2, 3)])
    agentLog('agent-b', { description: 'neutral r1', workflowPhase: 'Review' }, [msg('m3', 4, 6)])
    agentLog('agent-c', { description: 'standards r1', workflowPhase: 'Review' }, [{ type: 'user' }, msg('m4', 7, 8)])
    agentLog('agent-d', { description: 'body r1', workflowPhase: 'Fix' }, [msg('m5', 1, 1)])
    agentLog('agent-e', { description: 'sign r1 rerun', workflowPhase: 'CI' }, [msg('m6', 2, 2)])
    const want = { implement: { in: 3, cached: 100, out: 12 }, ruling: { in: 4, cached: 0, out: 6 }, review: { in: 7, cached: 0, out: 8 },
      body: { in: 1, cached: 0, out: 1 }, ci: { in: 2, cached: 0, out: 2 } }
    assert.deepEqual(tokens('wf_t', join(tmp, 'projects')), want)
    assert.equal(tokens('wf_none', join(tmp, 'projects')), null)

    // end: the Workflow's return value becomes the record, with tokens; the claim is released.
    const restoreClaude = setEnv({ CLAUDE_CONFIG_DIR: tmp })
    const ready = { outcome: 'ready', ticket: 'APS-Conecta/farmacia#5', pr: 7, sha: 'a1b2c3d', tier: 'light', rounds: 1,
      ruling: 'neutral r1: approve', reason: null, question: null }
    // The claimed ticket wins over the one the value names.
    const rec = end(run, JSON.stringify({ ...ready, ticket: 'APS-Conecta/other#1' }), 'wf_t')
    assert.deepEqual(rec, { ...ready, tokens: want })
    assert.deepEqual([status(run), [...claims()], read(run, 'result.json')], ['ended', [], rec])
    assert.throws(() => end(run, '{}'), /has no claim/)
    // start bakes the repo's slow checks from repos.json; end keeps a waiting record as it is, with no park.
    const g = start('APS-Conecta/gestion-aio#9', 'b', me)
    assert.deepEqual(baked(g.script).slow, ['Clean-machine acceptance', 'Clean-machine restore', 'A staging certificate'])
    const waiting = { ...ready, ticket: 'APS-Conecta/gestion-aio#9', outcome: 'waiting', reason: 'slow checks pending: Clean-machine acceptance' }
    assert.deepEqual([end(g.run, JSON.stringify(waiting), 'wf_none'), [...claims()]], [{ ...waiting, tokens: {} }, []])
    // A missing, unparseable or invalid result parks the run; the reason names fields, never the text.
    const parked = t => end(start('APS-Conecta/ia#4', 'b', me).run, t, 'wf_none').reason
    assert.deepEqual([parked(''), parked('MODEL TEXT'), parked('{"outcome":"merged"}')],
      ['no result', 'unparseable result', 'invalid result record: outcome; ticket; pr; sha; tier; rounds; ruling; reason; question'])
    restoreClaude()
  } finally {
    restore()
    rmSync(tmp, { recursive: true, force: true })
  }
}
