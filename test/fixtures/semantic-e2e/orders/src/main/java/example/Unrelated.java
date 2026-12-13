package example;

public class Unrelated {
    public void process(String event) { unrelatedSink(event); }
    private void unrelatedSink(String event) {}
}
