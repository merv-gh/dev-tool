class BatchProbe {
    public static void main(String[] args) {
        for (int fee = 0; fee <= 4; fee++) {
            for (int a = -1; a <= 6; a++) for (int b = -1; b <= 6; b++) {
                int[] input = {a, b, 0, a, 8};
                String expected = "";
                for (int amount : input) if (amount > fee) expected += (amount-fee) + ",";
                Batch.receipts = "";
                Batch.importPayments(input, fee);
                if (!expected.equals(Batch.receipts)) throw new AssertionError("incorrect posting sequence for " +
                        "payments=" + java.util.Arrays.toString(input)
                        + ", fee=" + fee
                        + ", expected receipts=[" + expected + "], observed receipts=[" + Batch.receipts + "]");
            }
        }
    }
}
