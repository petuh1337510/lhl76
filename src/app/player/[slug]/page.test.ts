import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getPlayerPage, type PlayerHistoryRow, type PlayerPageData } from "@/lib/player-page";
import PlayerPage from "./page";

vi.mock("@/lib/player-page", () => ({ getPlayerPage: vi.fn() }));
vi.mock("@/lib/entity-metadata", () => ({ entityMetadata: vi.fn() }));
vi.mock("@/components/public-image", () => ({ PublicImage: () => null }));
vi.mock("@/components/public-return-link", () => ({ PublicReturnLink: () => null }));
vi.mock("@/components/public-site-header", () => ({ PublicSiteHeader: () => null }));
vi.mock("./player-photo-viewer", () => ({ PlayerPhotoViewer: () => null }));
vi.mock("next/link", () => ({ default: "a" }));

const championship: PlayerHistoryRow = {
  key: "championship",
  seasonName: "2026/27",
  seasonSlug: "2026-27",
  competitionName: "Чемпионат ЛХЛ-76",
  competitionType: "CHAMPIONSHIP",
  competitionPath: "championship",
  divisionName: "Старт",
  divisionPath: "start",
  teamName: "Волки-76",
  teamSlug: "volki-76",
  teamLogoUrl: null,
  games: 8,
  goals: 0,
  assists: 0,
  penalty: 0,
  points: 0,
  goalieGames: 3,
  goalieSeconds: 10800,
  shotsAgainst: null,
  goalieGoalsAgainst: 13,
  saves: null,
  shutouts: 0,
  savePercentage: "—",
  goalsAgainstAverage: "4.33",
};

const player: PlayerPageData["player"] = {
  slug: "zinovev-vladislav",
  name: "Зиновьев Владислав",
  firstName: "Владислав",
  lastName: "Зиновьев",
  patronymic: null,
  baseNumber: null,
  birthDate: null,
  country: null,
  birthPlace: null,
  position: "Вратарь",
  stickHand: null,
  heightCm: null,
  weightKg: null,
  photoUrl: null,
  rating: "—",
};

async function renderProfile(data: PlayerPageData) {
  vi.mocked(getPlayerPage).mockResolvedValueOnce(data);
  return renderToStaticMarkup(await PlayerPage({ params: Promise.resolve({ slug: data.player.slug }) }));
}

describe("public player games", () => {
  beforeEach(() => {
    vi.stubGlobal("React", React);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("uses goalie appearances for the career total and for each competition", async () => {
    const tournament: PlayerHistoryRow = {
      ...championship,
      key: "tournament",
      competitionName: "Памяти Локомотива 2026",
      competitionType: "TOURNAMENT",
      competitionPath: "pamyati-lokomotiva-2026",
      games: 5,
      goalieGames: 0,
      goalieSeconds: 0,
      goalieGoalsAgainst: 0,
      shutouts: null,
      goalsAgainstAverage: "—",
    };
    const html = await renderProfile({
      player,
      current: championship,
      history: [championship, tournament],
      totals: { ...championship, games: 13 },
      suspensions: [],
    });

    expect(html).toContain("<article><b>3</b><small>игр в воротах</small></article>");
    expect(html).toMatch(/href="\/competition\/2026-27\/championship\/start"><b>2026\/27<\/b>.*?<\/strong><span>3<\/span>/);
    expect(html).toMatch(/href="\/competition\/2026-27\/pamyati-lokomotiva-2026\/start"><b>2026\/27<\/b>.*?<\/strong><span>—<\/span>/);
  });

  it("keeps games played from match rosters for skaters", async () => {
    const row = { ...championship, goalieGames: 0, goalieSeconds: 0, goalieGoalsAgainst: 0 };
    const html = await renderProfile({
      player: { ...player, position: "Нападающий" },
      current: row,
      history: [row],
      totals: row,
      suspensions: [],
    });

    expect(html).toContain("<article><b>8</b><small>игр</small></article>");
    expect(html).toMatch(/href="\/competition\/2026-27\/championship\/start"><b>2026\/27<\/b>.*?<\/strong><span>8<\/span>/);
  });
});
