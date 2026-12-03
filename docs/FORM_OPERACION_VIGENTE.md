# FORM y operación vigente — Android Pollos B3

Fecha: 03/12/2026. Base funcional documentada: 48b1a6e. Rama release/pollos-b3-playstore-v1. Estado: implementado en código, no certificado en dispositivo tras el último cambio.

## Orden de campos emitido

| Modalidad | FORM 1 | FORM 2 |
|---|---|---|
| Delivery inmediato | Dirección y referencia; filas de productos; Subtotal | N.º de pedido; Dirección; Pedido; Subtotal; Delivery; Total |
| Delivery programado | Fecha; Dirección y referencia; filas de productos; Subtotal | Fecha; N.º de pedido; Dirección; Pedido; Subtotal; Delivery; Total |
| Recojo inmediato | Cliente; Celular; Tienda de recojo; Modalidad; Productos; Subtotal | N.º de pedido; Tienda de recojo; Modalidad; Pedido; Subtotal; Total |
| Recojo programado | Cliente; Celular; Tienda de recojo; Modalidad; Fecha y hora; Productos; Subtotal | N.º de pedido; Tienda de recojo; Modalidad; Fecha y hora; Pedido; Subtotal; Total |

Efectivo añade Paga con y Vuelto al final; Yape/Plin adjuntan comprobante firmado. Dirección incluye referencia cuando existe. No se añadió Observaciones como campo independiente. Identidad de delivery viaja en customer de la interacción, no se duplica en FORM 1. Títulos y nombres técnicos se conservan. Máximo 10 campos, variable 80 y valor 500 caracteres. Delivery agrupa excedentes en Productos restantes: máximo 8 filas de producto inmediato o 7 programado. Fecha programada se conserva del primer formulario.

## Implementación y compatibilidad

- app.js: constructores delivery, referencia y agrupación.
- pickup-order-contract.js: constructores recojo.
- order-availability.js y MainActivity.java: validación del orden nuevo e histórico; la normalización nativa es para validar, no para cambiar el payload transmitido.
- Mantener claves idempotentes, UUID, ACK, baseline de pago y cierre. No modificar otros servicios.

## Rendimiento y seguimiento

Catálogo publicado, categorías dinámicas, refresco pasivo de promociones con límite de 15 s y reutilización de 30 s. WSS por interacción, fallback de chat 30 s saludable / 12 s degradado; seguimiento de pedidos confirmados cuando no hay socket de checkout prioritario. No garantizar latencia sin medición. Previews de chat limitadas por cantidad y tamaño de texto base64; liberar borradores y comprobantes por pedido. Conservar GPS nativo y persistencia existente.

## Evidencia y pendientes

Build Debug limpio anterior a cambios FORM: 10/10 preflight, APK observado 8.87 MiB. No extrapolar a la revisión actual. Sintaxis JS revisada en cambios recientes; compilación Java y pruebas integrales pendientes. Ejecutar matriz RELEASE_TESTING.md, incluyendo recuperación de pedidos históricos y casos de agrupación. La suite histórica puede contener fixtures de orden anterior: corregir sin eliminar pruebas. Pendientes Google Play: firma, identidad, URLs legales, eliminación efectiva, Firebase, 16 KiB, advertencias SDK/Kotlin y ficha. No se ha publicado la app.
