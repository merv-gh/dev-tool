package dtprobe;

import java.util.*;
import org.springframework.boot.SpringApplication;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.core.env.MapPropertySource;
import org.springframework.web.client.RestTemplate;
import com.fasterxml.jackson.databind.JsonNode;

// Compiled only when an application entry exists. Let Boot create the real
// producer factory, transaction manager, connection pool and migration runners.
final class DtBoot {
    static ConfigurableApplicationContext start(String name, JsonNode database, String broker,
                                                String registry, RestTemplate rest) throws Exception {
        Map<String,Object> props=new HashMap<>();
        if(DtBoot.class.getResource("/schema.sql")!=null)props.put("spring.sql.init.mode","always");
        props.put("spring.datasource.hikari.maximum-pool-size","3");
        props.put("spring.datasource.hikari.minimum-idle","0");
        props.put("server.address","127.0.0.1");
        props.put("management.server.address","127.0.0.1");
        props.put("server.port","0");
        props.put("management.server.port","0");
        props.put("spring.kafka.listener.auto-startup","false");
        for(String key:List.of("", "producer.", "consumer.", "streams.", "admin.")){
            props.put("spring.kafka."+key+"bootstrap-servers",broker);
            props.put("spring.kafka."+key+"properties[bootstrap.servers]",broker);
            props.put("spring.kafka."+key+"properties[schema.registry.url]",registry);
            props.put("spring.kafka."+key+"properties[security.protocol]","PLAINTEXT");
        }
        String jdbc=database==null?"jdbc:postgresql://127.0.0.1:1/unavailable":database.get("jdbcUrl").asText();
        for(String key:List.of("datasource","flyway","liquibase")){
            String prefix="spring."+key+".";
            props.put(prefix+"url",jdbc);
            props.put(prefix+(key.equals("datasource")?"username":"user"),database==null?"unused":database.get("user").asText());
            props.put(prefix+"password",database==null?"unused":database.get("password").asText());
        }
        props.put("spring.datasource.hikari.jdbc-url",jdbc);
        props.put("spring.datasource.driver-class-name","org.postgresql.Driver");
        SpringApplication app=new SpringApplication(Class.forName(name));
        app.setRegisterShutdownHook(false);
        app.addInitializers(ctx->{
            ctx.getEnvironment().getPropertySources().addFirst(new MapPropertySource("dtScratch",props));
            if(rest!=null)ctx.getBeanFactory().registerSingleton("dtRestTemplate",rest);
        });
        return app.run();
    }
}
