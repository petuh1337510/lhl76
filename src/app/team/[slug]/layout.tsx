import { getTeamIdentity } from "@/lib/entity-metadata";
import { resolveTeamSlug } from "@/lib/team-profile";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";

export default async function TeamLayout({ children, params }: { children: ReactNode; params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  // Validate the route before its loading fallback starts streaming.
  if (!await getTeamIdentity(resolveTeamSlug(slug))) notFound();
  return children;
}
