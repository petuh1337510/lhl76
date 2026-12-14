import { describe, expect, it } from "vitest";
import { categoryPlayers, statisticsCategories, isDefender } from "./statistics-categories";
import type { DivisionPlayerStatistic } from "./division-page";
const player = (name: string, extra: Partial<DivisionPlayerStatistic> = {}) => ({ name, position: "Нападающий", isGoalkeeper: false, points: 2, goals: 1, assists: 1, ...extra }) as DivisionPlayerStatistic;
describe("statistics overview", () => {
  it("accepts only the defender position", () => {
    expect(isDefender(" ЗАЩИТНИК ")).toBe(true);
    for (const position of ["Нападающий", "Вратарь", "Нападающий / защитник", "", "Защита"]) expect(isDefender(position)).toBe(false);
  });
  it("has nine unique categories", () => expect(new Set(statisticsCategories.map(c => c.id)).size).toBe(9));
  it("limits defender rankings to defenders", () => {
    const result = categoryPlayers([player("A", { points: 99 }), player("B", { position: "Защитник", points: 5 })], statisticsCategories[6]);
    expect(result.map(p => p.name)).toEqual(["B"]);
  });
  it("sorts goalie average ascending and excludes missing values", () => {
    const result = categoryPlayers([player("A", { isGoalkeeper: true, goalieGames: 3, goalsAgainstAverage: null }), player("B", { isGoalkeeper: true, goalieGames: 3, goalsAgainstAverage: 2 }), player("C", { isGoalkeeper: true, goalieGames: 3, goalsAgainstAverage: 1 })], statisticsCategories[3]);
    expect(result.map(p => p.name)).toEqual(["C", "B"]);
  });
  it("ranks only goalkeepers with a confirmed shutout", () => {
    const rows = categoryPlayers([
      player("A", { isGoalkeeper: true, goalieGames: 3, shutouts: null }),
      player("B", { isGoalkeeper: true, goalieGames: 3, shutouts: 1 }),
      player("C", { isGoalkeeper: true, goalieGames: 3, shutouts: 0 }),
      player("D", { isGoalkeeper: true, goalieGames: 4, shutouts: 2 }),
      player("E", { shutouts: 3 }),
    ], statisticsCategories[5]);
    expect(rows.map(row => row.name)).toEqual(["D", "B"]);
  });
  it.each(statisticsCategories.filter(category => category.group === "goalkeepers"))(
    "requires three appearances in goal for $id",
    category => {
      const stats = { isGoalkeeper: true, games: 5, goalsAgainstAverage: 1, savePercentage: 96, shutouts: 1 };
      const two = player("A", { ...stats, goalieGames: 2 });
      const three = player("B", { ...stats, goalieGames: 3 });
      const four = player("C", { ...stats, goalieGames: 4 });

      expect(categoryPlayers([two, three, four], category)).toEqual([three, four]);
    },
  );
});
