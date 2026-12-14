package example;

import org.springframework.kafka.annotation.KafkaListener;
import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.web.client.RestTemplate;

public class EventBridge {
    private static KafkaTemplate<String, String> events;
    private RestTemplate audit;

    public static void publishOrder(String payload) {
        events.send("orders.created", payload);
        events.flush();
    }

    @KafkaListener(topics = {"orders.created", "orders.retry"})
    public void deliverOrder(String payload) {
        audit.postForEntity("/audit", payload, String.class);
    }
}
