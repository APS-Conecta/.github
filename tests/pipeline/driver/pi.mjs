#!/usr/bin/env node
// SPDX-FileCopyrightText: 2026 APS Conecta
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Stand-in for `pi --mode rpc ... --subagents-workflow-file=<wrapper>` in the driver self-test (PI_BIN): it replays
// a recorded event stream from streams.json, with no model and no network. The stream is the one a `stream: <name>`
// line in the brief the wrapper bakes in names.
// It first prints {"type":"stand_in", argv, cwd, input, agentFile, sessionDir}: how the driver started it; agentFile is
// the aps-worker agent in $PI_CODING_AGENT_DIR/agents, where pi finds it.
// A stream item is output (an object as one JSON line; a string as is, so a crash can end mid-line), or a directive:
//   {"stand_in": "session", "file", "lines"}  write a session file into PI_CODING_AGENT_SESSION_DIR
//   {"stand_in": "await_ui", "id"}            wait for the extension_ui_response with that id on stdin
//   {"stand_in": "sleep", "ms"}               pause
//   {"stand_in": "exit", "code"}              exit at once (a crash)
//   {"stand_in": "stderr", "text"}           print a line on stderr
// At the end, like pi in RPC mode, it waits for stdin to close and exits 0.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const argv = process.argv.slice(2)
const wrapper = argv.find(a => a.startsWith('--subagents-workflow-file='))?.split('=')[1]
const input = JSON.parse(readFileSync(wrapper, 'utf8').match(/^const input = (.*)$/m)[1])
const name = input.brief.match(/^stream: (\S+)$/m)[1]
const stream = JSON.parse(readFileSync(new URL('streams.json', import.meta.url), 'utf8'))[name]
const sessionDir = process.env.PI_CODING_AGENT_SESSION_DIR
const agentFile = join(process.env.PI_CODING_AGENT_DIR, 'agents/aps-worker.md')

const lines = []
let wake = () => {}
let closed = false
let buf = ''
process.stdin.on('data', d => {
  buf += d
  for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) lines.push(JSON.parse(buf.slice(0, i)))
  wake()
})
process.stdin.on('end', () => { closed = true; wake() })
const until = async test => { while (!test()) await new Promise(r => { wake = r }) }
const print = item => process.stdout.write(typeof item === 'string' ? item : JSON.stringify(item) + '\n')

print({ type: 'stand_in', argv, cwd: process.cwd(), input, sessionDir,
  agentFile: existsSync(agentFile) ? readFileSync(agentFile, 'utf8') : null })
for (const item of stream) {
  const d = item.stand_in
  if (d === 'session') {
    mkdirSync(sessionDir, { recursive: true })
    writeFileSync(join(sessionDir, item.file), item.lines.map(l => JSON.stringify(l) + '\n').join(''))
  } else if (d === 'await_ui') await until(() => lines.some(l => l.type === 'extension_ui_response' && l.id === item.id))
  else if (d === 'sleep') await new Promise(r => setTimeout(r, item.ms))
  else if (d === 'exit') process.exit(item.code)
  else if (d === 'stderr') process.stderr.write(item.text + '\n')
  else print(item)
}
await until(() => closed)
