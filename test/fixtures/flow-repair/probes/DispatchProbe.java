class DispatchProbe {
    public static void main(String[] args) {
        for (int bits = 0; bits < 16; bits++) for (int returned = 0; returned <= 6; returned++) {
            boolean cancelled = (bits & 1) != 0, expired = (bits & 2) != 0;
            boolean prepaid = (bits & 4) != 0, approved = (bits & 8) != 0;
            boolean expected = returned < 5 && !cancelled && !expired && (prepaid || approved);
            Dispatch.sent = 0;
            boolean accepted = Dispatch.release(5, returned, cancelled, expired, prepaid, approved);
            if (accepted != expected || Dispatch.sent != (expected ? 5-returned : 0))
                throw new AssertionError("incorrect shipment for " +
                        "ordered=5, returned=" + returned
                        + ", cancelled=" + cancelled
                        + ", expired=" + expired
                        + ", prepaid=" + prepaid
                        + ", approved=" + approved
                        + ", expected shipped=" + (expected ? 5-returned : 0)
                        + ", observed shipped=" + Dispatch.sent
                        + ", accepted=" + accepted);
        }
    }
}
