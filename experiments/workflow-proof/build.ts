// Rough bundle builder: workflow.yaml -> dist/<name>/ (+ .tgz). Runs once, off the cantiere.
// Usage: bun build.ts workflow.yaml
import { $ } from "bun";
import { mkdirSync, rmSync, cpSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

// Built-in skills Claude Code exposes (init message, 2.1.319 on a Sprite). Unlisted ones are hidden.
// The runner re-checks each phase's init message, so a new built-in in a later version is reported, not missed.
const BUILTIN_SKILLS = ["deep-research","design","design-sync","dataviz","update-config","verify","debug","code-review","simplify","batch","fewer-permission-prompts","doctor","loop","schedule","claude-api","workflow-authoring","run","run-skill-generator","plugin-authoring",
  // Model-invocable but missing from the init message's skills list; seen in the request body's skill listing:
  "init","security-review","keybindings-help"];

const wfPath = process.argv[2] ?? "workflow.yaml";
const wfText = await Bun.file(wfPath).text();
const wf = Bun.YAML.parse(wfText) as any;
const out = join("dist", wf.name);
rmSync(out, { recursive: true, force: true });
const cfg = join(out, "config");
mkdirSync(join(cfg, "skills"), { recursive: true });
mkdirSync(join(cfg, "hooks"), { recursive: true });

const walk = (d: string): string[] => readdirSync(d).flatMap(f => statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]);
async function dirHash(d: string) {
  const h = new Bun.CryptoHasher("sha256");
  for (const f of walk(d).map(f => relative(d, f)).sort()) { h.update(f); h.update("\0"); h.update(await Bun.file(join(d, f)).bytes()); h.update("\0"); }
  return h.digest("hex");
}

const cache = "/tmp/collaudo-fetch";
const listed: Record<string, any> = {};
let bad = false;
for (const [name, s] of Object.entries<any>(wf.skills ?? {})) {
  if (s.builtin) { listed[name] = { kind: "builtin" }; continue; }
  const { source, commit, path } = s.fetched;
  const root = join(cache, source.replace("/", "__"), commit);
  if (!(await Bun.file(join(root, ".done")).exists())) {
    mkdirSync(root, { recursive: true });
    await $`curl -sfL https://codeload.github.com/${source}/tar.gz/${commit} | tar xz -C ${root} --strip-components 1`;
    await Bun.write(join(root, ".done"), "");
  }
  cpSync(join(root, path), join(cfg, "skills", name), { recursive: true });
  const hash = await dirHash(join(cfg, "skills", name));
  if (s.hash !== hash) { console.error(`hash mismatch for ${name}: workflow says ${s.hash}, fetched ${hash}`); bad = true; }
  listed[name] = { kind: "fetched", source, commit, path, hash };
}
if (bad) process.exit(1);

// Base layer, owned by Collaudo, identical for every workflow.
const hidden = Object.fromEntries(BUILTIN_SKILLS.filter(n => !(n in listed)).map(n => [n, "off"]));
const baseSettings = {
  autoMemoryEnabled: false,
  permissions: {
    deny: ["Bash(git commit *)", "Bash(git push *)", "Bash(gh *)", "WebFetch", "WebSearch",
           "RemoteTrigger", "PushNotification", "PublishPlugin", "DesignSync", "ShareOnboardingGuide", "Workflow",
           "ScheduleWakeup", "CronCreate", "CronDelete", "CronList"],
  },
  skillOverrides: hidden,
  hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: '"$CLAUDE_CONFIG_DIR"/hooks/guard-bash.sh' }] }] },
};
await Bun.write(join(cfg, "settings.json"), JSON.stringify(baseSettings, null, 2));
cpSync("base/guard-bash.sh", join(cfg, "hooks", "guard-bash.sh"));
const baseSteering = await Bun.file("base/steering.md").text();

// Per-phase layer, owned by the workflow.
const phases = [];
for (const p of wf.phases) {
  const dir = join(out, "phases", p.name);
  mkdirSync(dir, { recursive: true });
  const g = p.guards ?? {};
  const phaseSettings: any = {};
  if (g.unavailable_skills?.length) {
    phaseSettings.skillOverrides = Object.fromEntries(g.unavailable_skills.map((n: string) => [n, "off"]));
    phaseSettings.permissions = { deny: g.unavailable_skills.map((n: string) => `Skill(skill:${n})`) };
  }
  await Bun.write(join(dir, "settings.json"), JSON.stringify(phaseSettings, null, 2));
  await Bun.write(join(dir, "steering.md"), baseSteering + (p.steering ? "\n" + p.steering : ""));
  phases.push({ name: p.name, skill: p.skill, model: p.model, effort: p.effort, timeout: p.timeout });
}

await Bun.write(join(out, "manifest.json"), JSON.stringify({
  workflow: wf.name, harness: wf.harness, workflow_file_sha256: new Bun.CryptoHasher("sha256").update(wfText).digest("hex"),
  skills: listed, hidden_builtins: Object.keys(hidden), phases, built_at: new Date().toISOString(),
}, null, 2));
await $`COPYFILE_DISABLE=1 tar --no-xattrs --no-mac-metadata -czf dist/${wf.name}.tgz -C ${out} .`;
const bundleHash = new Bun.CryptoHasher("sha256").update(await Bun.file(`dist/${wf.name}.tgz`).bytes()).digest("hex");
console.log(`bundle dist/${wf.name}.tgz sha256=${bundleHash}`);
