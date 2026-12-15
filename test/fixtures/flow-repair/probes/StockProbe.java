class StockProbe {
    public static void main(String[] args) {
        for (long packs = -1; packs <= 8; packs++) {
            for (long available = 0; available <= 51; available++) {
                Stock.total = 0;
                long expected = packs > 0 && available / 6 >= packs ? packs * 6 : 0;
                boolean accepted = Stock.reserve(packs, available);
                if (accepted != (expected != 0) || Stock.total != expected)
                    throw new AssertionError("incorrect reservation for " +
                        "packs=" + packs
                        + ", available=" + available
                        + ", expected debit=" + expected
                        + ", observed debit=" + Stock.total
                        + ", accepted=" + accepted);
            }
        }
    }
}
