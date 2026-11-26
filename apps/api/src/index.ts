import { listDocuments } from "@lomi/db";
import { createApp } from "./app.js";

createApp(listDocuments).listen(3001, "127.0.0.1", () => {
  console.log("API listening on http://127.0.0.1:3001");
});
