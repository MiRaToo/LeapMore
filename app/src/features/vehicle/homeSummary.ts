/** Shorten administrative prefixes without swallowing names like 花园小区. */
export function homePlace(address?: string) {
  const full = address?.trim();
  if (!full) return '车辆位置';
  if (full.length <= 7) return full;
  const local = full.replace(/^(?:中国)?(?:[^省]{1,8}省)?[^市]{1,12}市(?:[^区县]{0,7}[^小区县][区县])?(?=.{2,}$)/u, '').trim();
  return local || full;
}

export function pressureBar(kpa: number | null) {
  return kpa === null ? '—' : (kpa / 100).toFixed(2);
}

/** Old readings need a date as well as a time, even just after midnight. */
export function isToday(at: number | undefined, now: number) {
  return !!at && new Date(at).toDateString() === new Date(now).toDateString();
}
