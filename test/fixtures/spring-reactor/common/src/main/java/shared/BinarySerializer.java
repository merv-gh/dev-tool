package shared;
import org.apache.kafka.common.serialization.Serializer;
import java.nio.charset.StandardCharsets;

public class BinarySerializer implements Serializer<Event> {
    @Override
    public byte[] serialize(String topic, Event event) {
        byte[] bytes = (" " + event.order()).getBytes(StandardCharsets.UTF_8);
        bytes[0] = (byte) 0xff;
        return bytes;
    }
}
