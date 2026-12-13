package example;

public abstract class BaseHandler implements ProcessHandler<String> {
    public void process(String event) {
        if (event != null) doProcess(event);
    }

    protected abstract void doProcess(String event);
}
