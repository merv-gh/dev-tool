package shop;

import com.sun.net.httpserver.HttpServer;
import java.net.*;
import java.nio.file.*;
import java.time.Duration;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.*;
import java.util.concurrent.CopyOnWriteArrayList;
import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.Test;
import org.springframework.aop.aspectj.annotation.AspectJProxyFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.SingleConnectionDataSource;
import org.springframework.kafka.core.*;
import org.springframework.kafka.test.EmbeddedKafkaKraftBroker;
import org.springframework.kafka.test.utils.KafkaTestUtils;
import org.springframework.web.client.RestTemplate;
import starter.OrderAspect;
import shared.Audit;
import static org.junit.jupiter.api.Assertions.*;

class EffectsTest {
    @Test void onlySuccessfulProxyCallEmits() throws Exception {
        var pg = URI.create(System.getenv("DT_TEST_PG_URL"));
        var credentials = pg.getUserInfo().split(":",2);
        var source = new SingleConnectionDataSource("jdbc:postgresql://" + pg.getHost() + ":" + pg.getPort() + pg.getPath(),
                credentials[0], credentials[1], true);
        var http = HttpServer.create(new InetSocketAddress("127.0.0.1",0),0);
        List<Map<String,String>> requests = new CopyOnWriteArrayList<>();
        http.createContext("/", exchange -> {
            requests.add(Map.of("method",exchange.getRequestMethod(),"path",exchange.getRequestURI().toString(),
                    "body",new String(exchange.getRequestBody().readAllBytes(),StandardCharsets.UTF_8)));
            exchange.sendResponseHeaders(204,-1);
            exchange.close();
        });
        http.start();
        var broker = new EmbeddedKafkaKraftBroker(1,1,"orders.audit");
        try {
            var jdbc = new JdbcTemplate(source);
            jdbc.execute("create temporary table audit_log(order_id text)");
            broker.afterPropertiesSet();
            var factory = new DefaultKafkaProducerFactory<String,String>(KafkaTestUtils.producerProps(broker));
            try (var consumer = new DefaultKafkaConsumerFactory<Integer,String>(
                    KafkaTestUtils.consumerProps("verify","false",broker)).createConsumer()) {
                broker.consumeFromAllEmbeddedTopics(consumer);
                var kafka = new KafkaTemplate<>(factory);
                var audit = new Audit(jdbc,kafka,new RestTemplate(),"http://127.0.0.1:"+http.getAddress().getPort());
                var proxy = new AspectJProxyFactory(new Orders());
                proxy.addAspect(new OrderAspect(audit));
                Orders orders = proxy.getProxy();
                var mapper = new ObjectMapper();
                var cases = mapper.createArrayNode();
                for (String id : List.of("self","invalid","success")) {
                    String input = id.equals("self") ? "internal" : id.equals("invalid") ? "" : "external";
                    var item = cases.addObject().put("id",id);
                    var action = item.putObject("action").put("input",input);
                    assertEquals(0,jdbc.queryForObject("select count(*) from audit_log",Integer.class));
                    try {
                        action.put("returned",id.equals("self") ? orders.selfCall(input) : orders.place(input));
                    } catch (IllegalArgumentException ex) {
                        action.put("threw",ex.getClass().getSimpleName());
                    }
                    kafka.flush();
                    var effects = item.putObject("effects");
                    var messages = effects.putArray("kafka orders.audit");
                    long start = System.nanoTime(), quiet = start;
                    while (System.nanoTime()-quiet < 500_000_000L) {
                        for (var message : consumer.poll(Duration.ofMillis(100))) {
                            assertEquals("orders.audit",message.topic());
                            var actual = messages.addObject().put("value",message.value());
                            actual.set("key",mapper.valueToTree(message.key()));
                            quiet = System.nanoTime();
                        }
                        assertTrue(System.nanoTime()-start < 10_000_000_000L);
                    }
                    item.put("quietMs",(System.nanoTime()-quiet)/1_000_000L);
                    var changes = effects.putArray("table audit_log");
                    for (String value : jdbc.queryForList("select order_id from audit_log",String.class))
                        changes.addObject().put("op","insert").putNull("before").putObject("after").put("order_id",value);
                    effects.set("http POST /record",mapper.valueToTree(requests));
                    requests.clear();
                    jdbc.execute("truncate audit_log");
                }
                var expected = mapper.readTree(getClass().getResourceAsStream("/dt-effects.json")).get("cases");
                var output = System.getenv("DT_EFFECT_OUTPUT");
                if (output != null) {
                    var report = mapper.createObjectNode().put("version",1).put("nonce",System.getenv("DT_EFFECT_NONCE"));
                    report.set("cases",cases);
                    mapper.writeValue(Path.of(output).toFile(),report);
                    // The coordinator owns assertions in this mode. Keep ordinary Maven runs self-checking.
                    return;
                }
                for (int i=0;i<cases.size();i++) {
                    assertEquals(expected.get(i).get("action"),cases.get(i).get("action"));
                    assertEquals(expected.get(i).get("effects"),cases.get(i).get("effects"));
                }
            } finally {factory.destroy();}
        } finally {http.stop(0);source.destroy();broker.destroy();}
    }
}
