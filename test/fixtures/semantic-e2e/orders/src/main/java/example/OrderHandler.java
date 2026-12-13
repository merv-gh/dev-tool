package example;

import org.springframework.stereotype.Service;

@Service
public class OrderHandler extends BaseHandler {
    @Override protected void doProcess(String event) {
        saveOrder(event);
    }

    private void saveOrder(String event) {}
}
