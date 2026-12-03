# Contrato operativo Android → Integrador

Actualizado 03/12/2026. Fuente: MainActivity.java (puente nativo), order-availability.js, app.js y chat-image-contract.js de la rama release/pollos-b3-playstore-v1. Describe el cliente observado, no certifica el servidor ni sustituye su contrato. TU VERSO e Integrador quedan fuera del alcance de edición.

## Arquitectura
Android Java + WebView local → HTTPS/WSS al Integrador (https://integrador.integra-b2g.com) → integración S2S con TU VERSO (MOBILE_APP). El APK no contiene bearer S2S. appId: com.integrab2g.pollosb3. El Integrador es autoridad de configuración comercial; el cliente conserva contexto y comprueba respuestas. Excepción de medios: imágenes firmadas del agente en https://api.tuverso.integra-b2g.com, sin credencial S2S.

## Inventario de rutas efectivamente observadas
Prefijo /api/v1/mobile; I = interactionId; S = storeId; A = appId. Las operaciones corresponden al puente Java, salvo config y notifications (fetch de JS). Los cuerpos exactos se deben mantener sincronizados con los validadores Java y JS, no deducirlos de nombres de rutas.

| Método y ruta | Operación / finalidad |
|---|---|
| GET /config?appId=A | Configuración publicada, catálogo, sedes, horarios, métodos, temporizadores |
| GET /notifications?appId=A | Notificaciones publicadas |
| GET /stores/S/agent-availability?appId=A | AGENT_AVAILABILITY: verificar agente antes de selección |
| POST /fulfillment/resolve | DELIVERY_QUOTE: appId, mode=delivery, sede y destino; cotización |
| POST /reservations/quote | Cotización de reserva programada, puente nativo separado |
| POST /orders/availability | POST: mecanismo de validación de disponibilidad, clave idempotente |
| GET /orders/availability/{validationId} | GET: seguimiento con validationToken ordv1_... |
| POST /interactions | INTERACTION_CREATE: crear interacción, no equivale a aceptación |
| POST /interactions/I/message | INTERACTION_MESSAGE (FORM) o INTERACTION_CHAT_TEXT (TEXT) |
| GET /interactions/I/status?appId=A&storeId=S | INTERACTION_STATUS: decisión y mensajes verificados |
| POST /interactions/I/payment | INTERACTION_PAYMENT: iniciar espera de pago |
| GET /interactions/I/payment?appId=A&storeId=S | INTERACTION_PAYMENT_STATUS |
| POST /interactions/I/payment-receipt/upload?appId=A&storeId=S | INTERACTION_RECEIPT_UPLOAD: binario JPG/PNG hasta 4 MiB |
| POST /interactions/I/payment-receipt | INTERACTION_PAYMENT_FORM: FORM con comprobante firmado |
| POST /interactions/I/chat-image?appId=A&storeId=S | INTERACTION_CHAT_IMAGE: binario application/octet-stream hasta 5 MiB |
| POST /interactions/I/device | INTERACTION_DEVICE: appId, storeId, fcmToken personal |
| POST /interactions/I/cancel | INTERACTION_CANCEL: appId, storeId, reason (default MODIFY) |
| POST /interactions/I/communication-close | INTERACTION_COMMUNICATION_CLOSE: appId, storeId, reason |
| POST /orders/I/survey | ORDER_SURVEY: encuesta opcional |
| WSS /interactions/I/events/ws?appId=A&storeId=S | Aviso de cambios, despertar lectura autenticada |
| GET /images/{path} | Recursos de catálogo publicados |
| GET /payment-receipts/images/{uuid}?s={firma} | Comprobante firmado |

Fuera del prefijo: GET /health/ready y GET /health/live. No confundir /message (singular) con /form ni usar GET para fulfillment o reservations/quote. La presencia de una operación en el puente no garantiza que todos los recorridos actuales la invoquen.

## Identidad, autenticación y transporte
- Creación: Idempotency-Key UUID persistido antes de I/O; misma clave para recuperar creación incierta. Respuesta 200/201 con interactionId UUID, storeId coincidente, externalReference mobile: y estado permitido. Android conserva PENDING hasta verificar decisión comercial.
- Interacciones existentes: X-Order-Access-Key = clave de creación; appId/storeId delimitan ámbito. Mutaciones con clave propia cuando el contrato la exige (FORM, texto, imagen, comprobante, encuesta); nunca reutilizar la clave de acceso como clave de mensaje.
- JSON para cuerpos estructurados; carga binaria separada para medios. Java valida alcance, formato y límites antes de red. No almacenar firmas ni claves en logs; no enviar PII en diagnóstico.
- WSS usa X-Order-Access-Key como header, no query; identidad por interacción/sede/app. Evento despierta GET autenticado; no es aprobación. Coalescer lecturas concurrentes y priorizar chat/decisiones sin duplicar POST. Ante timeout incierto consultar estado y conservar identidad/clave.

## Flujo de pedidos
1. Obtener configuración; elegir modalidad y sede habilitada. Delivery calcula candidatos y conserva cotización de sede aprobada. Recojo no cobra delivery. Reserva usa fecha/hora de Lima y cotización específica.
2. Verificar disponibilidad de agente según política publicada. No inventar sede ni disponibilidad ante fallo.
3. Crear interacción, guardar ACK; enviar primer FORM por /message. Ejemplo conceptual: {"appId":"com.integrab2g.pollosb3","storeId":"<UUID>","type":"FORM","form":{"title":"VALIDACIÓN DE PEDIDO","subtitle":"Confirmar disponibilidad para delivery","fields":[{"variable":"<campo del contrato>","value":"<valor>"}]}}. Ejemplo incompleto: Java y JS validan campos y cantidad según modalidad; admiten el orden histórico y el nuevo. Ver [FORM vigente](FORM_OPERACION_VIGENTE.md). Usar constructores existentes.
4. Títulos: VALIDACIÓN DE PEDIDO, VALIDACIÓN DE RECOJO, VALIDACIÓN DE RESERVA. ACK del FORM no equivale a aprobación. GET /status verifica mensajes del agente; el intérprete acepta aceptar/acepto/aceptado/aceptada y rechazar/rechazado/rechazada, normalizando mayúsculas, espacios y puntuación final . !. Otros mensajes no avanzan.
5. Temporizador de aceptación tras ACK; orderAcceptance.enabled/minutes de config. Último valor observado previamente 2 minutos, no constante. Si deshabilitado, política local tras ACK, no mensaje ficticio.
6. Seleccionar método publicado. Efectivo no requiere imagen ni significa cobro. Para comprobante, subir JPG/PNG (4 MiB), verificar URL firmada y enviar segundo FORM. /message para recojo o efectivo; /payment-receipt para flujo de comprobante correspondiente. Títulos PAGO RECOJO - ..., PAGO AL RECIBIR, PAGO REALIZADO - ..., PAGO DE RESERVA - ...; respetar validadores.
7. Baseline de mensajes previo al segundo FORM para que el primer aceptar no confirme pago. Espera posterior al ACK según paymentTimeEnabled/paymentWaitMinutes (último valor observado 10 minutos). Bypass de pago deshabilitado necesita certificación de cierre.
8. Confirmación, archivo de interacción, historial, canasta limpia, nuevo pedido independiente, seguimiento y encuesta opcional.

## Chat bidireccional
Solo después de aprobación comercial verificada y mientras conversación no CLOSED/RESOLVED ni cierre confirmado. Selección por interactionId, incluyendo pedidos archivados; un envío en curso por interacción.
- Texto: POST /message, body {"appId":"com.integrab2g.pollosb3","storeId":"<UUID>","type":"TEXT","text":"Hola"}. Máximo 8000 caracteres; sin controles prohibidos. ACK 200/201, interactionId coincidente, delivered=true, type=TEXT y messageId UUID.
- Imagen cliente: JS pasa base64 al puente, Java decodifica y transmite bytes (12 bytes mínimo, 5 MiB máximo), application/octet-stream, no JSON base64 por red. ACK 200, delivered=true, type=IMAGE, interactionId coincidente, messageId e imageId UUID. No confundir con comprobante.
- Imagen agente: proyección desde mensajes verificados type=IMAGE e imageUrl; solo https://api.tuverso.integra-b2g.com/api/v1/mobile-agent-images/{UUID}/{UUID}?s={64 hex}, sin usuario, contraseña, fragmento ni otros parámetros; máximo 520 caracteres URL. Ampliación local. No abrir URL arbitraria.
- Orden cronológico, mensajes nuevos abajo, vibración y badge según UI. No afirmar confirmación de lectura/escritura sin verificar contrato y pruebas. delivered es ACK del contrato, no prueba de lectura humana.

## Cierre y recuperación
El código Java y JS únicamente admiten CLIENT_CANCELLED y ORDER_DELIVERED para communication-close. Causas de negocio (rechazo, expiración de aceptación/pago, cambio de sede) deben mapearse a razón admitida; no enviar FIRST_REJECTED como razón de protocolo. No se ha certificado cada mapeo.
Cuerpo: {"appId":"com.integrab2g.pollosb3","storeId":"<UUID>","reason":"CLIENT_CANCELLED"}.
ACK 200, interactionId coincidente, communicationStatus=CLOSED; CLIENT_CANCELLED exige además status=CANCELLED. 409 no es cierre confirmado. Outbox persistente, recuperación al iniciar, volver a foreground o recuperar red; revisión cada 30 s, reintentos desde 15 s hasta 300 s, prioridad cancelación. No eliminar pendiente sin ACK. El aviso visible al agente en TU VERSO requiere verificación del lado servidor.
Mantener historial y aislar cada pedido. No habilitar chat cerrado tras reinicio.

## Diagnóstico y operación
PowerShell (solo lectura, no crea pedidos):
```powershell
$base = 'https://integrador.integra-b2g.com'
$app = 'com.integrab2g.pollosb3'
Invoke-RestMethod "$base/api/v1/mobile/config?appId=$app" | Select-Object orderAcceptance,paymentTimeEnabled,paymentWaitMinutes
Invoke-WebRequest "$base/health/live" -UseBasicParsing
$adb = "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe"
& $adb logcat -d -v time | Select-String 'B3OrderTrace|B3TrafficAudit|B3FormAudit|B3PaymentTrace|COMMUNICATION_CLOSE_REQUEST|communication close confirmed|communication close pending'
```
400: revisar contrato; 409: disponibilidad/conflicto/cierre no confirmado según operación; 429: presupuesto de tráfico y espera; 503/red: servicio no disponible, recuperar sin duplicar mutaciones. No interpretar cualquier 200 como éxito: verificar campos del ACK. No publicar cuerpos con datos personales.

## Verificación pendiente
Esta actualización es documental; no ejecuta pedidos ni pruebas de producción. Pendientes de certificación: imágenes en ambos sentidos, expiraciones, mapeos de cierre, 409, reconexión/reinicio, pago sin espera, aislamiento simultáneo, estados de lectura/escritura si existen. Contrastar contratos del servidor antes de cambiarlos. Los ejemplos son ilustrativos y no credenciales reales.

## Confirmación posterior del usuario
El usuario confirmó que el envío Android → TU VERSO y la recepción TU VERSO → Android se solucionaron antes de la preparación de Play Store. No implica certificación de la nueva compilación Release, zoom, recuperación, tamaños o pruebas simultáneas; repetir casos en RELEASE_TESTING.md. La API y el Integrador no fueron modificados en esta rama.
