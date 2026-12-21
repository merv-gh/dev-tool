function score(order, credits, tags, member) {
  if (order.buyer.age < 18) return -1;
  if (tags.has("blocked")) return -2;
  let points = 0;
  if (order.buyer.region === "EU" && member) points += 10;
  if (order.express || tags.has("vip")) points += 5;
  if (credits.length === 0) return points;
  for (const credit of credits) {
    if (credit < 0) continue;
    if (credit > 0) points++;
  }
  if (points >= 15) return 15;
  return points;
}
module.exports = score;
