import { importPost } from "@/lib/import-vk-news";
import { NextRequest, NextResponse } from "next/server";
import { withAdmin } from "@/lib/admin-guard";
import { readWall } from "@/lib/read-vk-news";
import { WallError } from "@/lib/integrations/vk-wall";

function failure(e: unknown) {
  if (e instanceof WallError) return NextResponse.json({ error: e.message }, { status: e.status });
  throw e;
}
export const GET = withAdmin(async (req: NextRequest) => {
  const offset = Number(req.nextUrl.searchParams.get("offset"));
  if (!Number.isSafeInteger(offset) || offset < 0)
    return NextResponse.json({ error: "Неверная страница" }, { status: 400 });
  try {
    return NextResponse.json(await readWall(offset, req.nextUrl.searchParams));
  } catch (e) {
    return failure(e);
  }
});
export const POST = withAdmin(async (req: NextRequest) => {
  try {
    const { item, created } = await importPost(await req.json());
    return NextResponse.json(item, {
      status: created ? 201 : 200,
      headers: { "X-Import-Result": created ? (item.isPublished ? "published" : "draft") : "skipped" },
    });
  } catch (e) {
    const response = failure(e);
    response.headers.set(
      "X-Import-Result",
      response.status === 422 || response.status === 409 ? "skipped" : "failed",
    );
    return response;
  }
});
