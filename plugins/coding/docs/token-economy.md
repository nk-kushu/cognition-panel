# Token economy of the coding agent

**Goal: build a product for about a month of work at a model cost of tens of dollars, not hundreds.** The cost
comes from how much the models read and write, not from the price of one model. Give the model less work and
less context, use the cheap model by default and the expensive one only when it is needed.

This document describes future implementation work. The numbers are estimates, not measurements: no real coding
run has been measured yet. Replace them with measured ones once the agent reports tokens per step (see
[Measure first](#measure-first)).

## Where the tokens go

The research agent's `/analyze` runs, measured on 2026-11-28, show the pattern every kushibot agent follows:

- **Input dominates.** About 1 million input tokens per document, because each model turn re-sends the whole
  conversation. A long session costs more than linearly.
- **The prompt cache helps a lot.** About 93% of the input was read from the provider's cache.
- **Output is mostly thinking.** About 90% of the output tokens were reasoning, not the answer.
- **One large tool result can dominate the context.** A 73 KB overview, re-sent on every turn, was 76% of the
  context; the document itself was five times smaller.

The coding agent will behave the same way: reading files, test output and earlier turns is most of the bill.

## Prices used here

OpenRouter, per million tokens, on 2026-11-29:

| Model | Input | Output | Cached input |
|---|---|---|---|
| `deepseek/deepseek-v4.1-flash-1017` | $0.15 | $0.60 | $0.003 |
| `deepseek/deepseek-v4.1-flash-1017:batch` | $0.035 | $0.149 | $0.003 |
| `anthropic/claude-sonnet-5.5` | $2 | $10 | $0.10 |
| `anthropic/claude-opus-5.5` | $4 | $20 | $0.20 |

The cheap model writes code for a few cents. Almost the whole bill is the plan and the review on the expensive
model, and wasted rounds.

## Estimate for one month

Assumptions: about 100 tasks (4–5 a working day), each touching 3–5 files; the project grows, so later plans read
more; 30–50% of the work is wasted on failed runs and corrections.

| Setup | Per task | Month |
|---|---|---|
| Opus for every step | $4–6 | $560–840 |
| Sonnet for every step | $2–3 | $280–420 |
| Sonnet plans and reviews, DeepSeek writes | $0.55–1.00 | $75–140 |
| Plus measures 1–4 below | $0.15–0.30 | $20–40 |
| Plus batch and strict limits | $0.10–0.20 | $15–30 |
| The research agent (findings, plan, MVP) | ~$0.07 per document | $10–20 |

The current coding agent runs through the Codex CLI with the saved sign-in, so it is paid by the subscription, not
per token. These numbers apply once the steps run on OpenRouter models.

## The measures, by effect

### 1. Work without a model (−20–30%)

- **Templates and generators** for repeated work: CRUD, API routes, forms, migrations. cognition already has
  scaffolding templates.
- **Automatic fixes first:** `eslint --fix`, the formatter and `tsc` run before the model. The model sees only the
  errors that are left.
- **Never ask the model whether code works.** Tests and the type checker answer for free.

### 2. A small context per task (−30–50%)

This is the biggest cost, because every turn re-sends the history.

- **One session per method or file**, not one long session per task. The workflow already plans one focused
  assignment per method ([assignments](coding-agent-workflow.md)).
- **Pass only what is needed:** the signatures from the approved skeleton, the interfaces the method uses and its
  tests. Not whole files.
- **A code map instead of reading.** `graphify query` returns a small subgraph instead of dozens of files.
- **Shorten old reads.** kushibot's `observationRetention` replaces a tool result with a short note after a set
  number of turns, so a file read once is not re-sent until the end.
- **Short test output:** the names of the failing tests and the first lines of each error, not the whole log.

### 3. Use the prompt cache (−20–40% of input)

Cached input on DeepSeek costs 2% of normal input. Put what stays the same first (instructions, project rules, the
skeleton) and what changes last (the current file, the latest test result). Then almost every turn reads its prefix
from the cache.

### 4. Models by role, not by step (−30–50%)

- **The cheap model by default**, including the plan when the task comes from an approved MVP plan.
- **The expensive model only when needed:** after two failed attempts, for an architecture decision, or for one
  short review of the diff.
- **Reasoning effort `low` or off for writing code**, higher only for planning. In the research agent most of the
  output was thinking.

kushibot already binds a model per session (`AgentModelBinding`) and sets the output budget and retries per model
(`turnOutputTokens`, `incompleteTurnRetries`).

### 5. Batch for work that can wait (−50% of it)

OpenRouter's `:batch` variants cost half. Use them for work nobody waits for: adding tests overnight, reviewing the
day's changes, documentation.

### 6. Limits against spinning

- At most two correction attempts, then the expensive model or a person.
- Stop on no progress: the same failing test twice in a row.
- A token cap per task, shown in the UI.

### 7. Edits as diffs, not whole files

The model returns only the changed lines, not a rewritten 300-line file: 5–10 times less output.

## What decides the cost most

1. **How precise the tasks are.** Small, clear tasks from the approved MVP plan are cheap; a vague request causes
   extra rounds.
2. **The skeleton review.** A wrong design caught before implementation costs almost nothing; caught after, it
   costs a whole round.
3. **How often the cheap model fails.** At four or five corrections instead of two, half the saving is gone. The
   escalation rule in measure 6 protects against that.
4. **The size of the project.** After a few weeks there is more code to read. Strict context (measure 2) keeps the
   cost from growing with it.

## Measure first

Before changing models, make the cost visible:

1. Report tokens per step: model calls, input, cached input, output and reasoning. kushibot returns them as
   `IAgentRunResult.modelTokens`, and Cognition Panel passes them on as the `usage` run event.
2. Run 3–5 real tasks and record the tokens of each step.
3. Replace the estimates in this document with the measured numbers, then apply the measures one by one and compare.

## Order of work

1. Tokens per step in the coding agent's UI.
2. Measures 2 and 4: one session per method with minimal context, the cheap model by default, escalation to the
   expensive one.
3. Measure 3: a stable prompt prefix.
4. Measures 1, 6 and 7.
5. Measure 5 for overnight work.
