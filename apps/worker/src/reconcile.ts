import { Queue, Worker } from "bullmq";
import { pendingAttempts } from "@lomi/db";
import { processRun, type Provider } from "./process.js";

export function startWorker(provider: Provider) {
  const connection = { url: process.env.REDIS_URL ?? "redis://localhost:6379" };
  const queue = new Queue("extraction", { connection });
  const worker = new Worker("extraction", job => processRun(job.data, provider), {
    connection, concurrency: Number(process.env.WORKER_CONCURRENCY ?? 2),
  });
  queue.on("error", () => console.error("Extraction queue connection error."));
  worker.on("error", () => console.error("Extraction worker connection error."));

  async function dispatch() {
    for (const job of await pendingAttempts()) {
      await queue.add("extract", job, {
        jobId: `run-${job.runId}-a${job.attempt}`, attempts: 1,
        removeOnComplete: true, removeOnFail: true,
      });
    }
  }

  let sweep: Promise<void> | undefined;
  function tick() {
    if (sweep) return;
    sweep = dispatch().catch(() => console.error("Pending run dispatch failed."))
      .finally(() => { sweep = undefined; });
  }
  tick();
  const timer = setInterval(tick, 5000);
  return async () => {
    clearInterval(timer);
    await worker.close();
    await queue.close();
    await sweep;
  };
}
