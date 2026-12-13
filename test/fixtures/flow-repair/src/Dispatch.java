public class Dispatch {
    static int sent;
    static void ship(int quantity) { sent += quantity; }

    static boolean release(int ordered, int returned, boolean cancelled, boolean expired, boolean prepaid, boolean approved) {
        int remaining = ordered - returned;
        if (remaining <= 0) return false;
        if (cancelled && expired) return false;
        if (!prepaid) {
            if (!approved) return false;
        }
        ship(remaining);
        return true;
    }
}
