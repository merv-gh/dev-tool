package example;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Table;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

@Entity
@Table(name="order_rows", schema="sales")
class OrderRow {
    @Column(name="state_code")
    private String state;

    public void setState(String value) {
        this.state = value;
    }
}

interface RowRepository extends JpaRepository<OrderRow, Long> {
    String UPDATE_ROW = "update sales.order_rows set state_code = :next where id = :id";

    @Query(value=UPDATE_ROW, nativeQuery=true)
    public abstract int changeState(@Param("next") String state, @Param("id") Long id);

    public abstract OrderRow save(OrderRow row);
}

public class OrderWrites {
    public void persistRow(RowRepository repository, OrderRow row, Long id) {
        row.setState("READY");
        repository.save(row);
        repository.changeState("SENT", id);
    }
}
