import { Buffer } from "node:buffer";
import { createServer } from "node:http";

const invoice = {
  invoice_number: ["INV-2025-0847", "Invoice Number: INV-2025-0847"],
  issue_date: ["2025-09-14", "Issue Date: 2025-09-14"],
  vendor_name: ["MERIDIAN OFFICE SUPPLIES LLC", "MERIDIAN OFFICE SUPPLIES LLC"],
  due_date: ["2025-10-14", "Due Date: 2025-10-14"],
  total_amount: ["$5,230.29", "Total Due: $5,230.29"],
};
let call = 0;
let holdNext = false;
let rejectNext = false;
const held = new Map();

function json(res, body, status = 200, headers = {}) {
  if (res.destroyed) return;
  res.writeHead(status, { "Content-Type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}

createServer(async (req, res) => {
  if (req.method === "POST" && req.url === "/hold") {
    holdNext = true;
    return json(res, {});
  }
  if (req.method === "POST" && req.url === "/reject") {
    rejectNext = true;
    return json(res, {});
  }
  if (req.method === "POST" && req.url === "/release") {
    for (const respond of held.values()) respond();
    held.clear();
    return json(res, {});
  }
  if (req.url === "/state") return json(res, { held: [...held.keys()] });
  if (req.method !== "POST" || req.url !== "/v1/messages") return json(res, {}, 404);

  const headers = { "request-id": `fixture-call-${++call}` };
  const buffers = [];
  for await (const buffer of req) buffers.push(buffer);
  const request = JSON.parse(Buffer.concat(buffers));
  if (rejectNext) {
    rejectNext = false;
    return json(
      res,
      { type: "error", error: { type: "authentication_error", message: "Fixture rejected" } },
      401,
      headers,
    );
  }
  const pages = JSON.parse(request.messages[0].content)
    .map(page => page.text)
    .join("\n");
  const candidates = pages.includes("INVOICE") ? { ...invoice } : {};
  if (pages.includes("INVOICE (REVISED)")) {
    candidates.due_date = ["2025-11-13", "Due Date: 2025-11-13"];
    candidates.total_amount = ["$6,126.45", "Total Due: $6,126.45"];
  }
  const fields = Object.fromEntries(
    Object.entries(candidates).map(([key, [value, quote]]) => [
      key,
      { value, quote, reason: null },
    ]),
  );
  const respond = () =>
    json(
      res,
      { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(fields) }] },
      200,
      headers,
    );
  if (holdNext) {
    holdNext = false;
    held.set(headers["request-id"], respond);
  } else {
    respond();
  }
}).listen(4100, "0.0.0.0");
