export function charge(units) {
  const subtotal = Math.min(10, units) * 3 + Math.max(0, units - 10) * 2;
  const discount = subtotal >= 40 ? Math.floor(subtotal / 5) : 0;
  return subtotal - discount;
}
