package shared;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.web.client.RestTemplate;

public class Audit {
    private final JdbcTemplate db;
    private final KafkaTemplate<String, String> events;
    private final RestTemplate rest;
    private final String base;

    public Audit(JdbcTemplate db, KafkaTemplate<String, String> events, RestTemplate rest, String base) {
        this.db = db;
        this.events = events;
        this.rest = rest;
        this.base = base;
    }

    public void record(String order) {
        db.update("insert into audit_log(order_id) values (?)", order);
        events.send("orders.audit", order);
        rest.postForObject(base + "/record", order, String.class);
    }
}
