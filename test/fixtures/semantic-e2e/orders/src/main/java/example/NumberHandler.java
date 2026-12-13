package example;

import org.springframework.stereotype.Service;

@Service
public class NumberHandler implements ProcessHandler<Integer> {
    @Override public void process(Integer number) { saveNumber(number); }
    private void saveNumber(Integer number) {}
}
