package example;

public interface ProcessHandler<T> {
    void process(T event);
}
