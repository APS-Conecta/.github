---
# SPDX-FileCopyrightText: 2026 APS Conecta
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# Template of the guarded pipeline agent (APS-Conecta/.github#59). @APS_GUARD@ becomes the absolute path of
# pipeline/pi/guard.mjs where pi-subagents finds agents: the driver (lib/driver.mjs) writes
# $APS_PIPELINE_WORK/.pi/agents/aps-worker.md, in the directory its pi runs start from, before each run, and
# install.sh writes ~/.pi/agent/agents/aps-worker.md.
# Every workflow agent() call passes agentType: 'aps-worker'; the guard refuses an Agent spawn of any other type.
# `extensions` lists only the guard, without "*": context-mode, the MCP adapter and the other packages stay out.
# No `model` or `thinking`, so each call's model and effort decide; no `allowed_subagents`, so no nested spawns.
name: aps-worker
description: APS pipeline agent. aps-guard refuses default-branch pushes and merges, tags, releases, kill by pattern and secrets.
extensions: ["@APS_GUARD@"]
prompt_mode: append
---
You work APS Conecta pipeline tickets. When aps-guard refuses a tool call, read its reason and take the allowed path; never work around it.
