public class Batch {
    static String receipts = "";
    static void post(int amount) { receipts += amount + ","; }

    static void importPayments(int[] payments, int fee) {
        for (int gross : payments) {
            if (gross <= 0) continue;
            int net = gross - fee;
            if (net <= 0) return;
            post(net);
        }
    }
}
