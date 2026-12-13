package dtprobe;

import java.lang.reflect.*;
import java.util.*;
import java.util.concurrent.CopyOnWriteArrayList;
import java.nio.file.*;
import java.nio.charset.StandardCharsets;
import java.net.*;
import java.time.Duration;
import com.fasterxml.jackson.databind.*;
import com.fasterxml.jackson.databind.node.*;
import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.Test;
import org.springframework.context.annotation.*;
import org.springframework.core.env.MapPropertySource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.SingleConnectionDataSource;
import org.springframework.kafka.core.*;
import org.springframework.kafka.test.EmbeddedKafkaKraftBroker;
import org.springframework.kafka.test.utils.KafkaTestUtils;
import org.apache.kafka.clients.consumer.Consumer;
import org.springframework.web.client.RestTemplate;
import org.springframework.http.client.SimpleClientHttpRequestFactory;

// Copied into disposable builds only. The coordinator compares the two reports.
public class DtBehaviorTest {
    final ObjectMapper json = new ObjectMapper();
    final List<Map<String,String>> requests = new CopyOnWriteArrayList<>();
    final AnnotationConfigApplicationContext context = new AnnotationConfigApplicationContext();
    final Map<String,Object> settings = new HashMap<>();
    final List<String> topics = new ArrayList<>();
    HttpServer http;
    JdbcTemplate db;
    KafkaTemplate<Object,Object> kafka;
    Consumer<byte[],byte[]> reader;
    JsonNode plan;
    String loopback;

    @EnableAspectJAutoProxy(proxyTargetClass=true)
    static class Proxies {}

    // Only import internal starters present in the indexed dependency closure.
    // Avoid Boot's global auto-configuration and application component scans.
    void configure() throws Exception {
        var loader=getClass().getClassLoader();
        Set<String> indexed=new HashSet<>(), imports=new LinkedHashSet<>();
        for(JsonNode name:plan.get("internal"))indexed.add(name.asText());
        var resources=loader.getResources("META-INF/spring/org.springframework.boot.autoconfigure.AutoConfiguration.imports");
        while(resources.hasMoreElements()){
            try(var in=resources.nextElement().openStream()){
                for(String line:new String(in.readAllBytes(),StandardCharsets.UTF_8).split("\n"))
                    imports.add(line.split("#",2)[0].trim());
            }
        }
        var legacy=loader.getResources("META-INF/spring.factories");
        while(legacy.hasMoreElements()){
            var factories=new Properties();
            try(var in=legacy.nextElement().openStream()){ factories.load(in); }
            for(String name:factories.getProperty("org.springframework.boot.autoconfigure.EnableAutoConfiguration","").split(","))
                imports.add(name.trim());
        }
        imports.retainAll(indexed);
        var sources=context.getEnvironment().getPropertySources();
        sources.remove("systemEnvironment");
        sources.remove("systemProperties");
        sources.addFirst(new MapPropertySource("probe",settings));
        context.register(Proxies.class);
        Set<Class<?>> beans=new LinkedHashSet<>();
        for(JsonNode entry:plan.get("entries"))beans.add(Class.forName(entry.get("type").asText()));
        for(JsonNode name:plan.get("implementations")){
            String type=name.asText();
            if(loader.getResource(type.replace('.','/')+".class")!=null)beans.add(Class.forName(type,false,loader));
        }
        // Plain, non-Boot projects can have unannotated collaborators.
        if(imports.isEmpty() && !plan.get("boot").asBoolean()){
            for(JsonNode name:plan.get("aspects"))beans.add(Class.forName(name.asText()));
            var queue=new ArrayList<>(beans);
            for(int i=0;i<queue.size();i++){
                for(var ctor:queue.get(i).getDeclaredConstructors())for(Class<?> dep:ctor.getParameterTypes())
                    if(indexed.contains(dep.getName())&&!dep.isInterface()&&!Modifier.isAbstract(dep.getModifiers())&&beans.add(dep))queue.add(dep);
            }
        }
        for(Class<?> bean:beans)context.register(bean);
        for(String name:imports)context.register(Class.forName(name,false,loader));
        context.refresh();
    }

    void singleton(String name,Object value){
        context.getBeanFactory().registerSingleton(name,value);
    }

    String bytes(byte[] value){
        return value==null?null:Base64.getEncoder().encodeToString(value);
    }

    void reset(){
        if(db==null)return;
        for(JsonNode table:plan.get("tables"))db.execute("truncate table "+table.asText()+" restart identity");
        for(JsonNode seed:plan.get("seeds")){
            Object[] values=json.convertValue(seed.get("values"),Object[].class);
            db.update(seed.get("sql").asText(),values);
        }
        db.execute("truncate dt_observed");
    }

    Object input(Class<?> type, boolean valid, int depth) throws Exception {
        if (depth>3) throw new IllegalArgumentException("Recursive input");
        if(type==String.class)return valid?"dt-order-42":"";
        if(type==int.class||type==Integer.class)return valid?42:0;
        if(type==long.class||type==Long.class)return valid?42L:0L;
        if(type==boolean.class||type==Boolean.class)return valid;
        if(type==UUID.class)return new UUID(0,valid?42:0);
        if(type.isEnum())return type.getEnumConstants()[0];
        if(type.isRecord()){
            RecordComponent[] fields=type.getRecordComponents();
            Class<?>[] types=new Class<?>[fields.length];
            Object[] args=new Object[fields.length];
            for(int i=0;i<fields.length;i++){
                types[i]=fields[i].getType();
                args[i]=input(types[i],valid,depth+1);
            }
            return type.getDeclaredConstructor(types).newInstance(args);
        }
        throw new IllegalArgumentException("Unsupported input "+type.getName());
    }

    void observe(ObjectNode item) throws Exception {
        ObjectNode effects=item.putObject("effects");
        for(JsonNode k:plan.get("required"))effects.putArray(k.asText());
        if(kafka!=null)kafka.flush();
        long start=System.nanoTime(),quiet=start;
        int previous=-1;
        while(System.nanoTime()-quiet<500_000_000L){
            if(reader==null) Thread.sleep(50);
            else for(var r:reader.poll(Duration.ofMillis(100))){
                ObjectNode message=((ArrayNode)effects.get("kafka "+r.topic())).addObject();
                message.put("key",bytes(r.key())).put("value",bytes(r.value()));
                ArrayNode headers=message.putArray("headers");
                for(var h:r.headers())headers.addObject().put("key",h.key()).put("value",bytes(h.value()));
                quiet=System.nanoTime();
            }
            int size=requests.size()+(db==null?0:db.queryForObject("select count(*) from dt_observed",Integer.class));
            if(size!=previous){quiet=System.nanoTime();previous=size;}
            if(System.nanoTime()-start>10_000_000_000L)throw new IllegalStateException("No quiet window");
        }
        item.put("quietMs",(System.nanoTime()-quiet)/1_000_000L);
        if(db!=null){
            for(var change:db.queryForList("select relation, payload::text from dt_observed order by seq")){
                String key="table "+change.get("relation");
                if(!effects.has(key))throw new IllegalStateException("Unexpected database write");
                ((ArrayNode)effects.get(key)).add(json.readTree((String)change.get("payload")));
            }

        }
        for(var request:requests){
            String key="http "+request.get("method")+" "+request.getOrDefault("host","")+request.get("path").split("[?]",2)[0];
            if(!effects.has(key))throw new IllegalStateException("Unexpected HTTP request");
            ((ArrayNode)effects.get(key)).add(json.valueToTree(request));
        }
        requests.clear();
    }

    @Test public void replay() throws Exception {
        String spec=System.getenv("DT_PROBE_PLAN");
        plan=spec.startsWith("{")?json.readTree(spec):json.readTree(Path.of(spec).toFile());
        plan.get("settings").fields().forEachRemaining(e->settings.put(e.getKey(),e.getValue().asText()));
        ObjectNode report=json.createObjectNode().put("version",1).put("nonce",System.getenv("DT_EFFECT_NONCE"));
        ArrayNode cases=report.putArray("cases");
        SingleConnectionDataSource source=null;
        EmbeddedKafkaKraftBroker broker=null;
        DefaultKafkaProducerFactory<Object,Object> factory=null;
        try {
            if(plan.get("tables").size()>0){
                source=new SingleConnectionDataSource(System.getenv("DT_PROBE_JDBC"),System.getenv("DT_PROBE_USER"),System.getenv("DT_PROBE_PASSWORD"),true);
                db=new JdbcTemplate(source);
                singleton("jdbcTemplate",db);
                singleton("dataSource",source);
                singleton("transactionManager",new org.springframework.jdbc.datasource.DataSourceTransactionManager(source));
            }
            if(plan.get("http").asBoolean()){
                http=HttpServer.create(new InetSocketAddress("127.0.0.1",0),0);
                http.createContext("/",x->{
                    Map<String,String> request=new HashMap<>();
                    request.put("method",x.getRequestMethod());
                    request.put("path",x.getRequestURI().toString());
                    request.put("body",new String(x.getRequestBody().readAllBytes(),StandardCharsets.UTF_8));
                    String host=x.getRequestHeaders().getFirst("X-Dt-Probe-Authority");
                    if(host!=null)request.put("host",host);
                    requests.add(request);
                    x.sendResponseHeaders(204,-1);x.close();
                });
                http.start();
                loopback="http://127.0.0.1:"+http.getAddress().getPort();
                singleton("probeBase",loopback);
                RestTemplate rest=new RestTemplate(new SimpleClientHttpRequestFactory(){
                    @Override public org.springframework.http.client.ClientHttpRequest createRequest(URI uri, org.springframework.http.HttpMethod method) throws java.io.IOException {
                        if(uri.getRawUserInfo()!=null || uri.getHost()==null)throw new java.io.IOException("Invalid probe URI");
                        String path=uri.getRawPath()+(uri.getRawQuery()==null?"":"?"+uri.getRawQuery());
                        var local=super.createRequest(URI.create(loopback+path),method);
                        if(!uri.getRawAuthority().equals(URI.create(loopback).getRawAuthority()))
                            local.getHeaders().set("X-Dt-Probe-Authority",uri.getRawAuthority());
                        return local;
                    }
                });
                singleton("restTemplate",rest);
            }
            for(JsonNode topic:plan.get("topics"))topics.add(topic.asText());
            if(!topics.isEmpty()){
                broker=new EmbeddedKafkaKraftBroker(1,1,topics.toArray(new String[0]));
                broker.brokerProperty("auto.create.topics.enable","false");
                broker.afterPropertiesSet();
                var producer=KafkaTestUtils.producerProps(broker);
                for(String side:List.of("key","value")){
                    String key="spring.kafka.producer."+side+"-serializer";
                    producer.put(side+".serializer",settings.getOrDefault(key,org.apache.kafka.common.serialization.StringSerializer.class));
                }
                settings.forEach((key,value)->{
                    String prefix="spring.kafka.producer.properties.";
                    if(key.startsWith(prefix+"spring.json."))producer.put(key.substring(prefix.length()),value);
                });
                producer.put("max.block.ms",5000);
                factory=new DefaultKafkaProducerFactory<>(producer);
                var consumer=KafkaTestUtils.consumerProps("dt-probe","false",broker);
                for(String side:List.of("key","value"))
                    consumer.put(side+".deserializer",org.apache.kafka.common.serialization.ByteArrayDeserializer.class);
                reader=new DefaultKafkaConsumerFactory<byte[],byte[]>(consumer).createConsumer();
                broker.consumeFromAllEmbeddedTopics(reader);
                kafka=new KafkaTemplate<>(factory);
                singleton("kafkaTemplate",kafka);
                singleton("producerFactory",factory);
            }
            configure();
            for(JsonNode target:plan.get("entries")){
                Class<?> type=Class.forName(target.get("type").asText());
                Object instance=context.getBean(type);
                Method method=Arrays.stream(type.getDeclaredMethods()).filter(m->m.getName().equals(target.get("method").asText())&&!m.isSynthetic()).reduce((a,b)->{throw new IllegalStateException("Overload");}).orElseThrow();
                if(!Modifier.isPublic(method.getModifiers())||Modifier.isStatic(method.getModifiers()))throw new IllegalStateException("Expected public instance method");
                for(boolean valid:new boolean[]{true,false}){
                    reset();
                    Object[] args=new Object[method.getParameterCount()];
                    for(int i=0;i<args.length;i++)args[i]=input(method.getParameterTypes()[i],valid,0);
                    ObjectNode item=cases.addObject().put("id","probe-"+cases.size());
                    ObjectNode action=item.putObject("action");
                    action.put("method",method.toGenericString());
                    action.set("input",json.valueToTree(args));
                    try{action.set("returned",json.valueToTree(method.invoke(instance,args)));}
                    catch(InvocationTargetException e){
                        if(!(e.getCause() instanceof IllegalArgumentException))throw e;
                        action.put("threw",e.getCause().getClass().getName());
                    }
                    observe(item);
                }
            }
            json.writeValue(Path.of(System.getenv("DT_EFFECT_OUTPUT")).toFile(),report);
        } finally {
            context.close();
            if(http!=null)http.stop(0);
            if(source!=null)source.destroy();
            if(reader!=null)reader.close();
            if(factory!=null)factory.destroy();
            if(broker!=null)broker.destroy();
        }
    }
}
