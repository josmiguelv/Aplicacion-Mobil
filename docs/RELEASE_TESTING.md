# Certificación candidata — todos los casos pendientes salvo evidencia registrada

Ejecutar con app de prueba autorizada, no con clientes reales ni transferencias reales. Registrar dispositivo, API, versión, fecha, resultado y logs sanitizados. Probar APK release firmado e instalación desde Play interno (certificado diferente). Requisitos: Android 7/24, 13/33, 15/35 y 16/36; dispositivo físico, teclado, gestos/barras, pantalla pequeña y emulador 16 KiB. Validar sin permisos de GPS/avisos y sin red.

| Caso | Resultado exigido |
|---|---|
| Inicio/catálogo, splash y arte | Sin imágenes rotas, sin congelación, retry offline |
| Delivery y recojo inmediato/programado | Disponibilidad, precio, horario y sede correctos; sin datos ficticios |
| Aceptar/rechazar/expirar FORM 1 | ACK real; temporizador configurado; sin duplicados |
| Efectivo/Yape/Plin, comprobante | FORM 2, ACK y vencimiento independiente; no cobro real |
| Bypass temporizadores y cambio de sede | Transición y cierre válidos según config |
| Dos celulares/pedidos simultáneos | Identidad, estado, chat y pagos aislados |
| Chat texto e imágenes ambos sentidos | JPEG/PNG/WebP, tamaños límite, vista, ampliación, historial |
| Cierre y entrega | Bloqueo de escritura, ACK confirmado, retry 409/503 según contrato |
| Reinicio, background y pérdida de red | Recuperar sesiones/estados sin duplicar pedidos o mensajes |
| Login Google y teléfono/invitado | Identidad correcta; teléfono sin SMS no prueba titularidad |
| Notificaciones | Opt-in marketing separado del estado de pedido; permiso denegado respetado |
| Privacidad y eliminación | URLs públicas reales, solicitud efectiva, datos locales diferenciados |
| Android 15/16 | Barra de estado y navegación, corte de pantalla, teclado de chat, botón atrás |
| Accesibilidad | TalkBack, tamaño de fuente, contraste, botones y foco |
| Seguridad | HTTPS, WebView no depurable Release, firma, manifest fusionado, sin secretos |
| 16KiB | Revisar AAB y APKs derivados; ejecutar en dispositivo/emulador compatible |
| Rendimiento | Medir inicio, chat, imágenes grandes, memoria, ANR y batería |
| Ficha Play | Capturas reales sin PII, textos aprobados, política y soporte vigentes |

Confirmación del usuario previa: chat bidireccional de imágenes solucionado en versión de desarrollo; no equivale a certificación Release. No declarar pruebas ejecutadas sin evidencia.

## Regresión posterior a 48b1a6e
Ejecutar los ocho FORM de las cuatro modalidades, con efectivo exacto y superior al total, Yape y Plin habilitados, fecha original, referencia, 7/8/9 productos distintos, recuperación de formularios históricos, ACK e idempotencia. Verificar orden visual en TU VERSO y tiempos de seguimiento WSS. No se han ejecutado estas pruebas en la última revisión documental.

## Evidencia y regresión de ubicación — 03/12/2026
- Usuario reportó funcionamiento físico de 155b515 y preflight Debug exitoso de 98110d5 (56 s, 46 tareas). No se certifican individualmente todos los casos de la tabla.
- Probar sugerencias sin coincidencia exacta, distrito incorrecto, direcciones Mz/Lt, precisión superior a 100 m, edición durante consulta, mapa inmediato/programado y nueva tarifa. No aceptar sugerencias sin validación.
- Tras 3399172 verificar expiración del FORM 1, cierre y recuperación de sede; medir inicio, memoria y tráfico en dispositivo antes de afirmar mejoras cuantitativas.
