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
//   tokens     {input, output, cacheRead, cacheWrite}: GLM tokens of every agent of the run    (driver)
//   toolCalls  tool calls of every agent of the run                                            (driver)
//   session    the run's pi session id                                                         (driver)
//
// validate(record) checks a whole record; validate(record, {workflow: true}) checks the workflow's RESULT, which has
// no driver fields. Both throw one error that lists every problem, and return the record.

import assert from 'node:assert/strict'

export const OUTCOMES = ['ready', 'question', 'parked', 'limit', 'already_done']
const DRIVER = ['tokens', 'toolCalls', 'session']
const str = v => typeof v === 'string'
const count = v => Number.isInteger(v) && v >= 0

const FIELDS = {
  outcome: v => OUTCOMES.includes(v),
  ticket: v => str(v) && /^[\w.-]+\/[\w.-]+#\d+$/.test(v),
  pr: v => v === null || (Number.isInteger(v) && v > 0),
  sha: v => v === null || (str(v) && /^[0-9a-f]{7,40}$/.test(v)),
  tier: v => v === null || v === 'full' || v === 'light',
  rounds: v => count(v) && v <= 3,
  ruling: str,
  reason: v => v === null || (str(v) && v.trim() !== ''),
  question: v => v === null || (str(v?.text) && Array.isArray(v.options) && v.options.every(str) && str(v.pick)
    && (v.session === undefined || v.session === null || str(v.session))),
  tokens: v => ['input', 'output', 'cacheRead', 'cacheWrite'].every(k => count(v?.[k])),
  toolCalls: count,
  session: v => v === null || str(v),
}

export function validate(record, { workflow = false } = {}) {
  const fields = Object.keys(FIELDS).filter(k => !workflow || !DRIVER.includes(k))
  const problems = fields.filter(k => !(k in (record ?? {})) || !FIELDS[k](record[k])).map(k => `${k}: ${JSON.stringify(record?.[k])}`)
  const r = record ?? {}
  if (['parked', 'limit'].includes(r.outcome) && !r.reason) problems.push(`${r.outcome} needs a reason`)
  if (r.outcome === 'question' && !r.question) problems.push('question needs the question')
  if (r.outcome === 'ready' && (!r.pr || !r.sha)) problems.push('ready needs the PR and its head sha')
  if (problems.length) throw new Error(`invalid result record: ${problems.join('; ')}`)
  return record
}

export function selfTest() {
  const ready = { outcome: 'ready', ticket: 'APS-Conecta/aps-common#26', pr: 41, sha: 'a1b2c3d', tier: 'light', rounds: 1,
    ruling: 'no must-fix', reason: null, question: null }
  validate(ready, { workflow: true })
  validate({ ...ready, tokens: { input: 1, output: 2, cacheRead: 3, cacheWrite: 0 }, toolCalls: 4, session: 'run-1' })
  validate({ ...ready, outcome: 'question', pr: null, sha: null, tier: null, rounds: 0,
    question: { text: 'Which parser?', options: ['csv', 'xlsx'], pick: 'csv' } }, { workflow: true })
  const bad = (record, opts, want) => assert.throws(() => validate(record, opts), want)
  bad({ ...ready, tokens: undefined }, {}, /tokens: undefined.*toolCalls: undefined.*session: undefined/)
  bad({ ...ready, outcome: 'merged' }, { workflow: true }, /outcome: "merged"/)
  bad({ ...ready, ticket: 'aps-common#26', rounds: 4 }, { workflow: true }, /ticket: .*rounds: 4/)
  bad({ ...ready, outcome: 'parked' }, { workflow: true }, /parked needs a reason/)
  bad({ ...ready, outcome: 'question' }, { workflow: true }, /question needs the question/)
  bad({ ...ready, sha: null }, { workflow: true }, /ready needs the PR and its head sha/)
}
