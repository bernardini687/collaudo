import { describe, expect, test } from "bun:test";
import { garaCommand } from "../src/gara-cli.ts";
import { failure } from "./harness.ts";

describe("gara command flags", () => {
  test("a file flag given no file is a usage error", async () => {
    expect(
      await failure(garaCommand(["status", "gara-1", "--sprites-token-file"])),
    ).toMatch(/--sprites-token-file needs a file/u);
    expect(
      await failure(
        garaCommand(["teardown", "gara-1", "--sprites-token-file", "--force"]),
      ),
    ).toMatch(/--sprites-token-file needs a file/u);
  });

  test("teardown takes a gara or --all, never both", async () => {
    expect(await failure(garaCommand(["teardown", "gara-1", "--all"]))).toMatch(
      /Usage/u,
    );
    expect(
      await failure(
        garaCommand(["teardown", "--force", "--all", "--sprites-token-file"]),
      ),
    ).toMatch(/--sprites-token-file needs a file/u);
  });
});
