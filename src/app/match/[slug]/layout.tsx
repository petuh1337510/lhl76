import { getMatchIdentity } from "@/lib/entity-metadata";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";

export default async function MatchLayout({ children, params }: { children: ReactNode; params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (!await getMatchIdentity(slug)) notFound();
  return children;
}
