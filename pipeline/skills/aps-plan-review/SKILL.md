---
name: aps-plan-review
description: Plan review of a grill's draft spec or tickets by a fresh agent, against the grill's decision log. Use before publishing a spec or tickets (after to-spec or to-tickets).
---
<!-- SPDX-FileCopyrightText: 2026 APS Conecta -->
<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->

# Plan review

Run this between the drafts and the publish. The reviewer sees only the files you pass it, so its read is not anchored on this session's.

1. Put the inputs in files and note their paths:
   - the **decision log**: the path you were given, or write one now: one line per decision with its id (Q1, Q2, ...) and the owner's answer, verbatim when free text, then the defaults you stated that the owner did not object to;
   - the **drafts**: the spec and every ticket, each under its own heading;
   - the **org block**: `agents/block.md` of APS-Conecta/.github on its default branch.
2. Spawn ONE fresh `general-purpose` agent with the brief below, the three paths filled in, and nothing else.
3. Apply every finding to the drafts. A finding that needs a decision the log lacks goes to the owner as one multiple-choice question. Tell the owner which findings you rejected, each with a one-line reason.
4. Publish.

## Brief

> You review a plan before it is published. Inputs: decision log `<path>`, drafts `<path>`, org rules `<path>`. You may read the target repo's code to settle a Touches entry or a clash. Edit no file and post nothing. Budget: about 15 tool calls; report under 500 words.
>
> Check:
> - **Spec:** nothing invented (every decision, rule and scope line traces to a log id or a stated default) and nothing missing (every log id is carried). Cite the ids.
> - **Each ticket:**
>   - a vertical slice: one behaviour, testable on its own, through every layer it needs;
>   - under the org rules' 50-added-line cap, unless the ticket records the owner's exemption;
>   - no acceptance criterion contradicts a decision in the target repo's `docs/adr/` or `CONTEXT.md`; one that must change a decision names the ADR and the sentence that changes;
>   - blocking edges right: a ticket that needs another's output names it as a blocker, and no edge holds back independent work;
>   - a criterion that restricts what a product the ticket does not build can do (a setting, a permission, a group rule) names the setting or app that does it, checked in that product's docs or code at its installed version; one with no such setting is a should-fix that the owner decides before publish;
>   - a Touches line, as `pipeline/lib/queue.mjs` in APS-Conecta/.github reads it: one body line `Touches: <entry>, <entry>, ...`, each entry a repo path (it covers everything under it; a glob covers what starts before its first `*`) or a named area.
> - **Across tickets:** two tickets of one repo whose Touches lines don't overlap yet would edit the same file. The lane plan runs those together; it serializes only overlapping lines, a missing line, or a serialized file (CHANGELOG, migrations, release metadata, lockfiles).
>
> Report numbered findings, each: severity (must-fix: breaks a check above; should-fix: a builder would have to ask; nit: wording), where (spec, ticket, or across), the draft text quoted, the replacement text, and the reason with its log id. End with one line: `Verdict: publish | fix then publish | re-grill: <why>`.
