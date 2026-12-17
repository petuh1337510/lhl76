import { describe, expect, it } from "vitest";
import { rosterEligibility } from "./roster-eligibility";

const when = (day: number) => new Date(Date.UTC(2026, 11, day));

describe("допуск по сроку заявки команды", () => {
  const intervals = [
    { startedAt: when(2), endedAt: when(8) },
    { startedAt: when(12), endedAt: null },
  ];

  it("допускает на дату начала и после возвращения", () => {
    expect(rosterEligibility(intervals, when(2))).toBe("eligible");
    expect(rosterEligibility(intervals, when(12))).toBe("eligible");
  });

  it("отклоняет до заявки, в день снятия с заявки и в промежутке", () => {
    expect(rosterEligibility(intervals, when(1))).toBe("outside");
    expect(rosterEligibility(intervals, when(8))).toBe("outside");
    expect(rosterEligibility(intervals, when(10))).toBe("outside");
  });

  it("не выводит дату старой отзаявки из даты следующего вступления", () => {
    const rejoined = [{ startedAt: when(12), endedAt: null }];
    expect(rosterEligibility(rejoined, when(9), when(1))).toBe("unknown");
    expect(rosterEligibility(rejoined, when(12), when(1))).toBe("eligible");
  });

  it("сохраняет неопределённость при неполных архивных датах", () => {
    expect(rosterEligibility([], when(2))).toBe("unknown");
    expect(rosterEligibility(intervals, null)).toBe("unknown");
    expect(rosterEligibility([{ startedAt: null, endedAt: when(8) }], when(7))).toBe("unknown");
    expect(rosterEligibility([{ startedAt: null, endedAt: when(8) }], when(8))).toBe("outside");
  });
});
