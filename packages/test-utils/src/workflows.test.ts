/** Checks that the workflows of GitHub give no more rights than they need. */

import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const folder = join(process.cwd(), ".github", "workflows");

describe("workflows", () => {
  for (const file of readdirSync(folder)) {
    const source = readFileSync(join(folder, file), "utf8");

    // Otherwise a setting of the repository decides, which nobody sees in the file
    it(`${file} says what it may do`, () => {
      expect(source).toMatch(/^permissions:$/m);
    });

    // workflow_run goes by the name of the other workflow. A pull request from a fork can change that one
    // to run for pull requests, and site.yml then built the code of the fork with the rights of main
    if (/^ {2}workflow_run:$/m.test(source)) {
      it(`${file} runs only after a push, which forks cannot do`, () => {
        expect(source).toContain("github.event.workflow_run.event == 'push'");
      });

      it(`${file} does not take the code that the other workflow ran for`, () => {
        expect(source).not.toContain("github.event.workflow_run.head_");
      });
    }
  }
});
