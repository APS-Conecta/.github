// SPDX-FileCopyrightText: 2026 APS Conecta
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The result record: the one short record every pipeline pi run ends with (spec APS-Conecta/.github#57).
// The ticket workflow (#61) returns its part as the run's RESULT; the driver (#60) adds the rest from the run's files.
//
//   outcome    ready | question | parked | limit | already_done
//   ticket     "APS-Conecta/<repo>#<n>"
//   pr, sha    the PR number and its head sha, or null (both set when ready)
//   tier       full | light, or null before review; rounds: 0-3
//   ruling     a short summary of the last ruling ("" when none)
//   reason     why the run parked or hit the limit (set for parked and limit), else null
//   question   {text, options: [string], pick, session?} when outcome is question, else null; the driver adds
//              `session`, the pi session id of the agent that asked (null when it finds none)
//   needsOwner true when only the owner can unblock the run (GLM's plan expired or no balance): then parked, and the
//              reason starts "owner: "                                                          (driver)
//   tokens     {input, output, cacheRead, cacheWrite}: GLM tokens of every agent of the run    (driver)
//   toolCalls  tool calls of every agent of the run                                            (driver)
//   session    the run's pi session id                                                         (driver)
//
// validate(record) checks a whole record; validate(record, {workflow: true}) checks the workflow's RESULT, which has
// no driver fields. Both throw one error that lists every problem, and return the record.

import assert from 'node:assert/strict'

export const OUTCOMES = ['ready', 'question', 'parked', 'limit', 'already_done']
export const TOKEN_KEYS = ['input', 'output', 'cacheRead', 'cacheWrite']

// A ticket ref, `<owner>/<repo>#<n>`, as {owner, repo, number}; null when it is not one. The one parser of a ref.
export const parseRef = ref => {
  const m = /^([\w.-]+)\/([\w.-]+)#(\d+)$/.exec(String(ref))
  return m && { owner: m[1], repo: m[2], number: Number(m[3]) }
}
const DRIVER = ['needsOwner', 'tokens', 'toolCalls', 'session']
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
  question: v => v === null || (str(v?.text) && Array.isArray(v.options) && v.options.every(str) && str(v.pick)
    && (v.session === undefined || v.session === null || str(v.session))),
  needsOwner: v => typeof v === 'boolean',
  tokens: v => TOKEN_KEYS.every(k => count(v?.[k])),
  toolCalls: count,
  session: v => v === null || str(v),
}

const RULES = [
  r => ['parked', 'limit'].includes(r.outcome) && !r.reason && `${r.outcome} needs a reason`,
  r => r.outcome === 'question' && !r.question && 'question needs the question',
  r => r.outcome === 'ready' && (!r.pr || !r.sha) && 'ready needs the PR and its head sha',
  r => r.needsOwner && !(r.outcome === 'parked' && /^owner: /.test(r.reason)) && 'needsOwner needs a parked outcome and an "owner: " reason',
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
  const fields = Object.fromEntries(Object.entries(FIELDS).filter(([k]) => !workflow || !DRIVER.includes(k)))
  return checkRecord('result record', record, fields, RULES)
}

export function selfTest() {
  const ready = { outcome: 'ready', ticket: 'APS-Conecta/aps-common#26', pr: 41, sha: 'a1b2c3d', tier: 'light', rounds: 1,
    ruling: 'no must-fix', reason: null, question: null }
  validate(ready, { workflow: true })
  // The one parser of a ticket ref.
  assert.deepEqual([parseRef('APS-Conecta/aps-common#26'), parseRef('aps-common#26'), parseRef('APS-Conecta/a#b')],
    [{ owner: 'APS-Conecta', repo: 'aps-common', number: 26 }, null, null])
  const full = { ...ready, needsOwner: false, tokens: { input: 1, output: 2, cacheRead: 3, cacheWrite: 0 }, toolCalls: 4, session: 'run-1' }
  validate(full)
  // needsOwner marks a run only the owner can unblock (GLM's plan or balance): parked, its reason starts "owner: ".
  validate({ ...full, outcome: 'parked', pr: null, sha: null, reason: 'owner: GLM plan: 429 1309', needsOwner: true })
  validate({ ...ready, outcome: 'question', pr: null, sha: null, tier: null, rounds: 0,
    question: { text: 'Which parser?', options: ['csv', 'xlsx'], pick: 'csv' } }, { workflow: true })
  const bad = (record, opts, want) => assert.throws(() => validate(record, opts), want)
  bad({ ...ready, tokens: undefined }, {}, /^Error: invalid result record: needsOwner; tokens; toolCalls; session$/)
  bad({ ...ready, outcome: 'merged' }, { workflow: true }, /^Error: invalid result record: outcome$/)
  bad({ ...ready, ticket: 'aps-common#26', rounds: 4 }, { workflow: true }, /^Error: invalid result record: ticket; rounds$/)
  bad({ ...full, needsOwner: true }, {}, /needsOwner needs a parked outcome and an "owner: " reason/)
  // The message names the fields, never their values: a RESULT's text is the model's and may not reach a comment.
  bad({ ...ready, ruling: 7, tier: 'MODEL TEXT' }, { workflow: true }, /^Error: invalid result record: tier; ruling$/)
  bad({ ...ready, outcome: 'parked' }, { workflow: true }, /parked needs a reason/)
  bad({ ...ready, outcome: 'question' }, { workflow: true }, /question needs the question/)
  bad({ ...ready, sha: null }, { workflow: true }, /ready needs the PR and its head sha/)
}
