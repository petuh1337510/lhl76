import { NextRequest } from "next/server";
import { expect, it, vi } from "vitest";

const { db } = vi.hoisted(() => ({
  db: {
    player: { findFirst: vi.fn(), update: vi.fn() },
    classificationCategory: { findMany: vi.fn().mockResolvedValue([]) },
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/lib/admin-guard", () => ({ withAdmin: (handler: unknown) => handler }));
vi.mock("@/lib/admin-card-deletion", () => ({ deleteAdminCard: vi.fn() }));
vi.mock("@/lib/player-suspensions", () => ({ getPlayerSuspensionStates: async () => new Map() }));

import { GET, PATCH } from "@/app/api/admin/player/route";

it.each([
  ["2000-02-28T21:00:00.000Z", "2000-02-29"],
  ["2000-02-29T00:00:00.000Z", "2000-02-29"],
  ["1991-12-31T21:00:00.000Z", "1992-01-01"],
])(
  "keeps the birthday when saving a different profile field (%s)",
  async (storedBirthday, birthday) => {
    const player = {
      id: "player-1",
      slug: "player-1",
      updatedAt: new Date("2026-11-15T12:00:00Z"),
      birthDate: new Date(storedBirthday),
      rosterEntries: [],
    };
    db.player.findFirst.mockResolvedValue(player);
    db.player.update.mockImplementation(async ({ data }) => ({ ...player, ...data }));

    const url = "https://lhl-76.ru/api/admin/player?slug=player-1";
    const form = await (await GET(new NextRequest(url))).json();
    const saved = await PATCH(new NextRequest(url, {
      method: "PATCH",
      body: JSON.stringify({ ...form, expectedUpdatedAt: form.updatedAt, heightCm: "180" }),
    }));

    expect(saved.status).toBe(200);
    expect((await saved.json()).birthDate).toBe(birthday);
    expect(form.birthDate).toBe(birthday);
    expect(db.player.update).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ birthDate: new Date(birthday), heightCm: 180 }),
    }));
  },
);
