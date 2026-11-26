import { db } from "@lomi/db";
import { anthropic } from "./extract.js";
import { startWorker } from "./reconcile.js";

const close = startWorker(process.env.ANTHROPIC_API_KEY?.trim() ? anthropic : undefined);

async function shutdown() {
  await close();
  await db.$client.end();
}
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
