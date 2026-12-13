package shared;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.web.client.RestTemplate;

public class Audit {
    private final JdbcTemplate db;
    private final KafkaTemplate<String, Event> events;
    private final RestTemplate rest;
    private final String status;

    public Audit(JdbcTemplate db, KafkaTemplate<String, Event> events, RestTemplate rest, String status) {
        this.db = db;
        this.events = events;
        this.rest = rest;
        this.status = status;
    }

    public void record(String order) {
        if (!db.queryForObject("select permitted from approvals where order_id=?", Boolean.class, order)) return;
        db.update("update orders set status=? where order_id=? and status='approved'", status, order);
        events.send("orders.audit", order, new Event(order));
        rest.postForObject("https://ledger.invalid/record", order, String.class);
    }
}
