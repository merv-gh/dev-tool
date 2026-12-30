package shop.payments;

interface Ledger {
    void save(String tenant, long cents);
}
