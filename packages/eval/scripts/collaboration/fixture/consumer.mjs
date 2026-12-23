export function decode(packets) {
  return packets.flatMap(([value, count]) => Array(count).fill(value));
}
