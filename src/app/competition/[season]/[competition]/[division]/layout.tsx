import { resolveDivisionRoute } from "@/lib/division-page";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";

type Route = { season: string; competition: string; division: string };

export default async function DivisionLayout({ children, params }: { children: ReactNode; params: Promise<Route> }) {
  const { season, competition, division } = await params;
  if (!await resolveDivisionRoute(season, competition, division)) notFound();
  return children;
}
