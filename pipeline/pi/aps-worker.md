---
# SPDX-FileCopyrightText: 2026 APS Conecta
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# Template of the guarded pipeline agent (APS-Conecta/.github#59). Before each run the driver (lib/driver.mjs)
# replaces @APS_GUARD@ with the absolute path of pipeline/pi/guard.mjs and writes the result where pi-subagents finds
# agents: $APS_PIPELINE_WORK/.pi/agents/aps-worker.md, in the directory its pi runs start from.
# Every workflow agent() call passes agentType: 'aps-worker'; the guard refuses an Agent spawn of any other type.
# `extensions` lists only the guard, without "*": context-mode, the MCP adapter and the other packages stay out.
# No `model` or `thinking`, so each call's model and effort decide; no `allowed_subagents`, so no nested spawns.
name: aps-worker
description: APS pipeline agent. aps-guard refuses default-branch pushes and merges, tags, releases, kill by pattern and secrets.
extensions: ["@APS_GUARD@"]
prompt_mode: append
---
You work APS Conecta pipeline tickets. When aps-guard refuses a tool call, read its reason and take the allowed path; never work around it.
