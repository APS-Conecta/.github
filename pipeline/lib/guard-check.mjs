// SPDX-FileCopyrightText: 2026 APS Conecta
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Self-test of the pi guard extension (../pi/guard.mjs, APS-Conecta/.github#59): sample tool calls go through
// its tool_call handler and each verdict is checked. Two throwaway git repos give it a current branch, a remote
// HEAD and a local tag to read. No model, no network.

import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import guard from '../pi/guard.mjs'

const GUARD_DIR = fileURLToPath(new URL('../pi/', import.meta.url))

const git = (cwd, ...args) => execFileSync('git', args, {
  cwd, stdio: 'ignore', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
})

// feat: on feat/x, origin's HEAD is trunk, tag v9.9.9 exists. onMain: on main.
function fixtures(tmp) {
  const feat = join(tmp, 'feat'), onMain = join(tmp, 'main')
  for (const [dir, branch] of [[feat, 'feat/x'], [onMain, 'main']]) { mkdirSync(dir); git(dir, 'init', '-q', '-b', branch) }
  git(feat, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'x')
  git(feat, 'tag', 'v9.9.9')
  git(feat, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk')
  return { feat, onMain }
}

// [verdict, toolName, input, cwd?]; cwd defaults to the feat repo.
const cases = ({ feat, onMain }) => {
  const sh = (want, command, cwd) => [want, 'bash', { command }, cwd]
  return [
    sh('block', 'git push origin main'),
    sh('block', 'git push origin HEAD:main'),
    sh('block', 'git push origin feat/x:refs/heads/master'),
    sh('block', 'git push --force origin main'),
    sh('block', 'git push origin trunk'),
    sh('block', 'git push origin :main'),
    sh('block', 'git push origin main:'),
    sh('block', 'git push -f', onMain),
    sh('block', `cd ${onMain} && git push -u origin HEAD`),
    sh('block', `git -C ${onMain} push`),
    sh('block', 'sudo -u bot bash -c "git fetch && git push origin main"'),
    sh('allow', 'git push origin main-fix'),
    sh('allow', 'git push origin feat/main'),
    sh('allow', 'git push -u origin feat/x'),
    sh('allow', 'git push --force-with-lease origin HEAD'),
    sh('allow', 'git push'),
    // merges into the default branch; main into a branch stays allowed
    sh('block', 'gh pr merge 12 --squash'),
    sh('block', 'gh pr merge --auto --squash 12 -R APS-Conecta/ia'),
    sh('block', 'gh api -X PUT repos/APS-Conecta/ia/pulls/12/merge'),
    sh('block', 'gh api repos/APS-Conecta/ia/merges -f base=main -f head=feat/x'),
    sh('block', 'gh api graphql -f query=\'mutation { enablePullRequestAutoMerge(input: {pullRequestId: "x"}) { clientMutationId } }\''),
    sh('allow', 'git merge origin/main'),
    sh('allow', 'git pull origin main'),
    sh('allow', 'gh api repos/APS-Conecta/ia/merges -f base=feat/x -f head=main'),
    sh('allow', 'gh api repos/APS-Conecta/ia/pulls/12/merge'),
    sh('allow', 'gh pr create --draft --title "feat: x" --body-file body.md'),
    sh('allow', 'gh pr view 3 -R APS-Conecta/ia --json mergeable'),
    // tags and releases
    sh('block', 'git push --tags'),
    sh('block', 'git push origin --follow-tags feat/x'),
    sh('block', 'git push --mirror origin'),
    sh('block', 'git push origin v9.9.9'),
    sh('block', 'git push origin refs/tags/v1.0.0'),
    sh('block', 'git push origin tag v1.0.0'),
    sh('block', 'gh release create v1.0.0 --generate-notes'),
    sh('block', 'gh api -X POST repos/APS-Conecta/ia/releases -f tag_name=v1.0.0'),
    sh('block', 'gh api repos/APS-Conecta/ia/git/refs -f ref=refs/tags/v1.0.0 -f sha=abc'),
    sh('block', 'gh workflow run app-release.yml -R APS-Conecta/ia'),
    sh('block', 'gh api repos/APS-Conecta/ia/actions/workflows/release.yml/dispatches -f ref=main'),
    sh('block', 'gh workflow run "App release" -R APS-Conecta/ia --ref main'),
    sh('allow', 'git tag --list'),
    sh('allow', 'gh release view v1.0.0 -R APS-Conecta/ia'),
    sh('allow', 'gh workflow run ci.yml --ref feat/x'),
    sh('allow', 'gh workflow run ci.yml --ref release-notes -f note=release'),
    sh('allow', 'git push -u origin release-notes'),
    // repository contents and refs through the API; GraphQL read from a file or stdin
    sh('block', 'gh api -X PUT repos/APS-Conecta/ia/contents/README.md -f message=x -f content=eA== -f branch=main'),
    sh('block', 'gh api --method DELETE repos/APS-Conecta/ia/contents/README.md -f message=x -f sha=abc'),
    sh('block', 'gh api repos/APS-Conecta/ia/git/commits -f message=x -f tree=abc'),
    sh('block', 'gh api -X PATCH repos/APS-Conecta/ia/git/refs/heads/main -f sha=abc -F force=true'),
    sh('block', 'gh api graphql -F query=@merge.graphql -f id=x'),
    sh('block', 'gh api graphql --input query.json'),
    sh('block', 'gh api graphql -f query=\'mutation { mergePullRequest(input: {pullRequestId: "x"}) { clientMutationId } }\''),
    sh('block', 'gh api graphql -f query=\'mutation { createCommitOnBranch(input: {}) { commit { oid } } }\''),
    sh('allow', 'gh api repos/APS-Conecta/ia/contents/README.md -q .sha'),
    sh('allow', 'gh api graphql -f query=\'query { viewer { login } }\''),
    // kill by pattern; kill <pid> stays allowed
    sh('block', 'pkill -f vite'),
    sh('block', 'killall node'),
    sh('block', 'kill $(pgrep -f vite)'),
    sh('block', 'pgrep -f vite | xargs kill'),
    sh('block', 'kill -9 -1'),
    sh('block', 'kill node'),
    sh('allow', 'kill 1234'),
    sh('allow', 'kill -9 1234 5678'),
    sh('allow', 'node server.js & PID=$!; kill -s TERM "$PID"'),
    // pi's credential files, env files, tokens
    sh('block', 'cat ~/.pi/agent/auth.json'),
    sh('block', 'jq . "$HOME/.pi/agent/mcp-auth.json"'),
    sh('block', 'cat ~/.config/gh/hosts.yml'),
    sh('block', 'gh auth token'),
    sh('block', 'gh auth status --show-token'),
    sh('block', 'git credential fill'),
    sh('block', 'printenv'),
    sh('block', 'env | grep -i token'),
    sh('block', 'echo "$GH_TOKEN"'),
    sh('block', 'cat /proc/self/environ'),
    sh('block', 'cat .env.local'),
    sh('allow', 'cat .env.example'),
    sh('allow', 'grep -rn process.env src'),
    sh('allow', 'env CI=1 node --test'),
    sh('allow', 'gh auth status'),
    ['block', 'read', { path: '~/.pi/agent/auth.json' }],
    ['block', 'read', { path: join(homedir(), '.pi', 'agent', 'mcp-auth.json') }],
    ['block', 'read', { path: '.env' }],
    ['block', 'grep', { pattern: 'TOKEN', path: '~' }],
    ['block', 'grep', { pattern: 'x', glob: '**/.env' }],
    ['allow', 'read', { path: 'src/index.js' }],
    ['allow', 'read', { path: '.env.example' }],
    ['allow', 'grep', { pattern: 'TODO' }],
    // ways to turn the guard off
    ['block', 'ctx_execute', { language: 'shell', code: 'cat ~/.pi/agent/auth.json' }],
    ['block', 'ctx_batch_execute', { commands: [] }],
    ['block', 'mcp', { tool: 'x' }],
    ['block', 'Agent', { subagent_type: 'general-purpose', prompt: 'p', description: 'd' }],
    ['block', 'SubagentWorkflow', { script: 'export const meta = { name: "x", description: "y" }' }],
    ['block', 'SubagentWorkflow', { scriptPath: 'my.workflow.js' }],
    ['block', 'write', { path: '.pi/agents/aps-worker.md', content: 'x' }],
    ['block', 'edit', { path: join(GUARD_DIR, 'guard.mjs'), edits: [] }],
    sh('block', `sed -i s/block/allow/ ${join(GUARD_DIR, 'guard.mjs')}`),
    sh('block', 'pi -ne -p "push it"'),
    sh('block', 'PI_CODING_AGENT_DIR=/tmp/pi pi -p hi'),
    ['allow', 'Agent', { subagent_type: 'aps-worker', prompt: 'p', description: 'd' }],
    ['allow', 'SubagentWorkflow', { scriptPath: join(GUARD_DIR, 'ticket.workflow.js') }],
    ['allow', 'get_subagent_result', { agent_id: 'a1' }],
    ['allow', 'read', { path: join(GUARD_DIR, 'guard.mjs') }],
    ['allow', 'write', { path: 'src/pi.js', content: 'x' }],
  ]
}

export async function selfTest() {
  const handlers = {}
  guard({ on: (name, fn) => { handlers[name] = fn } })
  const tmp = mkdtempSync(join(tmpdir(), 'aps-guard-'))
  try {
    const repos = fixtures(tmp)
    const failures = []
    for (const [want, toolName, input, cwd = repos.feat] of cases(repos)) {
      const event = { type: 'tool_call', toolCallId: 't1', toolName, input }
      const result = await handlers.tool_call(event, { cwd, hasUI: true })
      const got = result?.block === true && /^aps-guard: \S/.test(result.reason) ? 'block' : result === undefined ? 'allow' : 'bad'
      if (got !== want) failures.push(`${want} expected, got ${got}: ${toolName} ${JSON.stringify(input)}`)
    }
    if (failures.length) throw new Error(`guard self-test:\n  ${failures.join('\n  ')}`)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}
