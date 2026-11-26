import { db } from "@lomi/db";
import { startWorker } from "./reconcile.js";

const close = startWorker(async () => {
  throw new Error("The extraction provider is not implemented yet.");
});

async function shutdown() {
  await close();
  await db.$client.end();
}
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
