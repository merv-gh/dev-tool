package starter;
import org.aspectj.lang.annotation.*;
import shared.Audit;

@Aspect
public class OrderAspect {
    private final Audit audit;
    public OrderAspect(Audit audit) { this.audit = audit; }

    @AfterReturning(pointcut = "@annotation(starter.Tracked)", returning = "order")
    public void onSuccess(String order) {
        audit.record(order);
    }
}
