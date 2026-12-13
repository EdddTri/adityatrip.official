// Only the deployed static frontend may read cross-origin API responses.
// Local development and the original Worker UI use same-origin URLs.
const pagesOrigin = "https://edddtri.github.io";

export function allowedOrigin(request: Request) {
  const origin = request.headers.get("Origin");
  return (
    !origin || origin === new URL(request.url).origin || origin === pagesOrigin
  );
}

export function pagesHeaders(request: Request): Record<string, string> {
  if (request.headers.get("Origin") !== pagesOrigin) return { Vary: "Origin" };
  return {
    "Access-Control-Allow-Origin": pagesOrigin,
    Vary: "Origin",
  };
}

export function preflight(request: Request) {
  if (!allowedOrigin(request)) return new Response(null, { status: 403 });
  return new Response(null, {
    status: 204,
    headers: {
      ...pagesHeaders(request),
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Max-Age": "600",
    },
  });
}
