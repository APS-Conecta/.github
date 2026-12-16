// SPDX-FileCopyrightText: 2026 APS Conecta
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Helpers the modules' self-tests share (spec APS-Conecta/.github#57). No command and no self-test of its own.

import { readFileSync } from 'node:fs'
import vm from 'node:vm'

// Runs a workflow script the way pi's workflow tool runs it: `export` stripped from meta, the body wrapped in an async
// function, in a vm context that holds only pi's workflow globals, with Date.now and Math.random throwing. Each
// agent() call is recorded and gets `answer(opts, prompt)`; null or undefined is an agent with no result. Returns the
// script's result, through JSON as pi passes it, and the calls.
export async function runWorkflow(script, args, answer) {
  const calls = []
  const ctx = vm.createContext({
    args,
    budget: { total: null, spent: () => 0, remaining: () => Infinity },
    log: () => {},
    phase: () => {},
    agent: async (prompt, opts = {}) => {
      calls.push({ prompt, opts })
      return answer(opts, prompt) ?? null
    },
    parallel: thunks => Promise.all(thunks.map(t => Promise.resolve().then(t).catch(() => null))),
    pipeline: () => { throw new Error('the pipeline scripts use no pipeline()') },
    workflow: () => { throw new Error("workflow() is the driver's wrapper's, not a pipeline script's") },
  }, { codeGeneration: { strings: false, wasm: false } })
  vm.runInContext("Date.now = Math.random = () => { throw new Error('unavailable in workflow scripts') }", ctx)
  const body = readFileSync(script, 'utf8').replace(/^export const meta\b/m, 'const meta')
  const result = await vm.runInContext(`(async () => {\n${body}\n})()`, ctx)
  return { result: JSON.parse(JSON.stringify(result)), calls }
}

// Sets environment variables (undefined unsets one) and returns the function that puts them back as they were.
export function setEnv(vars) {
  const saved = Object.fromEntries(Object.keys(vars).map(k => [k, process.env[k]]))
  const set = v => { for (const [k, x] of Object.entries(v)) if (x === undefined) delete process.env[k]; else process.env[k] = x }
  set(vars)
  return () => set(saved)
}
