import { pagesHeaders } from "../../../lib/browser-origin";

export const dynamic = "force-dynamic";
export function GET(request: Request) {
  return Response.json(
    {
      status: "ok",
      aiConfigured: Boolean(process.env.OPENAI_API_KEY),
      cities: ["Bangalore", "Mumbai"],
    },
    { headers: { ...pagesHeaders(request), "Cache-Control": "no-store" } },
  );
}
