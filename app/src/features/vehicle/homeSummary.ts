export function pressureBar(kpa: number | null) {
  return kpa === null ? '—' : (kpa / 100).toFixed(2);
}

/** Old readings need a date as well as a time, even just after midnight. */
export function isToday(at: number | undefined, now: number) {
  return !!at && new Date(at).toDateString() === new Date(now).toDateString();
}
