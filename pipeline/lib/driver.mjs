// SPDX-FileCopyrightText: 2026 APS Conecta
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The pi driver (APS-Conecta/.github#60, spec #57): the one interface between Claude and pi, through the command line.
//
//   start <ticket> <brief-file> [workflow]  start a run, print its id; workflow: a script in pipeline/pi
//                                           (default ticket.workflow.js), the folder the guard lets run
//   status [run]                            {run, ticket, status, answeredBy} per line, every run without an id;
//                                           status: running | ended | limited (ended on GLM's limit) | stale
//   result <run>                            the run's result record (record.mjs), once it has ended
//   answer <run> <text>                     answer the run's question: print the id of the run that continues
//   stop <run>                              signal the run's process group
//
// Each run lives in $APS_PIPELINE_RUNS/<run>/ (default $APS_PIPELINE_WORK/runs; APS_PIPELINE_WORK defaults to
// ~/aps-pipeline): run.json (ticket, workflow, the pi command line, the PID), brief.md, wrapper.js, events.jsonl
// (every line pi prints, plus the driver's own driver_* lines), stderr.log and sessions/ (pi's session files,
// the run's and every agent's). result and status read only these files, so they work after the caller is gone.
//
// start writes wrapper.js, a workflow with its input baked in ({ticket, owner, repo, number, brief, run, rules, agent,
// answer?}; rules: the text of pipeline/rules.md, which a workflow cannot read; agent: AGENT below): it calls the
// ticket workflow by scriptPath and logs `RESULT <json>`.
// pi's workflow flag takes no args, and `pi -p` or `--mode json` end the workflow when their prompts settle, so the run is
//   $PI_BIN --mode rpc --session-id <run> -e pipeline/pi/guard.mjs --subagents-workflow-file=<run>/wrapper.js
// (PI_BIN defaults to the pi on PATH), started in $APS_PIPELINE_WORK with PI_CODING_AGENT_SESSION_DIR=<run>/sessions,
// and sends no prompt. A missing aps-worker agent falls back, silently, to an unguarded general-purpose agent, so start
// refuses to run unless the aps-worker agent pi would take (the start directory's .pi/agents, else
// $PI_CODING_AGENT_DIR/agents, default ~/.pi/agent/agents) loads this checkout's guard: install.sh renders it.
// A supervisor (this file, --supervise) owns pi: started detached (setsid, its own process group), it outlives its
// caller. It writes pi's lines to events.jsonl, cancels any extension dialog (the
// driver never answers one), and closes pi's stdin once the workflow's entry (subagents:workflow) is out, which
// ends pi in order. A run ends with the supervisor (a driver_exit line, or its PID no longer running it); a live run
// is stale when none of run.json, events.jsonl and the session files changed for 30 minutes. claims() lists the
// tickets of running runs: the queue's claimed set.
//
// result: the RESULT line of the workflow entry's progress, checked as the workflow's part of the record, then
//   - an agent whose agentType is not aps-worker: parked, "unguarded agent";
//   - an agent that died on zai code 1309 or 1113: parked, "owner: GLM plan", needsOwner; on 1302, 1305, 1308 or
//     1310: limit;
//   - no RESULT, or one that fails the check (a crash, a stop, an unparseable end): parked, with the last events'
//     types and the error messages (the agents' and pi's stderr lines that name an error).
// A reason holds no assistant or tool text, so the coordinator may post it: an error message is cut to 200 characters.
// tokens sums the usage of every assistant message in sessions/; toolCalls, the agents' tool calls; session is the
// run id, which is the run's pi session id. A question's session is the newest agent session's id: the asker's.
//
// answer starts a fresh run of the ticket, with the answer added to the brief and passed as input.answer
// {run, question, text, session}, and marks the old run answeredBy. A workflow agent cannot be continued from
// another run: agent({resume}) reaches only an agent of the same run (probe on pi 1.1.0 with pi-subagents 0.20.0,
// no model call: "no agent has completed under the label ... in this run"), and runs started by the workflow flag
// keep no resume journal. The ticket workflow resumes from the ticket's PR.
// stop sends SIGTERM to the run's process group (the PID in run.json, while it runs that run's supervisor), never by
// pattern. pi then shuts down, which aborts the step in flight: pi has no way to end a flag-started workflow after
// its current step. Work already pushed stays on GitHub for the next run.

import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync,
  utimesSync, writeFileSync, writeSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseRef, validate } from './record.mjs'

const SELF = fileURLToPath(import.meta.url)
const PI_DIR = fileURLToPath(new URL('../pi', import.meta.url))
const GUARD = join(PI_DIR, 'guard.mjs')
const RULES = fileURLToPath(new URL('../rules.md', import.meta.url))
const STALE_MS = 30 * 60e3
const LIMIT = ['1302', '1305', '1308', '1310']
const OWNER = ['1309', '1113']
const DIALOGS = ['select', 'confirm', 'input', 'editor']
// Every pi agent of every workflow: the guarded agent, its model and its thinking. A workflow takes them from its
// input (`agent`), so this is the one place they are set (spec APS-Conecta/.github#57: glm-5.3 at max thinking).
export const AGENT = { agentType: 'aps-worker', model: 'zai/glm-5.3', effort: 'max' }

export const work = () => process.env.APS_PIPELINE_WORK || join(homedir(), 'aps-pipeline')
const runs = () => process.env.APS_PIPELINE_RUNS || join(work(), 'runs')
const dir = run => join(runs(), run)
const meta = run => JSON.parse(readFileSync(join(dir(run), 'run.json'), 'utf8'))
const writeAtomic = (file, text) => { writeFileSync(`${file}.${process.pid}`, text); renameSync(`${file}.${process.pid}`, file) }
const saveMeta = (run, m) => writeAtomic(join(dir(run), 'run.json'), JSON.stringify(m, null, 2) + '\n')
const raw = file => existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : []
const parse = line => { try { return JSON.parse(line) } catch { return null } }
const sessions = run => {
  const d = join(dir(run), 'sessions')
  return existsSync(d) ? readdirSync(d).filter(f => f.endsWith('.jsonl')).map(f => join(d, f)) : []
}
// The recorded PID still runs this run's supervisor; a PID reused by another process does not count.
const alive = run => {
  try { return readFileSync(`/proc/${meta(run).pid}/cmdline`, 'utf8').includes(`\0${dir(run)}\0`) } catch { return false }
}
const ended = run => raw(join(dir(run), 'events.jsonl')).some(l => parse(l)?.type === 'driver_exit') || !alive(run)

// pi takes the aps-worker agent from the start directory's .pi/agents, else from its agent dir; install.sh renders the
// latter. A run starts only when the file pi takes loads this checkout's guard.
function checkAgent(cwd) {
  const files = [join(cwd, '.pi'), process.env.PI_CODING_AGENT_DIR || join(homedir(), '.pi', 'agent')]
    .map(d => join(d, 'agents', `${AGENT.agentType}.md`))
  const file = files.find(f => existsSync(f))
  if (!file || !readFileSync(file, 'utf8').split('\n').includes(`extensions: ["${GUARD}"]`))
    throw new Error(`no aps-worker agent loads ${GUARD}; run pipeline/install.sh (pi reads ${file ?? files.join(', then ')})`)
}

const wrapper = (run, ticket, script, input) => `export const meta = ${JSON.stringify({ name: `aps-run-${run}`,
  description: `APS pipeline run of ${ticket}` })}
const input = ${JSON.stringify(input)}
const r = await workflow({ scriptPath: ${JSON.stringify(script)} }, input)
log('RESULT ' + JSON.stringify(r))
return r
`

function launch({ ticket, brief, workflow = 'ticket.workflow.js', answer }) {
  const ref = parseRef(ticket)
  if (!ref) throw new Error(`a ticket reads owner/repo#n, not ${ticket}`)
  const script = resolve(PI_DIR, workflow)
  if (!script.startsWith(PI_DIR + sep)) throw new Error(`the workflow must live in ${PI_DIR}, the folder the guard lets run`)
  const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14)
  const run = `${ref.repo.replace(/^[^A-Za-z0-9]+/, '')}-${ref.number}-${stamp}-${randomBytes(2).toString('hex')}`
  const d = dir(run), cwd = work()
  checkAgent(cwd)
  mkdirSync(join(d, 'sessions'), { recursive: true })
  writeFileSync(join(d, 'brief.md'), brief)
  writeFileSync(join(d, 'wrapper.js'), wrapper(run, ticket, script, { ticket, ...ref, brief, run, rules: readFileSync(RULES, 'utf8'),
    agent: AGENT, ...(answer ? { answer } : {}) }))
  const argv = [process.env.PI_BIN || 'pi', '--mode', 'rpc', '--session-id', run, '-e', GUARD,
    `--subagents-workflow-file=${join(d, 'wrapper.js')}`]
  const m = { run, ticket, workflow: script, cwd, argv, started: new Date().toISOString() }
  saveMeta(run, m)
  const supervisor = spawn(process.execPath, [SELF, '--supervise', d], { cwd: d, detached: true, stdio: 'ignore' })
  supervisor.unref()
  saveMeta(run, { ...m, pid: supervisor.pid })
  return run
}

export const start = (ticket, briefFile, workflow) => launch({ ticket, brief: readFileSync(briefFile, 'utf8'), workflow })

// The detached process that owns pi for one run.
function supervise(d) {
  const m = JSON.parse(readFileSync(join(d, 'run.json'), 'utf8'))
  const out = openSync(join(d, 'events.jsonl'), 'a')
  const note = e => writeSync(out, JSON.stringify({ ...e, time: new Date().toISOString() }) + '\n')
  const [bin, ...args] = m.argv
  const pi = spawn(bin, args, { cwd: m.cwd, env: { ...process.env, PI_CODING_AGENT_SESSION_DIR: join(d, 'sessions') },
    stdio: ['pipe', 'pipe', openSync(join(d, 'stderr.log'), 'a')] })
  note({ type: 'driver_start', pid: process.pid, piPid: pi.pid })
  process.on('SIGTERM', () => note({ type: 'driver_stop' }))
  let buf = ''
  pi.stdout.setEncoding('utf8')
  pi.stdout.on('data', chunk => {
    buf += chunk
    for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) {
      const line = buf.slice(0, i + 1), e = parse(line)
      writeSync(out, line)
      if (e?.type === 'extension_ui_request' && DIALOGS.includes(e.method))
        pi.stdin.write(JSON.stringify({ type: 'extension_ui_response', id: e.id, cancelled: true }) + '\n')
      if (e?.type === 'entry_appended' && e.entry?.customType === 'subagents:workflow') pi.stdin.end()
    }
  })
  pi.stdin.on('error', () => {})
  const exit = e => { if (buf) writeSync(out, buf + '\n'); note({ type: 'driver_exit', ...e }); process.exit(0) }
  pi.on('error', err => exit({ error: err.message }))
  pi.on('close', (code, signal) => exit({ code, signal }))
}

// running | stale while the supervisor lives; null once the run has ended.
function live(run, staleMs = STALE_MS) {
  if (ended(run)) return null
  const files = [join(dir(run), 'run.json'), join(dir(run), 'events.jsonl'), ...sessions(run)]
  const last = Math.max(...files.map(f => statSync(f, { throwIfNoEntry: false })?.mtimeMs ?? 0))
  return Date.now() - last > staleMs ? 'stale' : 'running'
}

export function status(run, { staleMs } = {}) {
  return live(run, staleMs) ?? (result(run).outcome === 'limit' ? 'limited' : 'ended')
}

export function answer(run, text) {
  const m = meta(run)
  if (m.answeredBy) throw new Error(`run ${run} was answered by ${m.answeredBy}`)
  const { outcome, question } = result(run)
  if (outcome !== 'question') throw new Error(`run ${run} ended ${outcome}, not with a question`)
  const brief = readFileSync(join(dir(run), 'brief.md'), 'utf8').replace(/\n*$/, '\n\n')
    + `## Answer to the question of run ${run}\n\nQuestion: ${question.text}\n\nAnswer: ${text}\n`
  const next = launch({ ticket: m.ticket, brief, workflow: m.workflow,
    answer: { run, question: question.text, text, session: question.session } })
  saveMeta(run, { ...m, answeredBy: next })
  return next
}

const list = () => existsSync(runs()) ? readdirSync(runs()).filter(r => existsSync(join(dir(r), 'run.json'))) : []

// The tickets of live, non-stale runs: the queue's claimed set.
export const claims = ({ staleMs } = {}) => new Set(list().filter(r => live(r, staleMs) === 'running').map(r => meta(r).ticket))

export function stop(run) {
  if (ended(run)) return false
  process.kill(-meta(run).pid, 'SIGTERM')
  return true
}

// What any workflow's ended run left: `value`, its RESULT as `check` returns it (null when there is none or check
// throws); `failure`, {outcome, reason, needsOwner} as the header lists (an unguarded agent, the GLM plan or limit,
// no value), or null; the GLM `tokens` and `toolCalls`; the run's `brief`; `asker`, the newest agent session's id.
// result() builds the ticket record on it; lib/sweep.mjs reads sweep runs with it.
export function output(run, check) {
  if (!ended(run)) throw new Error(`run ${run} is still running`)
  const lines = raw(join(dir(run), 'events.jsonl'))
  const events = lines.map(parse).filter(Boolean)
  const data = events.findLast(e => e.type === 'entry_appended' && e.entry?.customType === 'subagents:workflow')?.entry.data
  const progress = data?.progress ?? []
  const agents = [...new Map(progress.filter(p => p.type === 'workflow_agent').map(a => [a.index, a])).values()]
  const tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
  const heads = []
  for (const file of sessions(run)) {
    const entries = raw(file).map(parse).filter(Boolean)
    if (entries[0]?.type === 'session' && entries[0].id !== run) heads.push(entries[0])
    for (const e of entries) {
      if (e.type === 'message' && e.message?.role === 'assistant') for (const k in tokens) tokens[k] += e.message.usage?.[k] ?? 0
    }
  }
  const line = progress.findLast(p => p.type === 'workflow_log' && p.message.startsWith('RESULT '))
  let r = null, invalid
  try { r = line ? check(JSON.parse(line.message.slice(7))) : null } catch (e) { invalid = e.message }
  const cut = e => String(e).slice(0, 200)
  const code = codes => agents.find(a => codes.some(c => String(a.error).includes(`"code":"${c}"`)))?.error
  const unguarded = agents.filter(a => a.agentType !== AGENT.agentType).map(a => `${a.label} (${a.agentType})`)
  const exit = events.findLast(e => e.type === 'driver_exit')
  const types = lines.slice(-5).map(l => parse(l)?.type ?? 'unparseable').join(', ') || 'none'
  const errors = [...agents.flatMap(a => a.error ? [a.error] : []),
    ...raw(join(dir(run), 'stderr.log')).filter(l => /error/i.test(l)).slice(-2)].map(cut).join(' | ')
  const end = [data && `workflow ${data.status}`, exit && (exit.signal ? `pi ${exit.signal}` : `pi exit ${exit.code ?? exit.error}`),
    events.some(e => e.type === 'driver_stop') && 'stopped'].filter(Boolean).join(', ')
  const [outcome, reason, needsOwner = false] = unguarded.length ? ['parked', `unguarded agent: ${unguarded.join(', ')}`]
    : code(OWNER) ? ['parked', `owner: GLM plan: ${cut(code(OWNER))}`, true]
    : code(LIMIT) ? ['limit', `GLM limit: ${cut(code(LIMIT))}`]
    : !r ? ['parked', `${invalid ?? 'no RESULT'} (${end || 'no end'}); last events: ${types}${errors ? `; errors: ${errors}` : ''}`] : []
  return { value: r, failure: outcome ? { outcome, reason, needsOwner } : null, tokens, toolCalls: agents.reduce((n, a) => n + (a.toolCalls ?? 0), 0),
    brief: existsSync(join(dir(run), 'brief.md')) ? readFileSync(join(dir(run), 'brief.md'), 'utf8') : '', asker: heads.sort((a, b) => a.timestamp < b.timestamp ? -1 : 1).at(-1)?.id ?? null }
}

export function result(run) {
  const { value, failure, tokens, toolCalls, asker } = output(run, r => validate(r, { workflow: true }))
  const record = { outcome: 'parked', ticket: meta(run).ticket, pr: null, sha: null, tier: null, rounds: 0, ruling: '', reason: null,
    question: null, ...value, ...failure, needsOwner: failure?.needsOwner === true, tokens, toolCalls, session: run }
  if (record.outcome === 'question') record.question = { ...record.question, session: asker }
  return validate(record)
}

const usage = use => { console.error(`usage: aps-pipeline.mjs ${use}`); return 2 }
export const commands = {
  async start(args) { if (args.length < 2) return usage('start <ticket> <brief-file> [workflow]'); console.log(start(...args)); return 0 },
  async status([run]) {
    for (const r of run ? [run] : list()) {
      const { ticket, answeredBy } = meta(r)
      console.log(JSON.stringify({ run: r, ticket, status: status(r), answeredBy }))
    }
    return 0
  },
  async result([run]) { if (!run) return usage('result <run>'); console.log(JSON.stringify(result(run), null, 2)); return 0 },
  async answer([run, ...text]) {
    if (!text.length) return usage('answer <run> <text>')
    const next = answer(run, text.join(' '))
    console.error(`answer: pi cannot continue a workflow agent from another run; ${next} reruns the ticket with the answer`)
    console.log(next)
    return 0
  },
  async stop([run]) { if (!run) return usage('stop <run>'); console.log(stop(run) ? 'stopping' : 'already ended'); return 0 },
}

const ENTRY = fileURLToPath(new URL('../aps-pipeline.mjs', import.meta.url))
const STAND_IN = fileURLToPath(new URL('../../tests/pipeline/driver/pi.mjs', import.meta.url))
const INSTALL = fileURLToPath(new URL('../install.sh', import.meta.url))
const TICKET = 'APS-Conecta/aps-common#26'

async function settle(run, ms = 10000) {
  for (const t0 = Date.now(); ['running', 'stale'].includes(status(run)); await new Promise(r => setTimeout(r, 50)))
    if (Date.now() - t0 > ms) throw new Error(`run ${run} did not end`)
}

export async function selfTest() {
  const tmp = mkdtempSync(join(tmpdir(), 'aps-driver-'))
  const env = { APS_PIPELINE_WORK: join(tmp, 'work'), APS_PIPELINE_RUNS: join(tmp, 'runs'), PI_BIN: STAND_IN,
    PI_CODING_AGENT_DIR: join(tmp, 'pi') }
  const saved = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]))
  Object.assign(process.env, env)
  const brief = name => { const f = join(tmp, `${name}.md`); writeFileSync(f, `Notes for the ticket.\nstream: ${name}\n`); return f }
  const run = async name => { const id = await start(TICKET, brief(name)); await settle(id); return [id, result(id)] }
  try {
    // No run starts until install.sh has rendered the aps-worker agent that loads this checkout's guard: pi would
    // otherwise run every agent unguarded. A stale project agent in the start directory, which pi would pick, counts.
    const refused = new RegExp(`^Error: no aps-worker agent loads ${GUARD}; run pipeline/install\\.sh`)
    assert.throws(() => start(TICKET, brief('ready')), refused)
    const install = spawnSync('bash', [INSTALL], { encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: join(tmp, 'claude') } })
    assert.equal(install.status, 0, install.stderr)
    const project = join(env.APS_PIPELINE_WORK, '.pi', 'agents', 'aps-worker.md')
    mkdirSync(dirname(project), { recursive: true })
    writeFileSync(project, '---\nname: aps-worker\nextensions: ["/old/checkout/pipeline/pi/guard.mjs"]\n---\n')
    assert.throws(() => start(TICKET, brief('ready')), refused)
    rmSync(join(env.APS_PIPELINE_WORK, '.pi'), { recursive: true })

    // ready: the RESULT, with the GLM tokens of every agent session and the tool calls of every agent.
    const [ready, r] = await run('ready')
    assert.equal(status(ready), 'ended')
    assert.deepEqual(r, { outcome: 'ready', ticket: TICKET, pr: 41, sha: 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0', tier: 'light',
      rounds: 1, ruling: 'Pipeline ruling: approve, no must-fix', reason: null, question: null, needsOwner: false,
      tokens: { input: 29334, output: 5012, cacheRead: 92960, cacheWrite: 1200 }, toolCalls: 37, session: ready })

    // pi ran in RPC mode with the guard and the wrapper, with the aps-worker agent install.sh rendered (the driver
    // writes none), and its sessions went to the run's folder. The wrapper bakes in the input and calls the workflow.
    const seen = raw(join(dir(ready), 'events.jsonl')).map(parse).find(e => e.type === 'stand_in')
    const wrapperFile = join(dir(ready), 'wrapper.js')
    assert.deepEqual(seen.argv, ['--mode', 'rpc', '--session-id', ready, '-e', GUARD, `--subagents-workflow-file=${wrapperFile}`])
    assert.deepEqual([seen.cwd, seen.sessionDir], [env.APS_PIPELINE_WORK, join(dir(ready), 'sessions')])
    assert.match(seen.agentFile, new RegExp(`^name: aps-worker$[^]*^extensions: \\["${GUARD}"\\]$`, 'm'))
    assert.ok(!existsSync(project), 'the driver writes no agent file')
    const rules = readFileSync(RULES, 'utf8')
    const parsed = { owner: 'APS-Conecta', repo: 'aps-common', number: 26 }
    assert.deepEqual(seen.input, { ticket: TICKET, ...parsed, brief: 'Notes for the ticket.\nstream: ready\n', run: ready, rules, agent: AGENT })
    assert.deepEqual(AGENT, { agentType: 'aps-worker', model: 'zai/glm-5.3', effort: 'max' })
    assert.match(readFileSync(wrapperFile, 'utf8'), new RegExp(`^const r = await workflow\\(\\{ scriptPath: "${join(PI_DIR, 'ticket.workflow.js')}" \\}, input\\)\n`
      + `log\\('RESULT ' \\+ JSON.stringify\\(r\\)\\)$`, 'm'))
    assert.throws(() => start(TICKET, brief('ready'), '../lib/queue.mjs'), /the workflow must live in/)

    // question: the options and pi's pick, and the session of the agent that asked (the newest agent session).
    const [asked, q] = await run('question')
    assert.equal(q.outcome, 'question')
    assert.deepEqual(q.question, { text: 'Keep the CSV dialect or switch to xlsx?', options: ['keep csv', 'switch to xlsx'],
      pick: 'keep csv', session: 'impl-2' })
    assert.deepEqual([q.tokens, q.toolCalls], [{ input: 6000, output: 500, cacheRead: 2000, cacheWrite: 0 }, 6])

    // answer: no pi continues a workflow agent from another run, so a fresh run of the ticket gets the answer in its
    // brief and the asker's session in its input; the old run is marked answered.
    const next = answer(asked, 'Keep csv; xlsx is out of scope.')
    await settle(next)
    const input = raw(join(dir(next), 'events.jsonl')).map(parse).find(e => e.type === 'stand_in').input
    assert.deepEqual(input, { ticket: TICKET, ...parsed, run: next, rules: readFileSync(RULES, 'utf8'), agent: AGENT, answer: { run: asked, question: 'Keep the CSV dialect or switch to xlsx?',
      text: 'Keep csv; xlsx is out of scope.', session: 'impl-2' }, brief: `Notes for the ticket.\nstream: question\n\n## Answer to the `
      + `question of run ${asked}\n\nQuestion: Keep the CSV dialect or switch to xlsx?\n\nAnswer: Keep csv; xlsx is out of scope.\n` })
    assert.equal(meta(asked).answeredBy, next)
    assert.throws(() => answer(asked, 'again'), new RegExp(`run ${asked} was answered by ${next}`))
    assert.throws(() => answer(ready, 'x'), /ended ready, not with a question/)

    // parked: the workflow's own park, as it reported it.
    const two = { input: 29334, output: 5012, cacheRead: 92960, cacheWrite: 1200 }
    const [, p] = await run('parked')
    assert.deepEqual([p.outcome, p.reason, p.tier, p.rounds, p.tokens], ['parked', 'contested after 3 rounds', 'full', 3, two])

    // An agent that died on zai 1308 (the 5-hour window) makes the run a limit, whatever the workflow made of it.
    const [limited, l] = await run('limit')
    assert.deepEqual([l.outcome, l.pr, l.tokens], ['limit', 41, two])
    assert.match(l.reason, /^GLM limit: 429: \{"code":"1308","message":"Usage limit reached for 5 hour/)
    assert.equal(status(limited), 'limited')

    // 1309 (plan expired) and 1113 (no balance) need the owner: parked, marked needsOwner, the reason "owner: ...".
    const [owner, o] = await run('owner')
    assert.deepEqual([o.outcome, o.needsOwner, o.tokens, status(owner)], ['parked', true, two, 'ended'])
    assert.match(o.reason, /^owner: GLM plan: 429: \{"code":"1309"/)
    assert.equal(r.needsOwner, false)

    // A crash, cut mid-line with no RESULT, is parked; the reason keeps the last events' types and the error messages,
    // never the text of an assistant message or a tool result.
    const [, c] = await run('crash')
    assert.deepEqual([c.outcome, c.pr, c.tokens], ['parked', null, two])
    assert.equal(c.reason, 'no RESULT (pi exit 1); last events: message_end, tool_execution_end, extension_ui_request, unparseable, '
      + 'driver_exit; errors: Error: provider socket hang up')

    // An agent that ran as anything but aps-worker ran without the guard: parked, even on a ready RESULT.
    const [, u] = await run('unguarded')
    assert.deepEqual([u.outcome, u.reason, u.pr, u.toolCalls], ['parked', 'unguarded agent: review (general-purpose)', 41, 37])

    // A live run claims its ticket until its files go 30 minutes without an event; then it is stale and claims nothing.
    const hang = start('APS-Conecta/farmacia#4', brief('hang'))
    for (const t0 = Date.now(); !raw(join(dir(hang), 'events.jsonl')).some(l => l.includes('Running workflow'));)
      if (Date.now() - t0 > 5000) throw new Error('the hang stream never started'); else await new Promise(r => setTimeout(r, 20))
    assert.deepEqual([status(hang), [...claims()]], ['running', ['APS-Conecta/farmacia#4']])
    const old = new Date(Date.now() - 31 * 60e3)
    for (const f of [join(dir(hang), 'run.json'), join(dir(hang), 'events.jsonl'), ...sessions(hang)]) utimesSync(f, old, old)
    assert.deepEqual([status(hang), status(hang, { staleMs: 60 * 60e3 }), claims().size], ['stale', 'running', 0])

    // A run started from the command line outlives its caller, even once the caller's whole process group is killed.
    const cli = (...args) => spawnSync(process.execPath, [ENTRY, ...args], { encoding: 'utf8' })
    const caller = spawn(process.execPath, [ENTRY, 'start', TICKET, brief('slow')], { detached: true, stdio: ['ignore', 'pipe', 'inherit'] })
    let slow = ''
    caller.stdout.on('data', d => { slow += d })
    await new Promise(r => caller.on('close', r))
    try { process.kill(-caller.pid, 'SIGKILL') } catch (e) { if (e.code !== 'ESRCH') throw e }
    slow = slow.trim()
    assert.equal(status(slow), 'running')
    await settle(slow)
    assert.equal(result(slow).outcome, 'ready')
    assert.deepEqual(JSON.parse(cli('status', slow).stdout), { run: slow, ticket: TICKET, status: 'ended' })
    assert.equal(JSON.parse(cli('result', slow).stdout).session, slow)
    assert.deepEqual(cli('status').stdout.split('\n').filter(Boolean).map(l => JSON.parse(l).run).sort(), list().sort())
    const rerun = cli('answer', next, 'take', 'b')
    assert.match(rerun.stderr, /^answer: pi cannot continue a workflow agent from another run; \S+ reruns the ticket/)
    await settle(rerun.stdout.trim())
    assert.equal(meta(next).answeredBy, rerun.stdout.trim())

    // stop signals the recorded PID's process group; the run ends parked, its reason says it was stopped.
    assert.equal(stop(hang), true)
    await settle(hang)
    assert.match(result(hang).reason, /^no RESULT \(pi SIGTERM, stopped\); last events: /)
    assert.equal(stop(hang), false)

    // A run whose recorded PID now runs another process (here, this test) has ended, and stop leaves that process be.
    const reused = 'farmacia-9-20261216000000-0000'
    mkdirSync(join(dir(reused), 'sessions'), { recursive: true })
    saveMeta(reused, { run: reused, ticket: 'APS-Conecta/farmacia#9', pid: process.pid, started: new Date().toISOString() })
    assert.deepEqual([stop(reused), status(reused), result(reused).reason], [false, 'ended', 'no RESULT (no end); last events: none'])
  } finally {
    for (const r of list()) stop(r)
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v
    rmSync(tmp, { recursive: true, force: true })
  }
}

if (process.argv[1] === SELF && process.argv[2] === '--supervise') supervise(process.argv[3])
