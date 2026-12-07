/**
 * Global setup for `npm run test:integration` (LEFTOVERS row 34). It stamps the run, so every
 * temporary Neon branch a test makes is named `<prefix>-<run>` (`temporaryBranchName`), and its
 * teardown deletes every branch with that stamp that is still there: the safety net for a test
 * whose own cleanup never ran or failed, such as a network error after Neon made the branch.
 */
import { deleteRunBranches, TEST_RUN_VARIABLE, timestampedName } from "../scripts/lib/neon.ts";

export function setup(): () => Promise<void> {
  const run = timestampedName("run").slice("run-".length);
  process.env[TEST_RUN_VARIABLE] = run;
  return async () => {
    const deleted = await deleteRunBranches(run);
    if (deleted.length > 0) {
      console.warn(
        `Deleted ${deleted.length} temporary Neon branch(es) a test left behind: ${deleted.join(", ")}`,
      );
    }
  };
}
