import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.util.UUID;

// The trace key is generated here, never supplied by the caller. PostgreSQL
// records the same key with the completed statement and its bind parameter.
public final class Orders {
    private Orders() {}

    static String lookup(int orderId, String requestId) throws Exception {
        String sql = "/*dt:" + requestId + "*/ SELECT status, carrier, destination FROM sales.orders WHERE id = ?";
        try (Connection db = DriverManager.getConnection(System.getenv("JDBC_URL"), "desk", System.getenv("DESK_PASSWORD"));
             PreparedStatement statement = db.prepareStatement(sql)) {
            statement.setInt(1, orderId);
            try (ResultSet row = statement.executeQuery()) {
                if (!row.next()) return null;
                return "{\"status\":\"" + row.getString("status")
                    + "\",\"carrier\":\"" + row.getString("carrier")
                    + "\",\"destination\":\"" + row.getString("destination") + "\"}";
            }
        }
    }

    static void send(HttpExchange exchange, int status, String type, String body) throws java.io.IOException {
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        exchange.getResponseHeaders().set("Content-Type", type + "; charset=utf-8");
        exchange.getResponseHeaders().set("Cache-Control", "no-store");
        exchange.sendResponseHeaders(status, bytes.length);
        exchange.getResponseBody().write(bytes);
        exchange.close();
    }

    public static void main(String[] args) throws Exception {
        String html = Files.readString(Path.of(args[0]));
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", exchange -> {
            String path = exchange.getRequestURI().getPath();
            if (!"GET".equals(exchange.getRequestMethod())) {
                send(exchange, 405, "text/plain", "GET required");
            } else if (path.matches("/orders/(42|73)")) {
                send(exchange, 200, "text/html", html);
            } else if (path.matches("/api/orders/(42|73)")) {
                try {
                    String requestId = UUID.randomUUID().toString();
                    int id = Integer.parseInt(path.substring(path.lastIndexOf('/') + 1));
                    String body = lookup(id, requestId);
                    exchange.getResponseHeaders().set("X-Request-Id", requestId);
                    send(exchange, body == null ? 404 : 200, "application/json", body == null ? "{}" : body);
                } catch (Exception error) {
                    error.printStackTrace();
                    send(exchange, 500, "text/plain", "Lookup failed");
                }
            } else send(exchange, 404, "text/plain", "Missing order");
        });
        server.start();
        System.out.println("http://127.0.0.1:" + server.getAddress().getPort());
    }
}
