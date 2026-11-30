# Inventario preliminar de datos — no presentar aún como declaración oficial

Fuente: Android Java/WebView y contratos del Integrador revisados. Confirmar recorrido completo, manifiesto fusionado, SDKs Firebase Authentication/Messaging, Google Credential Manager, OkHttp, WebView, servicios Integrador y TU VERSO, proveedores de geocodificación y medios de pago. El responsable legal debe validar finalidad, compartición, retención, base jurídica y respuesta a derechos. No marcar datos como solo locales si viajan al servidor. No confundir proveedor de servicio con compartición según definiciones Google Play.

| Tipo de dato | Uso observado o probable a verificar | Destino |
|---|---|---|
| Nombre, apellidos, correo, teléfono, DNI, nacimiento opcional | Perfil/contacto/pedido; verificar qué campos se transmiten | Dispositivo, Integrador, TU VERSO según formulario |
| Identificador Google/Firebase y sesión | Acceso autenticado | Firebase Auth / Google, dispositivo |
| Dirección, referencia, coordenadas precisas opcionales | Cotizar/entregar pedido | Dispositivo, Integrador y proveedor real a confirmar |
| Historial de compras, productos, importe, forma de pago | Atención y seguimiento | Dispositivo, Integrador, TU VERSO |
| Comprobantes JPG/PNG e imágenes chat | Validación manual, conversación | Integrador, TU VERSO, acceso firmado |
| Mensajes y comentarios de encuesta | Atención y mejora | Integrador/TU VERSO |
| Identificadores de dispositivo/app y token FCM | Notificaciones de pedido y ofertas opt-in | Firebase y sistemas autorizados |
| Diagnóstico/telemetría | Estado de red, fallos y rendimiento | Verificar SDKs y logs remotos; no asumir Crashlytics/Analytics |
| Datos de pago | Efectivo, Yape/Plin y métodos publicados; comprobantes pueden contener datos financieros | No afirmar procesamiento de tarjetas sin verificar |

Permisos observados en manifest fuente: INTERNET, VIBRATE, POST_NOTIFICATIONS, ACCESS_FINE_LOCATION, ACCESS_COARSE_LOCATION. Ubicación foreground a petición del usuario; no declarar background sin verificar merged manifest. Selector del sistema para archivos; no requiere acceso global a galería. No afirmar publicidad de terceros; confirmar SDKs y configuración efectiva. Verificar data safety de Firebase y declaraciones de SDK Index.

## Eliminación y privacidad
La pantalla nativa/WebView ahora separa borrar datos locales de solicitar eliminación de cuenta/datos. Los enlaces públicos se configuran por build. El operador debe publicar política oficial y canal funcional, autenticar al titular de forma proporcional, coordinar eliminación de cuenta Firebase y registros asociados donde legalmente corresponda, e informar retención de pedidos/tributación/seguridad. No inventar RUC, responsable, contacto ni plazos. Validar Ley peruana 29733 y su reglamento con responsable legal. No declarar cumplimiento mientras falte el proceso real.

## Borrado local
El código preexistente limpia perfil/identificadores/archivo/outbox local; revisar con QA si existe pedido o cierre pendiente y si quedan datos de sesión Firebase o token FCM. No utilizarlo como eliminación remota. La auditoría de estos flujos es gate de release. No modificar bases del Integrador ni TU VERSO en esta rama.
