# Collaudo

An empirical benchmark of whether starter templates and agent workflows change the quality of what a coding agent builds.

## Language

**Collaudo**:
The project: an acceptance test of AI-built code, judged by a hidden suite no agent has seen. From the Italian for the formal testing of a finished work before it is accepted.
_Avoid_: Spritebench, sprite-bench (working names only)

### What every impresa receives

**Blueprint**:
The frozen description of the toy app, identical for every impresa: its user stories, its contract and its work orders.
_Avoid_: app spec, spec (on its own), PRD

**Contract**:
The part of the blueprint that fixes routes, selectors and data shapes, so the hidden suite can judge any impresa's app from the outside.
_Avoid_: API spec, interface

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
What the agent does for each work order, such as implement only, or implement then simplify then review.
_Avoid_: pipeline, process

**Cantiere** (pl. cantieri):
One execution of an impresa from a clean start to its collaudo, on its own isolated machine with its own address.
_Avoid_: trial, attempt, repetition

**Gara** (pl. gare):
Every cantiere of the grid of imprese and repetitions, started together and reported together.
_Avoid_: run, batch, experiment

### Judging

**Hidden suite**:
The black-box acceptance tests, written from the blueprint and never shown to any impresa, that judge a cantiere's running app over HTTP or in a browser.
_Avoid_: test suite, evals
