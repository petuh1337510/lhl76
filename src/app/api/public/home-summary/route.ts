import { NextRequest, NextResponse } from "next/server";
import { getHomeSummary } from "@/lib/public-home-summary";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const summary = await getHomeSummary(params.get("live") === "1", { includeBroadcasts: params.get("league") !== "1" });
  return NextResponse.json(summary, { status: summary ? 200 : 404, headers: { "Cache-Control": "no-store" } });
}
