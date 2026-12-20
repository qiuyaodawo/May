export function schedule(statuses) {
  let delay = 25;
  const waits = [];
  for (const status of statuses) {
    if (status === 429) delay = 100;
    else if (status < 500) break;
    waits.push(delay);
    delay = Math.min(200, 2 * delay);
  }
  return waits;
}
