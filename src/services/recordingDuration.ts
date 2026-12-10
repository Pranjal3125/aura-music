/** The media element reports the actual recording length, independently of catalog metadata. */
export function matchesRecordingDuration(actual: number, expected: number): boolean {
  if (!Number.isFinite(actual) || actual <= 0) return false;
  if (!Number.isFinite(expected) || expected <= 0) return actual > 45;
  const tolerance = Math.min(12, Math.max(2, expected * 0.04));
  return Math.abs(actual - expected) <= tolerance;
}
