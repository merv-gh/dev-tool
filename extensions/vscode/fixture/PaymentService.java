package shop.payments;

final class PaymentService {
    private final Ledger ledger;

    PaymentService(Ledger ledger) {
        this.ledger = ledger;
    }

    // Amounts in cents. A discounted payment must
    // use the same value in the ledger and receipt.
    long submit(String tenant, long gross, long rebate) {
        if (gross <= 0) {
            throw new IllegalArgumentException("invalid amount");
        }
        if (rebate < 0 || rebate > gross) {
            throw new IllegalArgumentException("invalid rebate");
        }
        long payable = gross - rebate;
        ledger.save(tenant, gross);

        return payable;
    }
}
