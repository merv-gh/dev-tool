import java.sql.DriverManager;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import org.apache.kafka.clients.admin.Admin;
import org.apache.kafka.clients.admin.NewTopic;
import org.junit.Test;
import org.testcontainers.DockerClientFactory;
import org.testcontainers.containers.KafkaContainer;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.utility.DockerImageName;
import static org.junit.Assert.*;

public class NestedTest {
    @Test public void actualServices() throws Exception {
        assertEquals("unix:///var/run/docker.sock", System.getenv("DOCKER_HOST"));
        assertTrue(new java.io.File("/var/run/docker.sock").exists());
        assertNull(System.getenv("DT_WORKER_TOKEN"));
        var client = DockerClientFactory.instance().client();
        assertTrue(client.listContainersCmd().withShowAll(true).exec().isEmpty());

        try (var pg = new PostgreSQLContainer<>("postgres:14");
             var kafka = new KafkaContainer(DockerImageName.parse("confluentinc/cp-kafka:6.2.1"))) {
            pg.start();
            try (var db = DriverManager.getConnection(pg.getJdbcUrl(), pg.getUsername(), pg.getPassword());
                 var statement = db.createStatement();
                 var rows = statement.executeQuery("select 42")) {
                assertTrue(rows.next());
                assertEquals(42, rows.getInt(1));
            }
            kafka.start();
            try (var admin = Admin.create(Map.of("bootstrap.servers", kafka.getBootstrapServers()))) {
                var topic = new NewTopic("private-check", 1, (short) 1);
                admin.createTopics(List.of(topic)).all().get(30, TimeUnit.SECONDS);
                assertTrue(admin.listTopics().names().get(30, TimeUnit.SECONDS).contains(topic.name()));
            }
        }
    }
}
