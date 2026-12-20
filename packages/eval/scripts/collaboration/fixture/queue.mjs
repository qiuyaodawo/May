export function drain(capacity, events) {
  let pending = 0;
  let dropped = 0;
  for (const delta of events) {
    dropped += Math.max(0, pending + delta - capacity);
    pending = Math.max(0, Math.min(capacity, pending + delta));
  }
  return { pending, dropped };
}
