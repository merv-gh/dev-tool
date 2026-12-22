package com.acme.ship;

import com.acme.ship.api.ShipmentStatus;
import com.acme.ship.api.StatusChange;
import com.acme.ship.events.ShipmentSent;
import java.math.BigDecimal;
import java.util.Optional;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.kafka.core.KafkaTemplate;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;
import static org.mockito.ArgumentMatchers.*;

class ShipmentFlowTest {
    private final ShipmentRepository repository = mock(ShipmentRepository.class);
    @SuppressWarnings("unchecked")
    private final KafkaTemplate<String, ShipmentSent> broker = mock(KafkaTemplate.class);
    private final ShipmentService service = new ShipmentService(repository, null,
            new ShipmentEvents(broker, "ship.sent"), null);
    private final Shipment shipment = new Shipment(42L, "UPS", BigDecimal.ONE, "US", null);

    ShipmentFlowTest() {
        org.springframework.test.util.ReflectionTestUtils.setField(shipment, "id", 7L);
        when(repository.findById(7L)).thenReturn(Optional.of(shipment));
        when(repository.save(shipment)).thenReturn(shipment);
    }

    @Test void sent() {
        assertSame(shipment, service.changeStatus(7L, new StatusChange(ShipmentStatus.SENT, "ok")));
        var calls = inOrder(repository, broker);
        var payload = ArgumentCaptor.forClass(ShipmentSent.class);
        calls.verify(repository).findById(7L);
        calls.verify(broker).send(eq("ship.sent"), eq("42"), payload.capture());
        calls.verify(repository).save(shipment);
        assertEquals(7L, payload.getValue().shipmentId());
        assertEquals(42L, payload.getValue().orderId());
        assertEquals("UPS-7", payload.getValue().trackingNo());
    }

    @Test void returned() {
        assertSame(shipment, service.changeStatus(7L, new StatusChange(ShipmentStatus.RETURNED, "back")));
        verify(repository).save(shipment);
        verifyNoInteractions(broker);
    }

    @Test void delivered() {
        shipment.setStatus(ShipmentStatus.DELIVERED);
        assertThrows(IllegalStateException.class, () ->
                service.changeStatus(7L, new StatusChange(ShipmentStatus.SENT, "late")));
        verify(repository, never()).save(any(Shipment.class));
        verifyNoInteractions(broker);
    }
}
