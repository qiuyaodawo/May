export function encode(readings) {
  const packets = [];
  for (const value of readings) {
    const last = packets.at(-1);
    if (last?.[1] === value) last[0] += 1;
    else packets.push([1, value]);
  }
  return packets;
}
