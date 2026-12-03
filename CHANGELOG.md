# Cambios Pollos B3 Android

## 1.0.0 — candidato Google Play (versionCode 23, no publicado)
- API 36 y toolchain compatible; minSdk 24 y package sin cambio.
- Firma de carga configurable y guardas de release; secretos fuera de Git.
- WebView sin debugging en Release; ajuste de insets/teclado API35+.
- Acceso a política y solicitud de eliminación mediante URLs configuradas, sin simular borrado remoto.
- Conserva flujo de pedidos, pagos y chat de rama de desarrollo. Usuario confirmó solución bidireccional de imágenes antes de esta rama.
- Preflight, documentación y ficha comercial propuesta.

### Actualización 03/12/2026
- Arte original versionado; limpieza de recursos antiguos y optimización WebP.
- Compatibilidad minSdk 24, versión visible en splash, categorías dinámicas, refresco pasivo de promociones acotado, WSS y polling adaptativo, límites de previews y limpieza de memoria por pedido.
- Botón monto exacto conectado al handler; seguimiento WSS de pedidos confirmados.
- FORM: referencia de entrega, agrupación de productos programados y orden de campos actualizado; validadores Java/JS admiten estructuras anteriores. Ver docs/FORM_OPERACION_VIGENTE.md.
- Evidencia previa: build Debug limpio exitoso y 10 pruebas de preflight antes de los cambios recientes de FORM; APK 8.87 MiB observado entonces, no tamaño actual.

Pendientes: regresión física de FORM recientes, observaciones opcionales, certificación física, advertencias de toolchain, identidad, páginas legales y eliminación real, firma/Firebase, 16 KiB y ficha. Sin publicación.

### Validación y ubicación — 03/12/2026
- Correo opcional, contraste de detalle y mensajes de FORM; ubicación nativa con límite de 100 m, validación manual, sugerencias de texto y mapa de delivery inmediato/programado.
- Preflight corregido en 98110d5: usuario reportó BUILD SUCCESSFUL en 56 s (46 tareas). No acredita Release ni 16 KiB.
- 3399172: reutilización de lectura de interacción del temporizador de FORM 1; pendiente nueva validación Debug.
