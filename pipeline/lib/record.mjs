// SPDX-FileCopyrightText: 2026 APS Conecta
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The result record: the one short record every ticket run ends with (spec APS-Conecta/.github#80).
// The ticket workflow returns its part as the Workflow's value; `end` (./run.mjs) adds the tokens.
//
//   outcome    ready | question | parked | already_done | waiting
//   ticket     "APS-Conecta/<repo>#<n>"
//   pr, sha    the PR number and its head sha, or null (both set when ready or waiting)
//   tier       full | light, or null before review; rounds: 0-3
//   ruling     a short summary of the last ruling ("" when none)
//   reason     why the run parked (set for parked), the slow checks it waits on (set for waiting), else null
//   question   {text, options: [string], pick} when outcome is question, else null
//   tokens     {<role>: {in, cached, out}}: the Claude tokens of the run's agents by role        (end)
//
// validate(record) checks a whole record; validate(record, {workflow: true}) checks the workflow's value, which has
// no tokens. Both throw one error that lists every problem, and return the record.

import assert from 'node:assert/strict'

export const OUTCOMES = ['ready', 'question', 'parked', 'already_done', 'waiting']

// A ticket ref, `<owner>/<repo>#<n>`, as {owner, repo, number}; null when it is not one. The one parser of a ref.
export const parseRef = ref => {
  const m = /^([\w.-]+)\/([\w.-]+)#(\d+)$/.exec(String(ref))
  return m && { owner: m[1], repo: m[2], number: Number(m[3]) }
}
const str = v => typeof v === 'string'
const count = v => Number.isInteger(v) && v >= 0

const FIELDS = {
  outcome: v => OUTCOMES.includes(v),
  ticket: v => str(v) && !!parseRef(v),
  pr: v => v === null || (Number.isInteger(v) && v > 0),
  sha: v => v === null || (str(v) && /^[0-9a-f]{7,40}$/.test(v)),
  tier: v => v === null || v === 'full' || v === 'light',
  rounds: v => count(v) && v <= 3,
  ruling: str,
  reason: v => v === null || (str(v) && v.trim() !== ''),
  question: v => v === null || (str(v?.text) && Array.isArray(v.options) && v.options.every(str) && str(v.pick)),
  tokens: v => !!v && typeof v === 'object' && Object.values(v).every(t => count(t?.in) && count(t?.cached) && count(t?.out)),
}

const RULES = [
  r => r.outcome === 'parked' && !r.reason && 'parked needs a reason',
  r => r.outcome === 'question' && !r.question && 'question needs the question',
  r => r.outcome === 'ready' && (!r.pr || !r.sha) && 'ready needs the PR and its head sha',
  r => r.outcome === 'waiting' && (!r.pr || !r.sha || !r.reason) && 'waiting needs the PR, its head sha and the slow checks',
]

// Checks a record against `fields` (name -> test) and `rules` (record -> a problem, else false). Throws one error that
// names every bad field and every broken rule, and never a field's value: values are model text, and the error can
// reach a ticket comment. Returns the record.
export function checkRecord(what, record, fields, rules) {
  const r = record ?? {}
  const problems = [...Object.keys(fields).filter(k => !(k in r) || !fields[k](r[k])), ...rules.map(rule => rule(r)).filter(Boolean)]
  if (problems.length) throw new Error(`invalid ${what}: ${problems.join('; ')}`)
  return record
}

export function validate(record, { workflow = false } = {}) {
  const fields = Object.fromEntries(Object.entries(FIELDS).filter(([k]) => !workflow || k !== 'tokens'))
  return checkRecord('result record', record, fields, RULES)
}

export function selfTest() {
  const ready = { outcome: 'ready', ticket: 'APS-Conecta/aps-common#26', pr: 41, sha: 'a1b2c3d', tier: 'light', rounds: 1,
    ruling: 'no must-fix', reason: null, question: null }
  validate(ready, { workflow: true })
  // The one parser of a ticket ref.
  assert.deepEqual([parseRef('APS-Conecta/aps-common#26'), parseRef('aps-common#26'), parseRef('APS-Conecta/a#b')],
    [{ owner: 'APS-Conecta', repo: 'aps-common', number: 26 }, null, null])
  const full = { ...ready, tokens: { implement: { in: 1, cached: 5, out: 2 }, ruling: { in: 3, cached: 0, out: 0 } } }
  validate(full)
  validate({ ...full, tokens: {} })
  validate({ ...ready, outcome: 'question', pr: null, sha: null, tier: null, rounds: 0,
    question: { text: 'Which parser?', options: ['csv', 'xlsx'], pick: 'csv' } }, { workflow: true })
  const bad = (record, opts, want) => assert.throws(() => validate(record, opts), want)
  bad({ ...ready, tokens: undefined }, {}, /^Error: invalid result record: tokens$/)
  bad({ ...full, tokens: { implement: { in: 1, out: 2 } } }, {}, /^Error: invalid result record: tokens$/)
  bad({ ...ready, outcome: 'merged' }, { workflow: true }, /^Error: invalid result record: outcome$/)
  bad({ ...ready, ticket: 'aps-common#26', rounds: 4 }, { workflow: true }, /^Error: invalid result record: ticket; rounds$/)
  // The message names the fields, never their values: a result's text is the model's and may not reach a comment.
  bad({ ...ready, ruling: 7, tier: 'MODEL TEXT' }, { workflow: true }, /^Error: invalid result record: tier; ruling$/)
  bad({ ...ready, outcome: 'parked' }, { workflow: true }, /parked needs a reason/)
  bad({ ...ready, outcome: 'question' }, { workflow: true }, /question needs the question/)
  bad({ ...ready, sha: null }, { workflow: true }, /ready needs the PR and its head sha/)
  // waiting: only slow checks still run on the head; it names them, like a park its reason.
  validate({ ...ready, outcome: 'waiting', reason: 'slow checks pending: Clean-machine acceptance' }, { workflow: true })
  bad({ ...ready, outcome: 'waiting' }, { workflow: true }, /waiting needs the PR, its head sha and the slow checks/)
}
