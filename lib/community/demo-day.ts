/** The day on this phone, `daysAgo` before `at`. In UTC an evening in America is tomorrow already. */
export function demoDay(at: Date | number = Date.now(), daysAgo = 0) {
  const date = new Date(at);
  return new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate() - daysAgo)).toISOString().slice(0, 10);
}
