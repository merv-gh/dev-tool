package example;

import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api")
public class OrderController {
    @PostMapping("/orders")
    public void submitOrder(String body) {
        EventBridge.publishOrder(body);
    }
}
