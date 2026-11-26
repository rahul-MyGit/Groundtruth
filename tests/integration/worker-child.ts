import { db } from "@lomi/db";
import { startWorker } from "../../apps/worker/src/reconcile.js";
import type { Provider } from "../../apps/worker/src/extract.js";

const close = startWorker(
  (versionId, signal) =>
    new Promise((resolve, reject) => {
      const onReply = (reply: Awaited<ReturnType<Provider>>) => resolve(reply);
      process.once("message", onReply);
      signal.addEventListener(
        "abort",
        () => {
          process.off("message", onReply);
          reject(signal.reason);
        },
        { once: true },
      );
      process.send?.(versionId);
    }),
);

process.once("SIGTERM", async () => {
  await close();
  await db.$client.end();
  process.disconnect();
});
