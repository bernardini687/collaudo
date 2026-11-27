import { expect, test } from "bun:test";

const hook = new URL("../base/guard-bash.sh", import.meta.url).pathname;

async function decision(command: string): Promise<"deny" | "allow"> {
  const proc = Bun.spawn([hook], {
    stdin: new TextEncoder().encode(
      JSON.stringify({ tool_name: "Bash", tool_input: { command } }),
    ),
    stdout: "pipe",
  });
  const out = await new Response(proc.stdout).text();
  expect(await proc.exited).toBe(0);
  if (out.trim() === "") return "allow";
  const parsed: unknown = JSON.parse(out);
  return JSON.stringify(parsed).includes('"permissionDecision":"deny"')
    ? "deny"
    : "allow";
}

const refused = [
  "git commit -m x",
  "git commit",
  "git -C . commit --no-verify",
  "cd . && git -c core.hooksPath=/dev/null commit",
  "git --no-pager commit -am x",
  "git --git-dir=.git commit",
  "/usr/bin/git commit -m x",
  "command git commit -m x",
  "GIT_AUTHOR_NAME=x git commit -m x",
  'g"i"t commit',
  "git 'commit' -m x",
  "git\\ commit",
  "git${IFS}commit",
  'bash -c "git commit -m x"',
  "echo hi; git commit -m x",
  "true || git commit",
  "$(git commit -m x)",
  "git add -A && git commit -m x",
  "git push",
  "git push origin main",
  "git -C /tmp/x push --force",
  "gh pr create",
  "gh",
  "cd . && gh issue list",
  "/opt/homebrew/bin/gh pr view",
  "git reset --hard HEAD~1",
  "git reset HEAD~1",
  "git reset --soft abc123",
  "git rebase main",
  "git -C . rebase -i HEAD~3",
  "git merge feature",
  "git cherry-pick abc123",
  "git revert HEAD",
  "git switch main",
  "git switch -c feature",
  "git checkout main",
  "git checkout -b feature",
  "git checkout abc123",
  "git pull",
  "git \\\ncommit -m x",
  "git -c alias.ci=commit ci",
  "git config alias.ci commit",
  "git $(echo commit)",
  "git `echo commit`",
  "git ${X:-commit}",
  "git co$'mmit'",
  "echo commit | xargs git",
  "git checkout main --",
  "git checkout main -- ",
  "git update-ref refs/heads/main HEAD~1",
  "git symbolic-ref HEAD refs/heads/other",
  "git commit-tree HEAD^{tree}",
  "git bisect start",
];

const allowed = [
  "git status",
  "git diff HEAD",
  "git log --oneline --grep commit",
  "git stash",
  "git stash pop",
  "git checkout -- src/a.ts",
  "git checkout HEAD -- src/a.ts",
  "git -C . checkout -- .",
  "git reset",
  "git reset -- src/a.ts",
  "git add -A",
  "git restore src/a.ts",
  "git rev-parse HEAD",
  "echo ghost",
  "bun test && bun run check",
  "ls ~/.config/gh-notes",
  "git diff $BASE",
  "echo $(git rev-parse HEAD)",
  "git checkout main -- src/a.ts",
];

test.each(refused)("refuses %p", async (command) => {
  expect(await decision(command)).toBe("deny");
});

test.each(allowed)("allows %p", async (command) => {
  expect(await decision(command)).toBe("allow");
});

test("ignores input without a command", async () => {
  const proc = Bun.spawn([hook], {
    stdin: new TextEncoder().encode("{}"),
    stdout: "pipe",
  });
  expect((await new Response(proc.stdout).text()).trim()).toBe("");
});
