package example;

import java.util.List;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;

@Component
public class HandlerStarter {
    @Autowired private ProcessHandler<String> handler;

    @Autowired private List<ProcessHandler<String>> handlers;

    public void broadcast(String payload) {
        for (ProcessHandler<String> next : handlers) next.process(payload);
    }

    public void receive(String payload) {
        handler.process(payload);
    }
}
