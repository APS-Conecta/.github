// SPDX-FileCopyrightText: 2026 APS Conecta
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// brief <ticket>: the skeleton of a run's brief, the lines of ../rules.md § Brief that GitHub and ../repos.json settle
// (retro run-end 2026-12-21, lesson 2); the coordinator adds the rest. The line cap is exempt when a `Pipeline answer:`
// by an org member or collaborator on the ticket or its spec grants it (cited by URL) or the ticket body has a «Line
// cap: owner exemption…» or «Line cap: exempt…» line (quoted); else it holds.

import assert from 'node:assert/strict'
import { join } from 'node:path'
import { parseRef } from './record.mjs'
import { gh, kind, loadTable, ticket, touches } from './queue.mjs'
import { workDir } from './run.mjs'
import { setEnv } from './test-kit.mjs'

const issue = ref => `repos/${ref.replace('#', '/issues/')}`
const EXEMPT_LINE = /^[\s>*-]*Line cap:\s*(owner exemption|exempt)\b.*$/im
const grant = ({ body = '', author_association: who }) => ['OWNER', 'MEMBER', 'COLLABORATOR'].includes(who) && /^Pipeline answer\b[^:\n]*:/.test(body)
  ? body.split(/(?<=[.?!])\s+|\n/).find(s => /\bexempt/i.test(s) && /\bcap\b/i.test(s) && !/\?|n't\b|\b(not|no|never|only|without|refused)\b/i.test(s)) : undefined

async function cap(api, t) {
  for (const ref of [t.ref, t.spec].filter(Boolean)) {
    const c = (await api(`${issue(ref)}/comments`, { paginate: true })).flat().find(grant)
    if (c) return `exempt: «${grant(c)}» (${c.html_url}).`
  }
  const line = EXEMPT_LINE.exec(t.body)
  return line ? `exempt: the ticket body says «${line[0].trim()}».` : 'the 50-line cap holds: no owner exemption on the ticket or its spec.'
}

export async function brief(ref, { api = gh, table } = {}) {
  if (!parseRef(ref)) throw new Error(`a ticket reads owner/repo#n, not ${ref}`)
  const t = ticket(await api(issue(ref))), row = (table ?? await loadTable()).repos[t.repo], list = touches(t)
  if (!row) throw new Error(`${t.repo} is not in repos.json`)
  return [`# Brief: ${t.ref}`, '',
    `- Ticket: ${t.ref}, "${t.title}".`,
    `- Kind: ${kind(t)}. Parent spec: ${t.spec || 'none'}.`,
    `- Repo row (pipeline/repos.json): mode ${row.mode}, merge ${row.merge}, lock ${row.lock} → lock file ${join(workDir(), 'locks', `${row.lock}.lock`)}.`,
    `- Clone: ${join(workDir(), `${t.repo}-${t.number}`)}.`,
    `- Touches: ${list ? list.join(', ') : 'none listed'}.`,
    `- Line cap: ${await cap(api, t)}`, ''].join('\n')
}

export const commands = {
  async brief([ref]) {
    if (!ref) { console.error('usage: aps-pipeline.mjs brief <ticket>'); return 2 }
    process.stdout.write(await brief(ref))
    return 0
  },
}

export async function selfTest() {
  const restore = setEnv({ APS_PIPELINE_WORK: '/work' })
  try {
    const api = 'https://api.github.com/repos/APS-Conecta'
    const issueOf = (repo, number, body, parent, labels = []) => ({ repository_url: `${api}/${repo}`, number, body,
      title: `feat: ticket ${number}`, labels: labels.map(name => ({ name })), parent_issue_url: parent && `${api}/${repo}/issues/${parent}` })
    const note = (ref, id, body, who = 'MEMBER') => ({ html_url: `https://github.com/${ref.replace('#', '/issues/')}#issuecomment-${id}`, body,
      author_association: who })
    const fake = {
      'repos/APS-Conecta/ia/issues/9': issueOf('ia', 9, 'Touches: lib/Export/, `src/export.js`\n\nLine cap: owner exemption for APS-Conecta/ia#8 (2026-12-23); keep it small.', 8),
      'repos/APS-Conecta/ia/issues/9/comments': [[note('APS-Conecta/ia#9', 1, 'Pipeline: started (run r1).')]],
      'repos/APS-Conecta/ia/issues/8/comments': [[note('APS-Conecta/ia#8', 2, 'Pipeline answer: the export writes RFC 4180 CSV.')]],
      'repos/APS-Conecta/ia/issues/10': issueOf('ia', 10, 'Touches: lib/Import/', 7),
      'repos/APS-Conecta/ia/issues/10/comments': [[note('APS-Conecta/ia#10', 5, 'Pipeline answer: this ticket is exempt from the cap.', 'NONE')]],
      'repos/APS-Conecta/ia/issues/7/comments': [[], [note('APS-Conecta/ia#7', 3, 'Pipeline answer: every ticket of this spec is exempt from the 50-line cap. Source: the decision log.')]],
      'repos/APS-Conecta/farmacia/issues/5': issueOf('farmacia', 5, 'No scope line here.', null, ['bug']),
      'repos/APS-Conecta/farmacia/issues/5/comments': [[note('APS-Conecta/farmacia#5', 4, 'Pipeline answer: this ticket is not exempt from the 50-line cap.')]],
      'repos/APS-Conecta/pwm/issues/1': issueOf('pwm', 1, ''),
      'repos/APS-Conecta/ia/issues/11': issueOf('ia', 11, 'Line cap: exempt (owner, 2026-12-23).'),
      'repos/APS-Conecta/ia/issues/11/comments': [["isn't exempt from the cap.", 'is it exempt from the cap?', 'only its tests are exempt from the cap.']
        .map((b, i) => note('APS-Conecta/ia#11', 6 + i, `Pipeline answer: this ticket ${b}`))],
      'repos/APS-Conecta/ia/issues/12': issueOf('ia', 12, ''),
      'repos/APS-Conecta/ia/issues/12/comments': [[note('APS-Conecta/ia#12', 9, 'Pipeline answer (owner, 2026-12-24): the export is not renamed. This ticket is exempt from the cap.')]],
    }
    const call = async path => { assert.ok(path in fake, `unexpected gh call: ${path}`); return fake[path] }
    const capLine = async ref => (await brief(ref, { api: call })).split('\n').find(l => l.startsWith('- Line cap: '))

    // The ticket body's exemption line, with no Pipeline answer granting the cap: exempt, quoting that line.
    assert.equal(await capLine('APS-Conecta/ia#9'),
      '- Line cap: exempt: the ticket body says «Line cap: owner exemption for APS-Conecta/ia#8 (2026-12-23); keep it small.».')
    // A Pipeline answer on the parent spec grants it: exempt, with its first sentence and URL. One by an outsider
    // (author association NONE) on the ticket grants nothing.
    assert.equal(await capLine('APS-Conecta/ia#10'), '- Line cap: exempt: «Pipeline answer: every ticket of this spec is exempt from the'
      + ' 50-line cap.» (https://github.com/APS-Conecta/ia/issues/7#issuecomment-3).')
    // The body line in its short form; an answer that refuses the exemption, asks about it or narrows it grants nothing.
    assert.equal(await capLine('APS-Conecta/ia#11'), '- Line cap: exempt: the ticket body says «Line cap: exempt (owner, 2026-12-23).».')
    // An answer that names who gave it and grants the cap after another sentence: exempt, quoting the granting sentence.
    assert.equal(await capLine('APS-Conecta/ia#12'),
      '- Line cap: exempt: «This ticket is exempt from the cap.» (https://github.com/APS-Conecta/ia/issues/12#issuecomment-9).')
    // No exemption (an answer that refuses one grants nothing) and no Touches line: the whole skeleton, the cap holding.
    assert.equal(await brief('APS-Conecta/farmacia#5', { api: call }), [
      '# Brief: APS-Conecta/farmacia#5', '',
      '- Ticket: APS-Conecta/farmacia#5, "feat: ticket 5".',
      '- Kind: bug. Parent spec: none.',
      '- Repo row (pipeline/repos.json): mode auto, merge squash, lock farmacia-instance → lock file /work/locks/farmacia-instance.lock.',
      '- Clone: /work/farmacia-5.',
      '- Touches: none listed.',
      '- Line cap: the 50-line cap holds: no owner exemption on the ticket or its spec.', ''].join('\n'))
    assert.match(await brief('APS-Conecta/ia#9', { api: call }), /^- Kind: enhancement\. Parent spec: APS-Conecta\/ia#8\.\n[\s\S]*^- Touches: lib\/Export\/, src\/export\.js\.$/m)
    await assert.rejects(brief('APS-Conecta/pwm#1', { api: call }), /^Error: pwm is not in repos\.json$/)
    await assert.rejects(brief('farmacia#5', { api: call }), /owner\/repo#n/)
  } finally {
    restore()
  }
}
