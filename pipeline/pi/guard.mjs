// SPDX-FileCopyrightText: 2026 APS Conecta
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// aps-guard: the pi extension every pipeline pi run loads (APS-Conecta/.github#59, spec #57). Its tool_call
// handler refuses, with a reason the agent reads, what a pipeline agent must never do on this shared box. It
// blocks outright and never asks: in RPC mode ctx.hasUI is true, so a dialog would wait for an answer the
// driver never sends. Plain ESM with no pi imports, so plain Node loads it for the self-test
// (node pipeline/aps-pipeline.mjs --self-test, through lib/guard-check.mjs).
//
// Default branch of a push: main, master, and the branch the remote's HEAD names in the command's repo
// (git symbolic-ref refs/remotes/<remote>/HEAD: local, no network; known when the remote is a name).
// The command's repo is the cwd, changed by `cd <dir>` earlier in the command or by `git -C <dir>`.
// A bash check is a pattern match over the command, best effort: quoted text is scanned as words too, so
// `bash -c "..."` is caught, and so is the rare commit message that spells out a blocked command.

import { execFileSync } from 'node:child_process'
import { homedir } from 'node:os'
import { basename, dirname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const PUSH = 'pushes to the default branch are blocked; push a feature branch and open a draft PR'
const MERGE = 'merges into the default branch are blocked; leave the PR as a draft for Claude to merge'
const TAG = 'tag pushes and releases are blocked; Claude cuts releases after the merge'
const KILL = 'kill by pattern is blocked; find the pid and run kill <pid>'
const SECRET = "secrets are off limits: pi's files, env files, credentials and tokens"
const TOOL = 'this tool runs outside the guard; use bash, read, grep, find, ls, edit or write'
const AGENT = 'pipeline agents spawn only aps-worker agents, which load this guard'
const WORKFLOW = "only the pipeline's own workflow scripts run here"
const GUARD = 'the guard, its scripts and nested pi runs are off limits'
const CONTENTS = 'API writes to repository contents and refs are blocked; commit in your clone and push a feature branch'
const QUERY_FILE = 'a GraphQL query read from a file or stdin is blocked; pass it inline with -f query=...'
const MERGES = /\b(mergePullRequest|enablePullRequestAutoMerge|enqueuePullRequest|mergeBranch)\b/
const REF_WRITES = /\b(createCommitOnBranch|createRef|updateRefs?|deleteRef)\b/
// Paths no agent reads or writes: pi's dirs (credentials, settings, agents, extensions), other credential
// files, env files (templates such as .env.example pass) and a process's environment.
const SECRET_PATHS = [
  /(?<![\w.-])\.(pi|ssh|git-credentials|netrc|config\/gh)(?![\w.-])/,
  /(?<![\w.-])\.env(\.(?!example|sample|template|dist)[\w-]+)?(?![\w.-])/,
  /\/proc\/[^\s/]+\/environ/,
]
const TOKEN_VARS = /\$\{?[A-Z0-9_]*(TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|PRIVATE_KEY|CREDENTIAL)|PI_CODING_AGENT_DIR/
// This guard's dir also holds the pipeline's workflow scripts: they run, but nobody edits them mid-run.
const GUARD_DIR = dirname(fileURLToPath(import.meta.url))
const inGuardDir = p => p === GUARD_DIR || p.startsWith(GUARD_DIR + sep)
const FILE_TOOLS = new Set(['read', 'write', 'edit', 'grep', 'find', 'ls'])

// Words that run the next word as a command: skipped, with their options, to reach the real command.
const WRAPPERS = new Set(['sudo', 'doas', 'env', 'nohup', 'exec', 'command', 'builtin', 'time', 'nice', 'timeout',
  'xargs', 'bash', 'sh', 'zsh', 'dash', 'eval', 'then', 'do', 'else', 'if', 'elif', 'while', 'until', '!', '{', '}'])
const WITH_VALUE = { sudo: ['-u', '-g'], nice: ['-n'], timeout: ['-s', '-k'], xargs: ['-n', '-I', '-P', '-L', '-d', '-E', '-s', '-a'] }

function gitOut(cwd, ...args) {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).trim()
  } catch { return null }
}

const expand = p => p.replace(/^~(?=\/|$)/, homedir()).replace(/^\$\{?HOME\}?(?=\/|$)/, homedir())

// Simple commands of a bash line, as word lists, each with the directory it runs in.
function commands(line, cwd) {
  const out = []
  const flat = line.replace(/\\\n/g, ' ').replace(/[`'"()]/g, ' ')
  for (const seg of flat.split(/&&|\|\||[;&|\n]/)) {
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
    if (!words.length) continue
    words[0] = basename(words[0].replace(/^\\/, ''))
    if (words[0] === 'cd') cwd = resolve(cwd, expand(words[1] ?? homedir()))
    out.push({ words, cwd })
  }
  return out
}

function defaults(cwd, remote) {
  const set = new Set(['main', 'master'])
  const head = /^[\w.-]+$/.test(remote) && gitOut(cwd, 'symbolic-ref', '--short', '-q', `refs/remotes/${remote}/HEAD`)
  if (head) set.add(head.slice(remote.length + 1))
  return set
}

function gitPush(args, cwd) {
  const pos = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '--') { pos.push(...args.slice(i + 1)); break }
    if (['--tags', '--follow-tags'].includes(a)) return TAG
    if (['--mirror', '--all', '--branches'].includes(a)) return PUSH
    if (['-o', '--push-option', '--repo', '--receive-pack', '--exec'].includes(a)) i++
    else if (!a.startsWith('-')) pos.push(a)
  }
  const [remote = 'origin', ...specs] = pos
  const branch = gitOut(cwd, 'symbolic-ref', '--short', '-q', 'HEAD')
  const targets = specs.length ? [] : [branch, gitOut(cwd, 'config', '--get', `branch.${branch}.merge`)]
  for (const spec of specs) {
    const [src, to] = spec.replace(/^\+/, '').split(/:(.*)/s)
    const dst = to || src
    if (spec === 'tag' || /^refs\/tags\//.test(src) || /^refs\/tags\//.test(dst)) return TAG
    if (src === dst && !src.startsWith('refs/') && gitOut(cwd, 'show-ref', '--verify', '-q', `refs/tags/${src}`) !== null) return TAG
    targets.push(['HEAD', '@'].includes(dst) ? branch : dst)
  }
  const branches = defaults(cwd, remote)
  if (targets.some(t => t && branches.has(t.replace(/^refs\/heads\//, '')))) return PUSH
}

function gitCmd(words, cwd) {
  let i = 1
  for (; words[i]?.startsWith('-'); i++) {
    if (words[i] === '-C') cwd = resolve(cwd, expand(words[++i] ?? ''))
    else if (words[i] === '-c') i++
  }
  if (words[i] === 'push') return gitPush(words.slice(i + 1), cwd)
  if (words[i] === 'credential') return SECRET
}

// gh api: a write is a method other than GET, or fields without a method (gh then POSTs). The pipeline never writes
// contents or refs through the API, so every such write is blocked; so is a GraphQL query the command line does not show.
function ghApi(args, cwd) {
  let method, endpoint
  const fields = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '-X' || a === '--method') method = args[++i]
    else if (/^(-X|--method=)./.test(a)) method = a.replace(/^(-X|--method=)/, '')
    else if (['-f', '-F', '--field', '--raw-field'].includes(a)) fields.push(args[++i] ?? '')
    else if (a === '--input') fields.push('')
    else if (['-H', '--header', '-q', '--jq', '-t', '--template', '--hostname', '--cache', '-p', '--preview'].includes(a)) i++
    else if (!a.startsWith('-')) endpoint ??= a.replace(/^\/|\?.*$/g, '')
  }
  if (endpoint === 'graphql') {
    if (args.includes('--input') || fields.some(f => f.startsWith('query=@'))) return QUERY_FILE
    const text = args.join(' ')
    return MERGES.test(text) ? MERGE : REF_WRITES.test(text) ? CONTENTS : undefined
  }
  if (!(method ? method.toUpperCase() !== 'GET' : fields.length)) return
  if (/\/pulls\/\d+\/merge$/.test(endpoint)) return MERGE
  if (/\/releases(\/|$)|release[^/]*\/dispatches$/.test(endpoint)) return TAG
  if (/\/(contents|git\/(refs|commits|trees|blobs|tags))(\/|$)/.test(endpoint)) return CONTENTS
  const base = fields.find(f => f.startsWith('base='))?.slice(5)
  if (/\/merges$/.test(endpoint) && (!base || defaults(cwd, 'origin').has(base))) return MERGE
}

// The words of `gh workflow run` that name the workflow: neither a flag nor a flag's value.
function workflowNames(args) {
  const valued = ['-r', '--ref', '-f', '--raw-field', '-F', '--field', '-R', '--repo']
  return args.slice(args.indexOf('run') + 1).filter((a, i, xs) => !a.startsWith('-') && !valued.includes(xs[i - 1]))
}

function ghCmd(words, cwd) {
  const args = words.slice(1)
  const [group, sub] = args.filter((a, i) => !a.startsWith('-') && !['-R', '--repo'].includes(args[i - 1]))
  if (group === 'pr' && sub === 'merge') return MERGE
  if (group === 'auth' && (sub === 'token' || args.some(a => ['-t', '--show-token'].includes(a)))) return SECRET
  if (group === 'release' && !['list', 'view', 'download', 'verify', 'verify-asset'].includes(sub)) return TAG
  if (group === 'workflow' && sub === 'run' && workflowNames(args).some(w => /release/i.test(w))) return TAG
  if (group === 'api') return ghApi(args.slice(args.indexOf('api') + 1), cwd)
}

// kill [-SIG | -s SIG | -n NUM] [--] pid...: a pid is a positive number, %job, $VAR or $!.
function killCmd(words) {
  const args = words.slice(1)
  let i = ['-s', '-n'].includes(args[0]) ? 2 : /^-\w+$/.test(args[0]) ? 1 : 0
  if (args[i] === '--') i++
  const pids = args.slice(i)
  if (!pids.length || !pids.every(p => /^([1-9]\d*|%\S+|\$(\w+|\{\w+\}|!))$/.test(p))) return KILL
}

// Commands that print the whole environment: env and export/declare/typeset/set with no names.
const dumpsEnv = words => (words[0] !== 'set' || words.length === 1) && words.slice(1).every(w => w.startsWith('-')) ? SECRET : undefined

const RULES = { __proto__: null, git: gitCmd, gh: ghCmd, kill: killCmd, pkill: () => KILL, killall: () => KILL,
  pi: () => GUARD, printenv: () => SECRET, env: dumpsEnv, export: dumpsEnv, declare: dumpsEnv, typeset: dumpsEnv, set: dumpsEnv }

function bash(command, cwd) {
  if (TOKEN_VARS.test(command) || SECRET_PATHS.some(re => re.test(command))) return SECRET
  if (command.includes(GUARD_DIR)) return GUARD
  for (const { words, cwd: dir } of commands(command, cwd)) {
    const reason = RULES[words[0]]?.(words, dir)
    if (reason) return reason
  }
}

export function check(toolName, input, cwd) {
  if (/^(ctx_|mcp)/i.test(toolName)) return TOOL
  if (toolName === 'Agent') return input?.resume || /^aps-worker$/i.test(input?.subagent_type) ? undefined : AGENT
  if (toolName === 'SubagentWorkflow') return input?.scriptPath && inGuardDir(resolve(cwd, expand(String(input.scriptPath)))) ? undefined : WORKFLOW
  if (toolName === 'bash') return bash(String(input?.command ?? ''), cwd)
  if (FILE_TOOLS.has(toolName)) {
    const path = resolve(cwd, expand(String(input?.path ?? '.')))
    if ([path, String(input?.glob ?? '')].some(p => SECRET_PATHS.some(re => re.test(p)))) return SECRET
    if ((toolName === 'write' || toolName === 'edit') && inGuardDir(path)) return GUARD
    // grep searches hidden files: a search from home or above reaches pi's credentials
    if (toolName === 'grep' && `${homedir()}/`.startsWith(path.replace(/\/?$/, '/'))) return SECRET
  }
}

export default function guard(pi) {
  pi.on('tool_call', async (event, ctx) => {
    const reason = check(event.toolName, event.input ?? {}, ctx?.cwd ?? process.cwd())
    return reason ? { block: true, reason: `aps-guard: ${reason}` } : undefined
  })
}
