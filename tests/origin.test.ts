import test from "node:test";
import assert from "node:assert/strict";
import {
  allowedOrigin,
  pagesHeaders,
  preflight,
} from "../lib/browser-origin.ts";

const api = "https://planner.example/api/plan";
const req = (origin: string) =>
  new Request(api, { headers: { Origin: origin } });

test("Pages can submit JSON and read the streaming API", () => {
  const r = req("https://edddtri.github.io");
  assert.equal(allowedOrigin(r), true);
  assert.equal(preflight(r).status, 204);
  assert.equal(
    preflight(r).headers.get("Access-Control-Allow-Headers"),
    "Content-Type",
  );
  assert.equal(
    pagesHeaders(r)["Access-Control-Allow-Origin"],
    "https://edddtri.github.io",
  );
});

test("other browser origins cannot read the planner while same-origin requests work", () => {
  assert.equal(allowedOrigin(req("https://planner.example")), true);
  assert.equal(allowedOrigin(new Request(api)), true);
  const unrelated = req("https://another-app.example");
  assert.equal(allowedOrigin(unrelated), false);
  assert.equal(preflight(unrelated).status, 403);
  assert.equal(
    pagesHeaders(unrelated)["Access-Control-Allow-Origin"],
    undefined,
  );
});
