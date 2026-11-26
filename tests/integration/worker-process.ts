import { fork } from "node:child_process";
import { once } from "node:events";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import type { Provider } from "../../apps/worker/src/extract.js";

export function workerProcess(t: TestContext, overrides: NodeJS.ProcessEnv = {}) {
  const worker = fork(fileURLToPath(new URL("./worker-child.ts", import.meta.url)), {
    execArgv: ["--import", "../../node_modules/tsx/dist/loader.mjs"],
    env: { ...process.env, ...overrides, ANTHROPIC_API_KEY: "", ANTHROPIC_AUTH_TOKEN: "" },
  });
  const exit = once(worker, "exit");
  const calls: string[] = [];
  worker.on("message", (versionId: string) => calls.push(versionId));
  const stop = async (signal: NodeJS.Signals) => {
    worker.kill(signal);
    return exit;
  };
  t.after(() => stop("SIGKILL"), { timeout: 5000 });
  return { calls, stop, reply: (value: Awaited<ReturnType<Provider>>) => worker.send(value) };
}
