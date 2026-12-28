// SPDX-FileCopyrightText: 2026 APS Conecta
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// box-guard: the Claude Code PreToolUse hook for every session on this box (spec APS-Conecta/.github#80), which
// ../install.sh adds for Bash, Read, Grep and Glob. It refuses, with a reason the agent reads, killing processes by
// name or pattern (container processes show up in the host's ps), reading secret files, and a recursive rm with a
// wildcard among the lanes' folders in the shared scratchpad. Run as the hook
// (`node box-guard.mjs`), it reads the hook's JSON on stdin and blocks with exit code 2 and the reason on stderr.
// A bash check is a pattern match over the command, best effort: quoted text is scanned as words too, so
// `bash -c "..."` is caught. A line whose commands only name a secret file (NO_READ) passes, unless it has a
// substitution, a redirect from a file or a pipe, any of which can read the file.

import assert from 'node:assert/strict'
import { basename, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const KILL = 'kill by name or pattern is blocked on this shared box; find the pid and run kill <pid>'
const SWEEP = 'a wildcard here deletes the folders of other lanes that still run; delete only your own folder, by its exact path: rm -rf <scratchpad>/<your folder>'
const SECRET = 'secret files are off limits: env files, credentials, tokens, ~/.pi, ~/.ssh, ~/.config/gh'
// env files (templates such as .env.example pass), credential dirs and files, and a process's environment.
const SECRET_PATHS = [
  /(?<![\w.-])\.(pi|ssh|git-credentials|netrc|config\/gh)(?![\w.-])/,
  /(?<![\w.-])\.env(\.(?!example|sample|template|dist)[\w-]+)?(?![\w.-])/,
  /\/proc\/[^\s/]+\/environ/,
  /(?<![\w-])\.?credentials\.json(?![\w.-])/,
  /\/run\/secrets(?![\w.-])/,
]
// Commands that name a file without reading it, and git's subcommands that do the same (`git add` stays checked:
// a staged secret is one push away from GitHub; `commit -F` reads its file).
const NO_READ = new Set(['echo', 'printf', 'ls', 'touch', 'chmod', 'chown', 'mkdir', 'rm', 'test', '['])
const GIT_NO_READ = new Set(['commit', 'rm', 'mv', 'check-ignore', 'status'])
const MAY_READ = /[$`<|]/
const gitSub = args => { for (let i = 0; i < args.length; i++) if (['-C', '-c'].includes(args[i])) i++; else if (!args[i].startsWith('-')) return args[i] }
const reads = ([w, ...args]) => !NO_READ.has(w)
  && !(w === 'git' && GIT_NO_READ.has(gitSub(args)) && !args.some(a => /^-\w*F|^--file/.test(a)))
// Words that run the next word as a command: skipped, with their options, to reach the real command.
const WRAPPERS = new Set(['sudo', 'doas', 'env', 'nohup', 'exec', 'command', 'builtin', 'time', 'nice', 'timeout',
  'xargs', 'bash', 'sh', 'zsh', 'dash', 'eval', 'then', 'do', 'else', 'if', 'elif', 'while', 'until', '!', '{', '}'])
const WITH_VALUE = { sudo: ['-u', '-g'], nice: ['-n'], timeout: ['-s', '-k'], xargs: ['-n', '-I', '-P', '-L', '-d', '-E', '-s', '-a'] }

// The simple commands of a bash line, as word lists.
function commands(line) {
  const out = []
  for (const seg of line.replace(/\\\n/g, ' ').replace(/[`'"()]/g, ' ').split(/&&|\|\||[;&|\n]/)) {
    let words = seg.trim().split(/\s+/).filter(w => w && !/^\d*[<>]/.test(w))
    for (;;) {
      while (words[0] && /^\w+=/.test(words[0])) words = words.slice(1)
      const w = basename(words[0] ?? '')
      if (!WRAPPERS.has(w) || (w === 'env' && !words.slice(1).some(x => !x.startsWith('-') && !x.includes('=')))) break
      let i = 1
      while (words[i]?.startsWith('-')) i += WITH_VALUE[w]?.includes(words[i]) ? 2 : 1
      if (w === 'timeout') i++
      words = words.slice(i)
    }
    if (words.length) out.push([basename(words[0].replace(/^\\/, '')), ...words.slice(1)])
  }
  return out
}

// kill [-SIG | -s SIG | -n NUM] [--] pid...: a pid is a positive number, %job, $VAR or $!.
function kill(args) {
  if (['-l', '-L'].includes(args[0])) return false
  let i = ['-s', '-n'].includes(args[0]) ? 2 : /^-\w+$/.test(args[0]) ? 1 : 0
  if (args[i] === '--') i++
  const pids = args.slice(i)
  return !pids.length || !pids.every(p => /^([1-9]\d*|%\S+|\$(\w+|\{\w+\}|!))$/.test(p))
}

// rm -r of a wildcard at the scratchpad's own level, where every lane has its folder; inside one folder it passes.
// Variables set in the command are filled in, and relative targets follow its cd.
const LANES = /^\/tmp\/claude-\d+\/(.+\/)?scratchpad\/[^/]*[*?[]/
function sweeps(command, cwd) {
  const vars = {}, line = command.replace(/["']/g, '')
  const fill = s => s.replace(/\$(?:(\w+)|\{(\w+)[^}]*\})/g, (m, a, b) => vars[a ?? b] ?? m)
  for (const [, name, value] of line.matchAll(/(?<![\w-])(\w+)=([^\s;&|]+)/g)) vars[name] = fill(value)
  let dir = cwd
  return commands(fill(line)).some(([w, ...args]) => {
    if (w === 'cd') dir = resolve(dir, args[0] ?? '/')
    return w === 'rm' && args.some(a => /^(-\w*[rR]|--recursive$)/.test(a)) && args.some(a => LANES.test(resolve(dir, a)))
  })
}

const secret = text => SECRET_PATHS.some(re => re.test(text))

// The reason a tool call is refused, else null. Grep's pattern is a search pattern, not a path, so it is not read.
export function check(tool, input = {}, cwd = '/') {
  if (tool === 'Bash') {
    const command = String(input.command ?? ''), cmds = commands(command)
    if (secret(command) && (MAY_READ.test(command) || cmds.some(c => reads(c) && c.some(w => secret(w))))) return SECRET
    if (sweeps(command, cwd)) return SWEEP
    return cmds.some(([w, ...args]) => w === 'pkill' || w === 'killall' || (w === 'kill' && kill(args))) ? KILL : null
  }
  const paths = { Read: [input.file_path], Grep: [input.path, input.glob], Glob: [input.pattern, input.path] }[tool] ?? []
  return paths.some(p => p && secret(String(p))) ? SECRET : null
}

export function selfTest() {
  const bash = command => check('Bash', { command })
  for (const c of ['pkill -f node', 'sudo killall php-fpm', 'kill $(pgrep -f vite)', 'pgrep vite | xargs kill',
    'bash -c "pkill node"', 'kill -9 -1', 'kill -- -1234'])
    assert.equal(bash(c), KILL, c)
  for (const c of ['cat .env', 'grep KEY /srv/app/.env.local', 'cat ~/.pi/agent/auth.json', 'cat /proc/1/environ',
    'cat ~/.ssh/id_ed25519', 'cat /root/.config/gh/hosts.yml', 'cp ~/.git-credentials /tmp/x', 'cat ~/.claude/.credentials.json',
    'jq . /srv/app/credentials.json', 'cat /run/secrets/token', 'source .env', 'cat < .env', 'git show HEAD:.env',
    'cat <.env', 'cat <~/.git-credentials', 'base64 0<.env', 'echo "$(cat .env)"', 'echo `cat .env`', 'echo .env | xargs cat',
    'git commit -F .env', 'git add .env', 'grep -r x /run/secrets'])
    assert.equal(bash(c), SECRET, c)
  for (const c of ['kill 1234', 'kill -TERM 1234 5678', 'kill -s TERM 42', 'kill %1', 'kill $PID', 'cat .env.example',
    'git log --oneline', 'node pipeline/aps-pipeline.mjs queue', 'echo done > notes.txt', 'echo .env >> .gitignore',
    'git commit -m "ignore .env"', 'git -C /x commit -m "ignore .env"', 'git add .env.example', 'ls -la ~/.ssh', 'kill -l',
    'rm -f .env'])
    assert.equal(bash(c), null, c)
  assert.equal(check('Read', { file_path: '/root/.pi/agent/auth.json' }), SECRET)
  // A wildcard may only stand inside a lane's own folder of the scratchpad (2026-12-27: `rm -rf <scratchpad>/lane-*`).
  const pad = '/tmp/claude-0/s/1/scratchpad'
  for (const c of [`rm -rf ${pad}/lane-*`, `rm -rf ${pad}/*`, `rm -fr -- "${pad}"/lane-?bc`, `rm --recursive ${pad}//lane-[ab]*/out`,
    `rm -rf ${pad}/lane-abc123 ${pad}/lane-d*`, `rm -rf ${pad}/lane-abc123/../lane-*`, `S=${pad}; rm -rf "$S"/lane-*`,
    `B=/tmp/claude-0/s/1 S="$B/scratchpad"; rm -rf \${S:?}/lane-*`, `cd ${pad} && rm -r lane-*`, `bash -c "rm -rf ${pad}/lane-*"`])
    assert.equal(bash(c), SWEEP, c)
  assert.equal(check('Bash', { command: 'rm -rf lane-*' }, pad), SWEEP, 'a relative target starts at the session cwd')
  for (const c of [`rm -rf ${pad}/lane-abc123`, `rm -rf ${pad}/lane-abc123/*`, `cd ${pad}/lane-abc123 && rm -rf *`,
    `D=${pad}/lane-abc123; rm -rf "$D"/*`, `D=$(mktemp -d ${pad}/lane-XXXXXX); rm -rf "$D"`, `rm -f ${pad}/*.log`,
    `ls -d ${pad}/lane-*`, 'rm -rf dist/*', 'rm -rf /srv/app/scratchpad/*'])
    assert.equal(bash(c), null, c)
  assert.equal(check('Glob', { pattern: '**/.env.local' }), SECRET)
  assert.equal(check('Read', { file_path: '/srv/app/credentials.json' }), SECRET)
  assert.equal(check('Grep', { pattern: 'x', path: '/root/.ssh' }), SECRET)
  assert.equal(check('Grep', { pattern: 'x', path: '/run/secrets' }), SECRET)
  assert.equal(check('Read', { file_path: '/root/aps/README.md' }), null)
  assert.equal(check('Grep', { pattern: '\\.env', path: '/root/aps' }), null, 'a search pattern is not a path')
  assert.equal(check('Edit', { file_path: '/srv/app/.env' }), null, 'only the four tools are checked')
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let raw = ''
  for await (const chunk of process.stdin) raw += chunk
  const { tool_name: tool, tool_input: input, cwd } = JSON.parse(raw || '{}')
  const reason = check(tool, input, cwd)
  if (reason) {
    process.stderr.write(`box-guard: ${reason}\n`)
    process.exit(2)
  }
}
