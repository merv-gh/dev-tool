public class Stock {
    static long total;
    static void debit(long quantity) { total += quantity; }

    static boolean reserve(long packs, long available) {
        if (packs <= 0) return false;
        long units = packs * 6L;
        if (units >= available) return false;
        debit(units);
        return true;
    }
}
