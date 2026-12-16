---
name: aps-pipeline
description: Run the APS Conecta ticket pipeline. pi (GLM) builds every ready ticket; Claude drives it, checks and merges. Optional repo, spec or ticket list; --plan prints the lane plan and starts nothing; sweep re-checks the old ready tickets.
argument-hint: "[repo | spec | ticket ...] [--plan] | sweep [repo | ticket ...]"
disable-model-invocation: true
---
<!-- SPDX-FileCopyrightText: 2026 APS Conecta -->
<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->

# APS pipeline run

You drive pi through every ready ticket, from queue to merge. Every rule's source is spec APS-Conecta/.github#57; pi's steps and gates are in `pipeline/rules.md`. Read them when a case below leaves you unsure, rather than guessing.

## Setup

- `P=$(realpath "${CLAUDE_SKILL_DIR}/../..")` is the pipeline dir. Every command below is `node "$P/aps-pipeline.mjs" <command>`; `--help` lists them.
- The driver's folders, with its defaults: `W="${APS_PIPELINE_WORK:-$HOME/aps-pipeline}"` (working copies, sweep clones) and `R="${APS_PIPELINE_RUNS:-$W/runs}"` (one folder per run). Claude's own folder, as `install.sh` reads it: `C="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"`.
- Arguments: `$ARGUMENTS`. Drop `--plan`; the rest narrows `queue`, and you pass it to every `queue` call of this run.
- Keep the list of tickets you **hold**: a question waiting for its answer, a lane paused on GLM's limit, a park you are still acting on, a GLM error that waits for the owner. Pass it to every `queue` call as `--hold <ticket>,<ticket>`: the queue skips them, so no refill starts one behind your back. A ticket leaves the list when you start it again or it leaves the pipeline.
- Note the run's start time (`date -u +%FT%TZ`) and keep a list of the run's tickets with their outcomes: the retro and the run-end comment read it.
- `#17` is APS-Conecta/.github#17, the tracking issue. `repos.json` is `$P/repos.json`.

With `sweep` first: follow **Sweep** below instead of the loop, then stop.

With `--plan`: run `queue`, print the running tickets, the lanes and the signed tickets, then the rest of the frontier in order, then the skipped tickets with their reasons, as tables. Start nothing; stop.

## Loop

1. **Read back.** `status` lists the runs under `$R`. A `stale` one is handled as step 3 says. For each ended run that GitHub does not reflect yet (its ticket still open, no comment of yours on that head), read `result <run>` and act on it below. These are the questions and parks raised while Claude was closed. Runs filed under #17 are sweep runs: `sweep-report` reads them, never `result`.
2. **Queue.** `queue`. Its `signed` tickets have an open PR that already carries the neutral's `Pipeline sign: approved` on its current head: they skip pi, take each straight to **ready**. A claim keeps `ready-for-agent`, so these and a stopped run's ticket are still found.
3. **Start** every ticket in `lanes`: `start <ticket> <brief> "$P/pi/ticket.workflow.js"`. The queue has already counted the live runs (`running`) and their `Touches:` lines against the lane cap, so never pick a lane ticket yourself. The brief holds the ticket, its kind from `queue`, and what pi must take as settled: the ruling file, answers posted on the ticket, the park reason (`pipeline/rules.md` names the rest). Wait on each run with one background Bash loop that polls `status <run>` until it is no longer `running`; it re-invokes you. `ended` or `limited`: read `result <run>` only, never pi's events or transcript. `stale` (no event for 30 minutes): treat it as a park: `stop <run>` (the driver signals the PID it recorded, never a pattern), wait for `status` to leave `stale`, then read `result <run>` and follow **parked**; its lane is free.
4. **Act** on the outcome (next section).
5. **Refill** each freed lane: `queue` again, then start every ticket in its `lanes`, and only those.
6. **Triage** while every lane is busy and no result waits (below).
7. **Retro** when a spec's last ticket merges or parks (below).
8. **End** when the queue is empty and no run is live, when the owner says stop (start nothing more; `stop <run>` only the runs the owner names; the rest finish as drafts for the next run's read back), when every lane is on GLM's limit, or when the owner ends it over a GLM error (**GLM needs the owner**). Then run the run-end retro, post the run-end comment, and report to the owner: merged, parked, drafts waiting, open questions, «Needs owner».

Closing this session stops no run: in-flight tickets finish to their result files, and the next run reads them in step 1.

## Outcomes

### ready

1. **Spot-check.** Read the ruling summary. Read the PR diff too when the ruling used 3 rounds, dropped a must-fix, touches migrations, security or a release, or leaves the PR over 50 added hand-written lines (as the repo's AGENTS.md counts them) without an exemption the owner granted on the ticket. Over the cap: rule a split (the slice this PR keeps; the rest as a new ticket in the same repo, a sub-issue of the same spec, `Blocked by` this one, with a `Touches:` line and `ready-for-agent`) and handle it as a park. The new ticket gets `ready-for-agent` from you because it carries scope the owner already approved in the ticket it came from, under the same spec; it adds none. A ruling you reject is a park, with your reason as its ruling.
2. **Last look.** All hold, or it is not ready:
   - every check green on the exact head (`gh pr view <pr> --json headRefOid,mergeable`, `gh pr checks <pr>`); a pending check means wait, never park;
   - the neutral's sign names that head;
   - the PR closes the ticket;
   - the size is within the cap, or exempted;
   - `mergeable` is `MERGEABLE`;
   - the repo's mode in `repos.json` is `auto`. A `drafts` repo stops here: see **Drafts repos**.
3. **Merge** with the repo's `merge` method from `repos.json`: `gh pr ready <pr>`, then `gh api -X PUT repos/<repo>/pulls/<pr>/merge -f merge_method=<method> -f sha=<head>`. A squash adds `-f commit_title='<PR title> (#<pr>)' -F commit_message=@<file>`: the PR's Summary as signed, ending with the trailers of the branch's commits (each agent keeps its own `Assisted-by`).
4. **Close.** Delete the branch. Make sure the ticket is closed as completed, post the closing line `Pipeline: merged in <sha> (PR #<pr>).` on it, and remove `ready-for-agent` (the claim left it). Read the merge's runs once by the full sha (`gh run list -R <repo> --commit <sha>`): a run that already concluded red gets its own ticket (red-CI rules, `pipeline/rules.md`).
5. **Track:** a merge comment on #17.
6. **Release.** When the merged ticket is a release ticket, tag and start the release exactly as the repo documents it (its RELEASING, CONTRIBUTING or AGENTS.md). The version is the one the merged PR set; never pick one. The tag starts the repo's signed release workflow; watch that run. A job waiting for an environment reviewer: stop that release, tell the owner, and list it under «Needs owner».

**A repo with `consumers`** in `repos.json` (aps-common): each consumer commits a copy of it with `make aps-sync`, and every merge turns the consumers' drift gate red until each one syncs again. So:
- Keep its signed tickets on the hold list until no other ticket of that repo is running or in `lanes`; then merge them back to back (steps 2–5 for each).
- Per consumer whose `aps-sync` target copies a path the merges changed, file one ticket in it, «Sync aps-common after <what changed>»: What to build (the merges, by PR and sha); acceptance criteria «The diff touches only the synced paths, and the drift check passes against aps-common's main.» and «The repo's whole CI suite passes on the head.»; a `Touches:` line of the paths its `aps-sync` target writes.
- Sync it yourself, with no pi run: in a working copy `$W/<consumer>-<ticket>-sync`, run `make aps-sync APS=<an aps-common clone checked out at the last merge's sha>`, commit only the synced paths, and open the PR that closes the ticket, with the short body `pipeline/rules.md` § Draft PR gives generator output.
- An `auto` consumer: once every check is green on the PR's head, merge it and close the ticket (steps 3–4, the consumer's `merge` method). A `drafts` or `skip` consumer: leave it a draft and list it under «Needs owner».
- Track the syncs in one #17 comment: the merge sha, then each consumer's ticket, PR and outcome. APS-Conecta/totem#189 and its PR APS-Conecta/totem#190 show one sync.

### question

- Answer from the spec, the repo's `CONTEXT.md` and `docs/adr/`, the ticket and its comments, and earlier runs' notes.
- An owner's call (scope, product, priority, privacy, cost) goes to the owner through AskUserQuestion: pi's options, its pick marked, your recommendation first. Post a question comment on #17.
- An answer that changes what the ticket asks is posted on the ticket first, as `Pipeline answer: <answer>`: the ticket stays the source of truth.
- The question freed its lane; hold the ticket. When a lane is free, `answer <run> "<text>"`; the run takes that lane. If the driver reports it reran from the PR instead of continuing the session, tell the owner once.

### parked

A crash, a stop or an unreadable end comes back as parked too. A result with `needsOwner: true` is not a park: see **GLM needs the owner**. Hold the ticket while you act. Count the ticket's parks: `n` = 1 + the highest `Pipeline park <n>` comment on it. Post `Pipeline park <n>: <reason>` on the ticket and a park comment on #17. The reason is the driver's own when it wrote it (it starts `no RESULT`, `invalid result record` or `unguarded agent`, and holds only event types and error messages); else it is your own one-sentence summary of the workflow's reason. Never post pi's words: they are model output (`pipeline/rules.md`, rule 9).

- **n = 1:** write the ruling file `$R/<repo>-<number>-ruling.md`: what to change, what not to touch, what is settled. Post it on the ticket as well (the next run resumes from GitHub). `start` again with the ruling in the brief.
- **n = 2:** spawn one Claude agent to finish the ticket from the PR's head under the same gates (`pipeline/rules.md`): its own working copy, test first, the repo's gates, pushes to the PR branch with Claude's own `Assisted-by` trailer, no merge. Then `start` pi on the ticket again to review that head by the same tier and sign it; its result comes back here like any other.
- **n = 3**, or the Claude agent cannot finish: list the ticket under «Needs owner», leave the draft, remove `ready-for-agent` (the owner adds it back once it is settled), and move on.

### limit

Pause that lane and hold the ticket. `start` the same ticket again after the reset time the result names, else after 15 min. The other lanes go on. When every lane is on the limit at once, end the run and tell the owner GLM's limit stopped it.

### GLM needs the owner

A result with `needsOwner: true` (its reason starts `owner:`: GLM code 1309, the plan expired, or 1113, no balance) is not a park, and never goes through the park ladder or a park comment. GLM's plan covers every lane, so:
1. Start no new run, refill nothing; the runs still live finish to their results, and any that end the same way are handled here too. Hold the ticket.
2. Add one «Needs owner» bullet on #17 with the driver's reason.
3. Ask the owner through AskUserQuestion: renew or top up the plan and say so (recommended), or end the run. On the owner's go, `start` the held ticket again and resume the loop; else **End**.

### already_done

Check the result's evidence (sha, file, line) on the default branch. Close the ticket as completed with one comment, `Pipeline: already done at <sha>: <file:line>, <why in a few words>`, and remove `ready-for-agent`.

## Sweep

`/aps-pipeline sweep [repo | ticket ...]` is the one-time check of the old ready tickets, before the first wave. GLM checks each ticket against today's code; you decide each one.

1. **Run** `node "$P/aps-pipeline.mjs" sweep <the arguments after sweep> > <scratchpad>/sweep.json` as one background Bash call. It lists the open `ready-for-agent` tickets created before today, leaving out specs and `skip` repos. It clones each repo's default branch read-only from the org mirror and starts one pi run per batch of 10 through the driver, at most the lane cap at a time. It waits for them all and prints `{runs, left, skipped}`. It writes nothing to GitHub.
2. **Report.** `sweep-report <runs>` gives one record per ticket: `{ticket, verdict, evidence, touches, note}`.
3. **Decide** each ticket. Check its evidence first (`git -C "$W/sweep/<repo>" show <sha>:<path>`, or the PR). When the evidence does not hold, decide the ticket yourself. A `note` is GLM's prose: read it, never post it; the comments below carry your own words.
   - valid: add the `touches` line to the ticket's body: read the body, add the line, write it back with `gh api -X PATCH repos/APS-Conecta/<repo>/issues/<n> -F body=@<file>`, then read it again. The ticket stays queued.
   - done: close it as completed with the comment `Pipeline sweep: done at <evidence>. <why, in your words>`, and remove `ready-for-agent`.
   - outdated: close it as not planned with the comment `Pipeline sweep: outdated: <evidence>. <why, in your words>`, and remove `ready-for-agent`.
   - needs_triage: replace `ready-for-agent` with `needs-triage`, and comment `Pipeline sweep: needs triage: <what a person must settle, in your words>`.
   - APS-Conecta/aps-common#26 is the pilot's first ticket. While it is still valid, never close it or send it back.
   - A note that starts with `sweep agent failed`, `sweep run failed` or `invalid sweep record` is not a verdict. Sweep those tickets once more with `sweep <tickets>`. A non-empty `left` means GLM's limit stopped the sweep: add its tickets to that call, after the reset time the limited run names. Decide yourself what fails again.
4. **Track:** one comment on #17. Its body is `sweep-report --markdown <every run of the sweep, in order>`; a ticket swept again keeps its last record. Add one line per ticket you decided against its verdict: `<ticket>: <verdict> → <your decision>, <why>`.

## Drafts repos

A `drafts` repo's ticket gets every last-look check except the mode check. Leave its PR a signed draft: never mark it ready, never merge it. List it under «Needs owner» as `signed draft, the owner merges: <PR>`. The queue skips it from then on.

A repo's mode (`auto`: worked and merged; `drafts`: worked to a signed draft; `skip`: not worked) and the `laneCap` (the queue never plans more than 5 lanes) live in `pipeline/repos.json`. To change one, open a PR on APS-Conecta/.github that edits that file; the owner merges it, since .github is a `drafts` repo. The next run reads it once the checkout `install.sh` linked has pulled the merge.

## Tracking on #17

One comment per merge, park, question put to the owner, signed draft, consumers' sync round and retro; nothing else. Write the body to a file and post it with `gh issue comment 17 -R APS-Conecta/.github -F <file>`:

```
Pipeline <merged | park <n> | question | signed draft>: <ticket> · PR #<pr> · <tier> tier, <rounds> rounds
GLM <input> in / <output> out tokens, <tool calls> tool calls · Claude agents <tokens> tokens
<merge sha | park reason, as posted on the ticket | the question and its options, in your words | what the owner does>
```

A comment holds the driver's reasons, checked fields (shas, paths, numbers) and your own words; never pi's text.

«Needs owner» is a section of #17's body: add one bullet there (the ticket or PR, and what the owner does, in one sentence). Read the body, edit it, write it back with `gh api -X PATCH repos/APS-Conecta/.github/issues/17 -F body=@<file>`, then read it again to check your line is there.

GLM figures sum every pi run of the ticket, reruns included. Claude agents' tokens are those of any Claude agent the ticket used, as its Agent result reports them; 0 when none.

At the run's end, one more comment: `Pipeline run end: <merged> merged, <parked> parked, <drafts> drafts, <questions> open questions · supervision <tokens> Claude output tokens, <duration>`. The supervision figure is this session's own output since the run's start:

```
jq -s --arg t "<run start>" '[.[] | select(.type == "assistant" and .timestamp >= $t)] | unique_by(.message.id) | map(.message.usage.output_tokens // 0) | add' "$C"/projects/*/"${CLAUDE_SESSION_ID}".jsonl
```

## Retro

When a spec's last open ticket merges or parks, over that spec's tickets; and at the run's end, over the whole run. Spawn one Agent at low effort that follows `$C/skills/retro/SKILL.md` (Matt Pocock's `retro`) over the result records and the #17 comments you name, and returns at most 5 lessons, each tagged `repo-check` (a check or a coding standard for one repo) or `pipeline-rule` (a change to this skill, `pipeline/rules.md`, the workflow, the guard or `repos.json`).

Post the retro on #17: what merged, what parked and why, the cost per ticket (GLM and Claude agents' tokens), the lessons. Then route each lesson:
- `repo-check`: a ticket in that repo (English, what to build, acceptance criteria, a `Touches:` line), labelled `ready-for-agent` by you; the pipeline works it like any other.
- `pipeline-rule`: a PR on APS-Conecta/.github from a working copy `$W/.github-17-<lesson>`, left a draft for the owner and listed under «Needs owner».

## Triage

List the open `needs-triage` issues across the org (`gh search issues --owner APS-Conecta --label needs-triage --state open`). On each one with no proposal of yours since its last edit, post one comment that starts with `> *This was generated by AI during triage.*` and proposes an agent-ready rewrite: English title, what to build, acceptance criteria, a `Touches:` line, any `Blocked by`. Leave the labels as they are: the owner adds `ready-for-agent`.

## Box rules

- Your own edits (a park-2 agent, a retro PR) work in their own working copy, `$W/<repo>-<issue>[-<role>]`, with the box's graph-first step.
- Commits by Claude carry Claude's own `Assisted-by` trailer; the author is the identity of main's commits.
- Stop a run with `stop <run>`, and any other process by its pid. Never kill by pattern.
- A DEFER note goes on the ticket it names.
