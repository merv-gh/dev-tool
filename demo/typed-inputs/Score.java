import java.util.List;
import java.util.Set;

class Score {
    record Buyer(int age, String region) {}
    static class Order {
        static final int VERSION = 1;
        Buyer buyer;
        boolean express;
        Order(Buyer buyer, boolean express) {
            this.buyer = buyer;
            this.express = express;
        }
    }

    static int score(Order order, List<Integer> credits, Set<String> tags, boolean member) {
        if (order.buyer.age() < 18) return -1;
        if (tags.contains("blocked")) return -2;
        int points = 0;
        if (order.buyer.region().equals("EU") && member) points += 10;
        if (order.express || tags.contains("vip")) points += 5;
        if (credits.isEmpty()) return points;
        for (int credit : credits) {
            if (credit < 0) continue;
            if (credit > 0) points++;
        }
        if (points >= 15) return 15;
        return points;
    }
}
