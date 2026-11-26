# Collaudo

An empirical benchmark of whether starter templates and agent workflows change the quality of what a coding agent builds.

## Language

**Collaudo**:
The project: an acceptance test of AI-built code, judged by a hidden suite no agent has seen. From the Italian for the formal testing of a finished work before it is accepted.
_Avoid_: Spritebench, sprite-bench (working names only)

**Mr. Collaudo**:
The personal agent a gara is handed to: he oversees its cantieri through the night, gives each its collaudo, and signs the morning verdict. He never builds anything, so he stays independent of every impresa.
_Avoid_: foreman, orchestrator, judge

### What every impresa receives

**Blueprint**:
The frozen description of the toy app, identical for every impresa: its user stories, its contract and its work orders.
_Avoid_: app spec, spec (on its own), PRD

**Contract**:
The part of the blueprint that fixes routes, selectors and observable behaviour, so the hidden suite can judge any impresa's app from the outside.
_Avoid_: API spec, interface

**Start convention**:
The part of the contract that says how any cantiere's app is started from a fresh checkout and where it answers, whatever stack the impresa chose.
_Avoid_: entrypoint, boot script

**Work order**:
One unit of the blueprint that an impresa builds in a single pass of its workflow.
_Avoid_: ticket, story, task, slice

### Who builds, and where

**Impresa** (pl. imprese):
One pairing of a template and a workflow; the thing the benchmark compares.
_Avoid_: arm, contractor, variant

**Template**:
The starter repository an impresa begins from; any starter repo can be plugged in, and a bare repo is one more template.
_Avoid_: boilerplate, scaffold, starter

**Workflow**:
The declared way an agent works through the work orders: a harness, the skills it is given, the phases each work order passes through, and the steering that shapes them. Reproducible and testable on its own, apart from any template.
_Avoid_: pipeline, process

**Harness**:
The coding-agent program a workflow runs, such as Claude Code.
_Avoid_: agent CLI, runtime

**Phase**:
One step of a workflow: a fresh, unattended session given one prompt, often a single skill, for one work order.
_Avoid_: stage, step, pass

**Steering**:
Instructions appended to a phase's session to override what a skill would otherwise do. Base steering belongs to Collaudo and is identical for every workflow; the rest belongs to the workflow.
_Avoid_: override, prompt patch

**Guard**:
A rule the harness enforces on a phase, whatever the agent decides, such as a skill made unavailable or a command refused. Like steering, it has a base layer owned by Collaudo and a per-phase layer owned by the workflow.
_Avoid_: restriction, policy, block

**Cantiere** (pl. cantieri):
One execution of an impresa from a clean start to its collaudo, on its own isolated machine with its own address.
_Avoid_: trial, attempt, repetition

**Starting commit**:
A cantiere's first commit: its template as scaffolded plus the blueprint, before any work order. What the impresa built is everything since it.
_Avoid_: base commit, initial commit

**Gara** (pl. gare):
Every cantiere of the grid of imprese and repetitions, started together and reported together.
_Avoid_: run, batch, experiment

### Judging

**Collaudo** (of a cantiere):
The judging of one finished cantiere: starting its app under the start convention, running the hidden suite against it, and applying the shared checker. Mr. Collaudo performs it.
_Avoid_: evaluation, scoring, grading

**Hidden suite**:
The black-box acceptance tests, written from the blueprint and never shown to any impresa, that judge a cantiere's running app over HTTP or in a browser. They judge every story the app's behaviour shows from outside, which leaves out only the repo's own tests.
_Avoid_: test suite, evals

**Shared checker**:
The checks applied alike to every cantiere's code, whatever its template, workflow or stack: the size of what the impresa added, whether the repo's own tests run and pass, and a fixed-rubric review of the code. It is reported beside the hidden suite, never folded into one score with it.
_Avoid_: linter, quality gate, code review

**Did not start**:
The verdict on a cantiere whose app never answers under the start convention. Every hidden test counts as failed, but the verdict keeps it apart from an app that started and failed tests.
_Avoid_: crashed, broken build, zero score

**Stopped by usage limit**:
The verdict on a cantiere whose work orders were not all attempted because the Claude seat's usage ran out during the gara. What it did build is still judged, but the verdict keeps it apart from a cantiere that finished its work orders.
_Avoid_: failed, timed out, aborted

**Stopped by infrastructure failure**:
The verdict on a cantiere whose work orders were not all attempted because its machine failed twice during the gara. What it did build is still judged, but the verdict keeps it apart from a cantiere that finished its work orders and from one stopped by usage limit.
_Avoid_: crashed, lost, aborted
