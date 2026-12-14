import { expect, it } from "vitest";
import { compactHomeLeaders, homeLeaderCategories, homeLeaderRows } from "./home-leaders";
import type { DivisionPlayerStatistic } from "./division-page";

it("preserves all five leaderboards including ties and goalie eligibility", () => {
  const players = Array.from({length: 300}, (_, i) => ({key: String(i), points: i % 10, goals: i % 7, assists: i % 9, isGoalkeeper: i % 6 === 0, goalieGames: i % 7, goalsAgainstAverage: i % 5 === 0 ? null : i % 4, savePercentage: i % 5 === 0 ? null : i % 100})) as DivisionPlayerStatistic[];
  const compact = compactHomeLeaders(players);
  expect(compact.length).toBeLessThanOrEqual(25);
  for (const category of homeLeaderCategories) expect(homeLeaderRows(compact, category)).toEqual(homeLeaderRows(players, category));
});

it("requires three actual goalie appearances in both goalie leaderboards", () => {
  const players = [
    { key: "two", games: 5, goalieGames: 2, isGoalkeeper: true, goalsAgainstAverage: 0, savePercentage: 100 },
    { key: "three", games: 3, goalieGames: 3, isGoalkeeper: true, goalsAgainstAverage: 1.5, savePercentage: 95 },
    { key: "four", games: 4, goalieGames: 4, isGoalkeeper: true, goalsAgainstAverage: 2, savePercentage: 90 },
    { key: "missing", games: 4, goalieGames: 4, isGoalkeeper: true, goalsAgainstAverage: null, savePercentage: null },
  ] as DivisionPlayerStatistic[];

  for (const category of homeLeaderCategories.filter(category => category.goalie)) {
    expect(homeLeaderRows(players, category).map(player => player.key)).toEqual(["three", "four"]);
  }
});
