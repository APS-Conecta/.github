---
name: aps-pipeline
description: Run the APS Conecta ticket pipeline. Claude runs every ready ticket as one Workflow (Opus builds at high effort and judges), checks and merges. Optional repo, spec or ticket list; --plan prints the lane plan and starts nothing.
argument-hint: "[repo | spec | ticket ...] [--plan]"
disable-model-invocation: true
---
<!-- SPDX-FileCopyrightText: 2026 APS Conecta -->
<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->

# APS pipeline run

You are the tech lead of a small team of Claude agents. You run every ready ticket as one Claude Workflow, from queue to merge. Every rule's source is spec APS-Conecta/.github#80; the run's steps and gates are in `pipeline/rules.md`. Read them when a case below leaves you unsure, rather than guessing. Typing `/aps-pipeline` is the owner's opt-in to the Workflow tool for this run.

## Setup

- `P=$(realpath "${CLAUDE_SKILL_DIR}/../..")` is the pipeline dir. Every command below is `node "$P/aps-pipeline.mjs" <command>`; `--help` lists them.
- The folders, with their defaults: `W="${APS_PIPELINE_WORK:-$HOME/aps-pipeline}"` (working copies, the hold file `$W/holds`) and `R="${APS_PIPELINE_RUNS:-$W/runs}"` (one folder per run). Claude's own folder: `C="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"`.
- Arguments: `$ARGUMENTS`. Drop `--plan`; the rest narrows `queue`, and you pass it to every `queue` call of this run.
- **Holds** live in the hold file, shared by every session on the box: one line `<ticket or repo> · <who> · <why>` each, with who = `aps-pipeline <run start>`. Add a line for a ticket that waits on a question's answer or on your park ruling (`printf '%s · %s · %s\n' <ticket> "<who>" "<why>" >> "$W/holds"`); remove your own line when the ticket leaves the pipeline, or in the same command as its next `start` (`sed -i "\|^<ticket> · <who> · |d" "$W/holds" && node "$P/aps-pipeline.mjs" start ...`): `start` refuses a claimed or held ticket. Never edit another session's line. A session running a release round or hand work fences a repo the same way.
- Note the run's start time (`date -u +%FT%TZ`) and keep a list of the run's tickets with their outcomes: the retro and the run-end comment read it.
- `#17` is APS-Conecta/.github#17, the tracking issue. `repos.json` is `$P/repos.json`.
- Never read an agent's transcript or a Workflow's progress: you read only each run's result record, and a PR diff when a spot-check trigger below fires.

With `--plan`: run `queue`, print the running tickets, the lanes and the signed tickets, then the rest of the frontier in order, then the skipped tickets with their reasons, as tables. Start nothing; stop.

## Loop

1. **Read back.** `status` lists the runs under `$R`. A `dead` run lost its session (closed, or stopped at a usage limit) before it ended: its ticket comes back through the queue and resumes from its claim comment and draft PR. For each ended run that GitHub does not reflect yet (its ticket still open, no comment of yours on that head), read `result <run>` and act on it below.
2. **Queue.** `queue`. Its `signed` tickets have an open PR that already carries the neutral's `Pipeline sign: approved` on its current head: they skip the Workflow, take each straight to **ready**. A claim keeps `ready-for-agent`, so these and a stopped run's ticket are still found. The queue counts every session's live claims (`running`) and the hold file.
3. **Start** every ticket in `lanes`, and only those: write its brief to a file, starting from `brief <ticket>`'s skeleton, then `start <ticket> <brief-file>`, which claims the ticket and prints `{run, script}`; it refuses a ticket when another session took the last lane first (`queue` again; a restart first gets its hold line back, until a lane frees), unless the owner allowed this run more lanes and you add `--over-cap`. Run the script with the Workflow tool (`scriptPath`: the printed script) and note its workflow run id against the run. To the skeleton (ticket, kind, spec, repo row and lock, clone, Touches, line cap) the brief adds the rest of what `pipeline/rules.md` § Brief lists and what the run must take as settled: the ruling file, answers posted on the ticket, the park reason. Its line cap stays as `brief` prints it. Before the first `start` of a spec's ticket in this session, when that line says the cap holds, ask the owner once whether the spec's tickets are exempt (in your reply and as a question comment on #17) and keep the lanes running; post the answer on the spec as `Pipeline answer: <answer>`, which every later `brief` reads. The Workflow runs in the background, and its completion re-invokes you: never poll. Before a release ticket starts:
   - one fresh agent reviews `<last tag>...main` as a whole, with the Merge Danger of every PR in it; each behaviour gap becomes a ticket that blocks the release, or a known limit the owner accepts;
   - for an app that copies aps-common, add the hold line `APS-Conecta/aps-common · <who> · release of <repo>`: the tag's build compares the copies with aps-common's main. Remove it when that build job is green or the release is dropped.
4. **End** each run when its Workflow finishes: write its returned value to `$R/<run>/value.json`, add the ticket's hold line, and run `end <run> $R/<run>/value.json <workflow run id>`; when the record it prints is ready or already_done, remove the hold line again. So no other session starts the ticket once `end` releases the claim. A Workflow that failed or was stopped returns nothing: run `end` with the file missing, which parks it. `end` prints the result record, tokens by role included. Act on it (next section).
5. **Refill** each freed lane: `queue` again, then start every ticket in its `lanes`, and only those.
6. **Triage** while every lane is busy and no result waits (below).
7. **Retro** when a spec's last ticket merges or parks (below).
8. **Stop and end.** The run ends when the queue is empty and no run of yours is live, or when the owner says stop: start nothing more, and stop only the Workflows the owner names (the Workflow tool's stop on that run); the rest finish. Then run the run-end retro, post the run-end comment, and report to the owner: merged, parked, drafts waiting, open questions, «Needs owner».

Closing this session stops its Workflows: their claims die with it (`dead`), and the next run resumes each ticket from GitHub. A usage limit that stops only a Workflow's agents ends that run parked; one that stops this session leaves its runs dead.

## Throughput

The owner's working rules (2026-12-24), against queues and usage limits. They win over Loop steps 3 and 5: a ticket one of them holds back gets a hold line, then `queue` again, so its lane goes to another ticket.

- **Finish first.** Start no new gestion-aio ticket while reviewed gestion-aio PRs wait for a group (`rules.md` § gestion-aio).
- **Overlap is decided by `Touches:`.** When two startable tickets share only a folder, name the exact files in their `Touches:` lines before you call one blocked. «the test suite» in a `Touches:` line is the test server: one ticket at a time.
- **This box runs at most 2 heavy local suites at once,** across all lanes and sessions: each brief names one of two slot locks, in turn, and says that an instance or a full suite runs as `flock <work dir>/locks/heavy-<1|2>.lock flock <instance lock> sh -c '…'`. The rest run in CI.
- **Waiting on CI is not a park.** A run that ends with `CI still running after the waiter` is not counted: no park comment, no ruling file. Keep its hold line, refill the lane, and start it again with no change once its checks conclude.
- **A usage limit** leaves runs dead or parked (§ Loop); those parks are not counted either. After the reset, resume from the draft PRs, and until the run ends start a ticket only while `running` holds fewer than 5.
- **One coordinator per group:** the session that opens it merges it. While a `group/` branch exists (`gh api repos/APS-Conecta/gestion-aio/git/matching-refs/heads/group/ --jq '.[].ref'`), every other session leaves its gestion-aio PRs signed and merges none.

## Outcomes

### ready

1. **Spot-check.** Read the ruling summary. Read the PR diff too when the ruling used 3 rounds, dropped a must-fix, touches migrations, security or a release, or leaves the PR over 50 added hand-written source lines (tests, deletions, generated output and text-only rewrites don't count: owner rulings 2026-12-15 and 2026-12-16) without an exemption the owner granted on the ticket. Over the cap: rule a split (the slice this PR keeps; the rest as a new ticket in the same repo, a sub-issue of the same spec, `Blocked by` this one, with a `Touches:` line and `ready-for-agent`) and handle it as a park. The new ticket gets `ready-for-agent` from you because it carries scope the owner already approved in the ticket it came from, under the same spec; it adds none. A ruling you reject is a park, with your reason as its ruling.
2. **Last look.** All hold, or it is not ready:
   - every check green on the exact head (`gh pr view <pr> --json headRefOid,mergeable`, `gh pr checks <pr>`); a pending check means wait, never park;
   - the neutral's sign names that head;
   - the PR closes the ticket;
   - no line in `$W/holds` names the ticket or the PR's repo; of your own lines, only a fence you raised to merge this PR does not count;
   - the size is within the cap, or exempted;
   - `mergeable` is `MERGEABLE`;
   - the repo's mode in `repos.json` is `auto`. A `drafts` repo stops here: see **Drafts repos**.
3. **Merge**, one at a time (a gestion-aio PR only with its group, unless it changes only tests, `rules.md` § gestion-aio: the full test it skipped reads as green above), with the repo's `merge` method from `repos.json`: `gh pr ready <pr>`, then `gh api -X PUT repos/<repo>/pulls/<pr>/merge -f merge_method=<method> -f sha=<head>`. A squash adds `-f commit_title='<PR title> (#<pr>)' -F commit_message=@<file>`: the PR's Summary as signed, ending with the trailers of the branch's commits (each agent keeps its own `Assisted-by`). aps-common tickets run back to back; consumers sync once, after the last. Of one repo's PRs ready at once, merge last the one whose files (`gh pr diff <pr> --name-only`) touch a gate path (.github/workflows/, tools/, Makefile, package.json, composer.json): the others then need no catch-up and no second sign.
4. **Close.** Delete the branch. Make sure the ticket is closed as completed, post the closing line `Pipeline: merged in <sha> (PR #<pr>).` on it, and remove `ready-for-agent` (the claim left it). Read the merge's runs once by the full sha (`gh run list -R <repo> --commit <sha>`): a run that already concluded red gets its own ticket (red-CI rules, `pipeline/rules.md`). Then file each deferred finding as a ticket in that repo, one per cause (findings with the same cause in the same code share a ticket, whose criteria name every mode that code serves): the `DEFER:` lines of the ticket's «Pipeline ruling» and «Pipeline sign» comments and the `Deferred:` lines of the PR's Merge Danger (English, what to build with its path:line at sha, acceptance criteria, a `Touches:` line). Label it `ready-for-agent` when the finding lies inside the merged ticket's spec, which the owner approved, and make it a sub-issue of that spec; else label it `needs-triage`.
5. **Track:** a merge comment on #17.
6. **Release.** When the merged ticket is a release ticket, tag and start the release exactly as the repo documents it (its RELEASING, CONTRIBUTING or AGENTS.md). The version is the one the merged PR set; never pick one. The tag starts the repo's signed release workflow; watch that run. A job waiting for an environment reviewer: stop that release, tell the owner, and list it under «Needs owner».

### question

- Answer from the spec, the repo's `CONTEXT.md` and `docs/adr/`, the ticket and its comments, and earlier runs' notes.
- Every claim about code in an answer (what a function, route or command does) cites `path:line` at a named sha, read at that sha (`git show <sha>:<path>`); the spec alone never backs one. A claim you cannot cite that way goes to the owner.
- An owner's call (scope, product, priority, privacy, cost): never a blocking question mid-run. Post a question comment on #17 (the run's options, its pick, your recommendation first), write the same in your reply, keep the ticket's hold line (step 4), and keep the other lanes running. The owner answers in this session or on the ticket as `Pipeline answer: <text>`.
- An answer that changes what the ticket asks is posted on the ticket first, as `Pipeline answer: <answer>`: the ticket stays the source of truth.
- With the answer, remove the hold line and `start` the ticket again in one command, with the answer in its brief: the run resumes from its draft PR, or from the claim when there is none.

### parked

A failed step, a stopped Workflow or an unreadable end comes back as parked too. Its hold line (step 4) stays while you act. Count the ticket's parks, less those § Throughput does not count: `n` = 1 + the highest `Pipeline park <n>` comment on it. Post `Pipeline park <n>: <reason>` on the ticket and a park comment on #17. The reason is `end`'s own when it wrote it (`no result`, `unparseable result`, `invalid result record: <fields>`); else it is your own one-sentence summary of the workflow's reason. Never post an agent's words: they are model output (`pipeline/rules.md`, rule 9).

- **n = 1:** write the ruling file `$R/<repo>-<number>-ruling.md`: what to change, what not to touch, what is settled. When the parked run's record has a ruling (its `ruling` field names a neutral ruling or sign), the file and the brief each carry the line `Ruled head: <full sha>` (the head the ticket's last «Pipeline ruling» or «Pipeline sign» comment names, not the record's sha, which a later fix may have moved), and the next run applies the file with no review; a park before any ruling (a start check, red CI, a conflict, a limit) gets no such line, and the next run reviews as usual. Post it on the ticket as well (the next run resumes from GitHub). Then remove the hold line and `start` again in one command, with the ruling in the brief.
- **An aps-common change**, whatever `n`: when the park names a change aps-common must make, file it as an aps-common ticket (what to build, acceptance criteria, a `Touches:` line, `ready-for-agent`), add it as the parked ticket's native blocker, post `Pipeline: waits on <aps-common ticket>` in place of the park comment (it is not counted), and remove the hold line. The queue holds the parked ticket only while that ticket is open: before its PR merges, put the parked ticket's hold line back; then sync each consumer once (`pipeline/rules.md`, aps-common), remove the line, and the parked ticket resumes from its PR.
- **n ≥ 2:** list the ticket under «Needs owner», leave the draft, remove `ready-for-agent` and the hold line (the owner adds the label back once it is settled), and move on.

### already_done

Check the result's evidence (sha, file, line) on the default branch. Close the ticket as completed with one comment, `Pipeline: already done at <sha>: <file:line>, <why in a few words>`, and remove `ready-for-agent`.

### waiting

Only the repo's slow checks (`slow` in `repos.json`) still run on the PR's head, and none failed. Post nothing (no park, no ruling, no #17 comment) and keep the hold line (step 4). Watch that PR's checks in the background, `gh pr checks <pr> -R APS-Conecta/<repo> --watch --interval 300` with the Bash tool's `run_in_background`: its exit re-invokes you. Then remove the hold line and `start` the ticket again in one command, its brief naming the draft PR and the head that waited: the run resumes from that PR, and its CI waiter reads the concluded checks.

## Drafts repos

A `drafts` repo's ticket gets every last-look check except the mode check. Leave its PR a signed draft: never mark it ready, never merge it. List it under «Needs owner» as `signed draft, the owner merges: <PR>`. The queue skips it from then on.

A repo's mode (`auto`: worked and merged; `drafts`: worked to a signed draft; `skip`: not worked) and the `laneCap` (counted across every session; the queue never plans more than 10 lanes) live in `pipeline/repos.json`. To change one, open a PR on APS-Conecta/.github that edits that file; the owner merges it, since .github is a `drafts` repo. The next run reads it once the checkout `install.sh` linked has pulled the merge.

## Tracking on #17

One comment per merge, park, question put to the owner, signed draft and retro; nothing else. Write the body to a file and post it with `gh issue comment 17 -R APS-Conecta/.github -F <file>`:

```
Pipeline <merged | park <n> | question | signed draft>: <ticket> · PR #<pr> · <tier> tier, <rounds> rounds
Claude tokens, in / cached / out: implement <i>/<c>/<o> · ci … · body … · review … · ruling … · fix … · sign …
<merge sha | park reason, as posted on the ticket | the question and its options, in your words | what the owner does>
```

A comment holds `end`'s reasons, checked fields (shas, paths, numbers) and your own words; never an agent's text.

«Needs owner» is a section of #17's body: add one bullet there (the ticket or PR, and what the owner does, in one sentence). Read the body, edit it, write it back with `gh api -X PATCH repos/APS-Conecta/.github/issues/17 -F body=@<file>`, then read it again to check your line is there.

Token figures sum every run of the ticket, reruns included, from each result record's `tokens` (`in`, `cached` and `out` per role).

At the run's end, one more comment: `Pipeline run end: <merged> merged, <parked> parked, <drafts> drafts, <questions> open questions · supervision <tokens> Claude output tokens, <duration>`. The supervision figure is this session's own output since the run's start:

```
jq -s --arg t "<run start>" '[.[] | select(.type == "assistant" and .timestamp >= $t)] | unique_by(.message.id) | map(.message.usage.output_tokens // 0) | add' "$C"/projects/*/"${CLAUDE_SESSION_ID}".jsonl
```

## Retro

When a spec's last open ticket merges or parks, over that spec's tickets; and at the run's end, over the whole run. Spawn one Agent at low effort that follows `$C/skills/retro/SKILL.md` (Matt Pocock's `retro`) over the result records and the #17 comments you name, and returns at most 5 lessons, each tagged `repo-check` (a check or a coding standard for one repo) or `pipeline-rule` (a change to this skill, `pipeline/rules.md`, the workflow, the box guard or `repos.json`).

Post the retro on #17: what merged, what parked and why, the cost per ticket (Claude tokens by role), the lessons. Then route each lesson:
- `repo-check`: a ticket in that repo (English, what to build, acceptance criteria, a `Touches:` line), labelled `ready-for-agent` by you; the pipeline works it like any other.
- `pipeline-rule`: a PR on APS-Conecta/.github from a working copy `$W/.github-17-<lesson>`, left a draft for the owner and listed under «Needs owner».

## Triage

List the open `needs-triage` issues across the org (`gh search issues --owner APS-Conecta --label needs-triage --state open`). On each one with no proposal of yours since its last edit, post one comment that starts with `> *This was generated by AI during triage.*` and proposes an agent-ready rewrite: English title, what to build, acceptance criteria, a `Touches:` line, any `Blocked by`. Leave the labels as they are: the owner adds `ready-for-agent`.

## Box rules

- Your own edits (a retro PR) work in their own working copy, `$W/<repo>-<issue>[-<role>]`, with the box's graph-first step.
- Commits by Claude carry Claude's own `Assisted-by` trailer; the author is the identity of main's commits.
- Stop a run with the Workflow tool's stop, and any other process by its pid. Never kill by pattern (the box guard refuses it).
- A DEFER note goes on the ticket it names.
