import { getPlayerIdentity } from "@/lib/entity-metadata";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";

export default async function PlayerLayout({ children, params }: { children: ReactNode; params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (!await getPlayerIdentity(slug)) notFound();
  return children;
}
