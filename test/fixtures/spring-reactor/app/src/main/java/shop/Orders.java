package shop;
import starter.Tracked;
import org.springframework.stereotype.Service;

@Service
public class Orders {
    @Tracked
    public String place(String order) {
        if (order.isBlank()) throw new IllegalArgumentException();
        return order;
    }

    public String selfCall(String order) {
        return place(order);
    }
}
