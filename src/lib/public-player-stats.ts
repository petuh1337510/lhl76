export const publicPlayerStats = {
  where: { player: { deletedAt: null } },
  select: {
    playerId: true, games: true, goals: true, assists: true,
    penaltyMinutes: true, goalieGames: true, goalieSeconds: true,
    shotsAgainst: true, goalieGoalsAgainst: true,
    player: { select: { slug: true, lastName: true, firstName: true, position: true, photoUrl: true } },
  },
} as const;
