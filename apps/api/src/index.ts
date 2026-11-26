import { db, listDocuments } from "@lomi/db";
import { createApp } from "./app.js";

const host = process.env.API_HOST ?? "127.0.0.1";
const server = createApp(listDocuments).listen(3001, host, () => {
  console.log(`API listening on http://${host}:3001`);
});

function shutdown() {
  server.close(() => {
    void db.$client.end();
  });
}
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
