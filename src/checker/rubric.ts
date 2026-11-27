const DIMENSIONS = [
  "structure",
  "readability",
  "test_quality",
  "robustness",
] as const;

export type Dimension = (typeof DIMENSIONS)[number];

export const OUTCOMES = [
  "passing",
  "failing",
  "no_tests",
  "not_runnable",
] as const;

export type TestOutcome = (typeof OUTCOMES)[number];

/** Written anchors for 1, 3 and 5; scores 2 and 4 sit between them. */
const ANCHORS: Record<Dimension, { 1: string; 3: string; 5: string }> = {
  structure: {
    1: "No discernible organisation: unrelated concerns share files and functions, logic is duplicated, and a change to one behaviour means editing many places.",
    3: "A recognisable split into modules or layers, with some leakage: a few files or functions mix concerns, and some duplication or awkward coupling remains.",
    5: "Each module has one clear responsibility and a small interface, dependencies point one way, there is no meaningful duplication, and a new behaviour has an obvious place to go.",
  },
  readability: {
    1: "Names mislead or say nothing, functions are long and tangled, and comments are missing where needed or restate the code.",
    3: "Mostly clear names and moderate function sizes, with some dense or confusing passages and inconsistent style.",
    5: "A reader can follow the code without help: names say what things are, functions are short and do one thing, style is consistent, and comments explain only what the code cannot.",
  },
  test_quality: {
    1: "There are no tests, or they do not run, or they assert nothing meaningful.",
    3: "Tests exist and run. They cover the main behaviours but skip edge cases and failure paths, or they are tied to implementation details.",
    5: "Tests run reliably and exercise the specified behaviours through public interfaces, including edge cases and failure paths. They would fail if the behaviour broke, and they read as documentation.",
  },
  robustness: {
    1: "Invalid or unexpected input crashes the program or corrupts state; errors are swallowed or unreported; state is lost on restart where the specification requires it to persist.",
    3: "The common failure cases are handled and reported. Some edge cases, such as concurrent use, malformed input or missing data, are not.",
    5: "Input is validated at the boundaries, errors are reported with useful messages and never swallowed, state stays consistent when an operation fails, and edge cases in the specification are handled.",
  },
};

const anchorText = (): string =>
  DIMENSIONS.map(
    (d) =>
      `### ${d}\n- 1: ${ANCHORS[d][1]}\n- 3: ${ANCHORS[d][3]}\n- 5: ${ANCHORS[d][5]}`,
  ).join("\n\n");

export const STEERING = `You are reviewing a finished code repository. Nobody is watching and nobody can answer a question.

- You may read files and run commands, but only to install dependencies and to run the repository's own tests. Do not run anything else.
- You cannot and must not edit, create or delete files in the repository.
- Do not use any skill, and do not save anything to version control.
- Your final message must be the JSON object described in the task and nothing else.`;

/** The reviewer's prompt: the same for every cantiere, and silent about where the code came from. */
export const PROMPT = `Review the code in the current directory against a fixed rubric.

The specification of what the code should do is in blueprint/spec.md. Read it first, then read the code.

## Score four dimensions from 1 to 5

Judge the code against the written anchors below, not against other code you might imagine. Use 2 and 4 for code that sits between two anchors. Give each score a short reason, one or two sentences, that names what you saw.

${anchorText()}

## Find and run the repository's own tests

1. Work out how the repository's tests are run (a script, a manifest or a documented command). Install dependencies if that is needed.
2. Run them once. Do not change any file.
3. Record the command you ran, the number of tests, how many passed and how many failed.
4. Choose one outcome:
   - "passing": the tests ran and all passed;
   - "failing": the tests ran and at least one failed;
   - "no_tests": the repository has no tests;
   - "not_runnable": the repository has tests but they could not be run.
   For "no_tests" and "not_runnable", use null for the command where there was none, and for any count you do not know.

## Answer

Reply with one JSON object and nothing else, in this shape:

{
  "scores": {
    "structure": { "score": 3, "reason": "..." },
    "readability": { "score": 3, "reason": "..." },
    "test_quality": { "score": 3, "reason": "..." },
    "robustness": { "score": 3, "reason": "..." }
  },
  "tests": { "command": "...", "count": 0, "passed": 0, "failed": 0, "outcome": "passing" }
}

Scores are integers from 1 to 5.`;
