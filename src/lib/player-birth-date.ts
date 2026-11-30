// Legacy imports used a fixed UTC+03:00 offset even for years with different Moscow time rules.
export const birthDateTimeZone = "Etc/GMT-3";

const inputFormatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: birthDateTimeZone,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function formatBirthDateInput(date: Date | null): string {
  if (!date) return "";
  const { year, month, day } = Object.fromEntries(
    inputFormatter.formatToParts(date).map(({ type, value }) => [type, value]),
  );
  return `${year.padStart(4, "0")}-${month}-${day}`;
}
