package starter;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.AutoConfiguration;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Bean;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.web.client.RestTemplate;
import shared.Audit;
import shared.Event;

@AutoConfiguration
@ConditionalOnProperty(name="audit.enabled", havingValue="true")
public class AuditConfiguration {
    @Bean
    String pending() { return "pending"; }

    @Bean
    String completed(@Value("${audit.result}") String status) { return status; }

    @Bean
    Audit audit(JdbcTemplate db, KafkaTemplate<String,Event> events, RestTemplate rest,
                @Qualifier("completed") String status) {
        return new Audit(db, events, rest, status);
    }

    @Bean
    OrderAspect aspect(Audit audit) { return new OrderAspect(audit); }
}
