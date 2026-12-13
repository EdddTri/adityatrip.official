import {
  runPlanner,
  InputError,
  parseUserPreferences,
} from "../../../lib/planner";
import type { StreamEvent } from "../../../lib/types";
import { monitoringFromEnv } from "../../../lib/observability";

import {
  allowedOrigin,
  pagesHeaders,
  preflight,
} from "../../../lib/browser-origin";

export const dynamic = "force-dynamic";
const buckets = new Map<string, { count: number; until: number }>();

export function OPTIONS(request: Request) {
  return preflight(request);
}

export async function POST(request: Request) {
  if (!allowedOrigin(request))
    return Response.json(
      { error: "Please use the planner on this site." },
      { status: 403 },
    );
  const response = await createPlanResponse(request);
  for (const [key, value] of Object.entries(pagesHeaders(request)))
    response.headers.set(key, value);
  return response;
}

async function createPlanResponse(request: Request) {
  const ip = request.headers.get("cf-connecting-ip") || "local";
  const now = Date.now();
  if (buckets.size > 2000)
    for (const [key, bucket] of buckets)
      if (bucket.until < now) buckets.delete(key);
  const bucket = buckets.get(ip);
  if (bucket && bucket.until > now && bucket.count >= 12)
    return Response.json(
      {
        error:
          "You have made several plans recently. Please try again in a minute.",
      },
      { status: 429, headers: { "Retry-After": "60" } },
    );
  if (!bucket || bucket.until <= now)
    buckets.set(ip, { count: 1, until: now + 60000 });
  else bucket.count++;
  let input: unknown;
  try {
    if (Number(request.headers.get("content-length") || 0) > 12000)
      return Response.json(
        { error: "Please keep your preferences shorter." },
        { status: 413 },
      );
    const text = await request.text();
    if (text.length > 12000)
      return Response.json(
        { error: "Please keep your preferences shorter." },
        { status: 413 },
      );
    input = JSON.parse(text);
    parseUserPreferences(input);
  } catch (error) {
    return Response.json(
      {
        error:
          error instanceof InputError
            ? error.message
            : "Please provide valid preferences as JSON.",
      },
      { status: 400 },
    );
  }
  const encoder = new TextEncoder();
  let canceled = false;
  const stream = new ReadableStream({
    start(controller) {
      const send = (event: StreamEvent) => {
        if (!canceled)
          controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
      };
      void runPlanner(
        input,
        {
          apiKey: process.env.OPENAI_API_KEY,
          model: process.env.OPENAI_MODEL,
          live: true,
          monitoring: monitoringFromEnv(),
        },
        send,
      )
        .catch((error) =>
          send({
            type: "error",
            message:
              error instanceof InputError
                ? error.message
                : "We could not finish this plan. Please try again with a shorter day or fewer constraints.",
          }),
        )
        .finally(() => {
          if (!canceled) controller.close();
        });
    },
    cancel() {
      canceled = true;
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
