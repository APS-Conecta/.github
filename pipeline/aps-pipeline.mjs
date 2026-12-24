#!/usr/bin/env node
// SPDX-FileCopyrightText: 2026 APS Conecta
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The pipeline command (spec APS-Conecta/.github#80). Claude runs it to plan lanes and to start and read ticket runs.
// Each module in lib/ exports `commands` (name -> async (args) => exit code) and may export
// `selfTest` (async () => void, throws on failure). This entry only dispatches.
//
//   aps-pipeline.mjs <command> [args...]   run a command a lib/ module exports
//   aps-pipeline.mjs --self-test           run every module's selfTest, with no network and no model
//   aps-pipeline.mjs --help                list the commands

import { readdir } from 'node:fs/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, join } from 'node:path'

const LIB = join(dirname(fileURLToPath(import.meta.url)), 'lib')

async function modules() {
  const names = (await readdir(LIB)).filter(n => n.endsWith('.mjs')).sort()
  return Promise.all(names.map(async n => ({ name: n, mod: await import(pathToFileURL(join(LIB, n))) })))
}

async function main(argv) {
  const mods = await modules()
  const [cmd, ...args] = argv
  if (cmd === '--self-test') {
    for (const { name, mod } of mods) {
      if (!mod.selfTest) continue
      await mod.selfTest()
      console.log(`self-test ok: ${name}`)
    }
    return 0
  }
  const commands = Object.assign({}, ...mods.map(m => m.mod.commands || {}))
  if (!cmd || cmd === '--help' || !commands[cmd]) {
    console.error(`usage: aps-pipeline.mjs <${Object.keys(commands).sort().join('|')}> [args...] | --self-test`)
    return cmd && cmd !== '--help' ? 2 : 0
  }
  return commands[cmd](args)
}

main(process.argv.slice(2)).then(code => process.exit(code ?? 0), err => {
  console.error(err?.stack || String(err))
  process.exit(1)
})
