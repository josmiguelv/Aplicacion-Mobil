# Pollos B3 — aplicación móvil Android

Documentación vigente al 03/12/2026. Repositorio de Android únicamente: `josmiguelv/Aplicacion-Mobil`.

## Candidato de publicación Google Play
Esta rama es `release/pollos-b3-playstore-v1`, separada de desarrollo. Consultar [guía de publicación](docs/PLAYSTORE_RELEASE.md), [firma](docs/SIGNING_GUIDE.md), [seguridad de datos](docs/DATA_SAFETY.md), [pruebas](docs/RELEASE_TESTING.md), [ficha comercial](docs/PLAYSTORE_LISTING.md) y [cambios](CHANGELOG.md). No es una versión certificada todavía. API 36, AGP 8.10.1, Gradle 8.11.1; release requiere firma, URLs legales públicas y OAuth Web Client ID. Usar `scripts/prepare-playstore.ps1`; no subir un build sin QA. 

## Rama de desarrollo (base de esta rama Release)
`feat/b3-android-agent-chat-images-20261129`. El merge `1976685` reúne los 131 commits exclusivos de FORM/UX y los 7 del chat de imágenes. No desarrollar en ramas históricas ni fusionar Compose con WebView. No modificar TU VERSO, Integrador ni Administrador Web desde este repositorio.

## Arquitectura y compilación
- Android nativo Java + WebView, assets HTML/CSS/JS empaquetados; JDK 17, Gradle 8.11.1, SDK 36, AGP 8.10.1 en Release.
- App ID `com.integrab2g.pollosb3`, minSdk 24, targetSdk 36 en Release; versionCode 23, versionName 1.0.0.
- `MainActivity.java`: puente nativo, transporte HTTPS, selector de comprobante, autenticación Google, ubicación, vibraciones y notificaciones.
- `app.js`: catálogo, navegación, checkout, recuperación, chat, seguimiento y UX.
- `order-availability.js`: persistencia de interacciones, idempotencia, lectura autenticada, prioridad de tráfico, cierre, FORM y pago.
- `pickup-order-contract.js`, `reservation-forms.js`: contratos por modalidad.
- `chat-image-contract.js`: proyección segura de imágenes de agente; debe cargarse antes de order-availability.js.
- `styles.css` e `images/`: presentación local.

```powershell
git fetch origin
git switch release/pollos-b3-playstore-v1
git pull --ff-only origin release/pollos-b3-playstore-v1
.\gradlew.bat assembleDebug
$adb = "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe"
& $adb devices
& $adb install -r ".\app\build\outputs\apk\debug\app-debug.apk"
```

Usar `-e` para emulador o `-s SERIAL` si hay varios dispositivos. No desinstalar salvo necesidad: se perderían datos locales. No utilizar force pull/reset para resolver cambios locales.

## Integración y operación

Contrato detallado vigente del cliente: [API del Integrador](docs/INTEGRADOR_API.md). Incluye inventario REST/WSS, autenticación, ACK, formularios, pagos, chat bidireccional, cierre y diagnóstico. El primer FORM y el chat de texto usan `/interactions/{id}/message` (singular). El cierre admite CLIENT_CANCELLED y ORDER_DELIVERED; las causas comerciales deben mapearse sin inventar razones de protocolo.
Origen único fijo: `https://integrador.integra-b2g.com`, definido en app/build.gradle y leído por AndroidBridge. No usar B3_API_BASE en .env. .env opcional exclusivamente para el identificador público B3_GOOGLE_WEB_CLIENT_ID. En Release las URLs legales se configuran por entorno o propiedades Gradle; credenciales de firma exclusivamente locales y fuera de Git. Sin secretos S2S en el APK. La configuración publicada es fuente única de sedes, catálogo, horarios, cobertura, promociones, métodos y temporizadores. No inventar información comercial.

- GET /api/v1/mobile/config?appId=com.integrab2g.pollosb3.
- Delivery: dirección, geocodificación, candidatos y tarifas estimadas; seleccionar sede mediante aprobación y conservar cotización ya calculada. Distancia recta no equivale a recorrido vial.
- Recojo inmediato/programado: sede, horario y disponibilidad; sin tarifa delivery. Reservas: validar contrato, disponibilidad y fecha/hora de Lima.
- Crear interacción y enviar primer FORM como operaciones distintas. Confirmar ACK real antes de considerar formulario entregado. Aceptación/rechazo se deriva de respuestas verificadas; si orderAcceptance está deshabilitado, el código permite aprobación por política publicada tras ACK, sin inventar mensaje del agente.
- Pago: segundo FORM independiente, historial previo como baseline, claves idempotentes propias. Comprobante JPG/PNG, máximo 4 MB según UI; URL HTTPS firmada. Efectivo no requiere comprobante ni equivale a dinero cobrado. No reenviar automáticamente cuando resultado de transporte sea incierto.
- Temporizadores: primer FORM tras ACK; segundo FORM tras su ACK, no durante selección del método. Configuración publicada orderAcceptance, paymentTimeEnabled, paymentWaitMinutes. No reiniciar por render. La aprobación automática del segundo FORM con paymentTimeEnabled=false requiere validación/cierre pendiente.
- Chat: texto cliente/agente, prioridad y coalescencia de GET, orden estable, avisos y vibración; imágenes del agente con type IMAGE y URL firmada del origen api.tuverso.integra-b2g.com. Ampliación local. No aceptar URL arbitraria ni registrar firma en logs. El cliente ya implementa envío independiente de imágenes por POST /interactions/{id}/chat-image (binario hasta 5 MiB); no acredita adjuntos genéricos ni certificación extremo a extremo.
- Seguimiento: estados verificados, histórico local, cierre de comunicación, favoritos y encuesta opcional. No considerar estado técnico de interacción como aceptación comercial.
- Seguridad: X-Order-Access-Key e Idempotency-Key según contrato; no publicar claves, datos de cliente ni comprobantes. Mantener validaciones y no crear pedidos duplicados.

## UX y recursos
Splash de 3 s nominal, progreso visual hasta 95% mientras carga y 100% al estar listo; error con reintento. Saludo Hola con identidad asociada y fallback del último pedido. Imágenes locales de espera del primer y segundo FORM y confirmación. Los recursos requeridos en app/src/main/assets/images/ son:
- b3_splash_background.webp
- b3_wait_first_form.webp
- b3_wait_payment.webp
- b3_payment_confirmed.webp

Los cuatro WebP están versionados junto con el arte de modalidades. El splash muestra la versión instalada. Se eliminaron recursos gráficos obsoletos y se optimizaron las imágenes de recojo.

## Pruebas y CI
Node 22 o versión compatible (Node 24.20.0 utilizado en compilaciones locales). Elegir pruebas según el cambio; no ejecutar toda la lista por defecto.

| Alcance | Validación focal |
| --- | --- |
| Chat de imágenes | `node --test scripts/mobile-chat-agent-images.test.mjs` |
| FORM, tráfico, WSS, comprobantes | `node --test scripts/checkout-http429-budget.test.mjs` |
| Configuración API | `node --test scripts/android-api-env.test.mjs` |
| Seguimiento/favoritos/encuesta | `node scripts/order-experience-smoke.mjs` (requiere actualizar fixtures históricos) |
| App Links | `node scripts/app-links-smoke.mjs` |
| UI/recursos | comprobar imágenes y render de la pantalla modificada |
| Documentación | revisión de texto y enlaces |

Para código, comprobar sintaxis de JS modificado y compilar APK. Para cambios compartidos, ampliar a dependencias directas. Pruebas integrales solamente para release, cambios transversales o solicitud expresa. No eliminar controles de seguridad ni ocultar fallos; informar pruebas no ejecutadas. Las suites históricas de checkout y disponibilidad aún necesitan actualización. Los workflows existentes pueden ejecutar controles adicionales en PR; esta política no cambia por sí sola los requisitos de protección de ramas.

## Antes de distribuir
Verificar en dos celulares: Delivery/Recojo/reserva, aceptación/rechazo, expiración y recuperación tras reinicio, pago efectivo y comprobante, chat imagen y texto, orden y vibración, cierre confirmado, historial, encuesta opcional, promociones y errores de red/429/503. Probar pago deshabilitado, cierre HTTP 409 y archivos WebP presentes. APK debug exitoso no certifica producción ni backend. No probar creando pedidos comerciales sin autorización.

Diagnóstico: B3OrderTrace, B3TrafficAudit, B3FormAudit y mensajes de consola sin PII. Conservar logs de etapas/tiempos, no cuerpos ni credenciales.

## Historial
Las especificaciones de prototipo V11/V12 y los bloqueos de reserva del 26/11 se retiraron del árbol vigente; permanecen recuperables en Git. El historial Git conserva especificaciones anteriores. La documentación vigente y las pruebas actuales prevalecen sobre descripciones de demo antiguas. Ver también [AGENTS.md](AGENTS.md) para reglas de cambios y [docs/INTEGRADOR_API.md](docs/INTEGRADOR_API.md) para el contrato de integración. La actualización documental no certifica backend ni pruebas físicas.

## Estado vigente de checkout y optimización
Consultar [FORM y operación vigente](docs/FORM_OPERACION_VIGENTE.md). El orden de los ocho formularios cambió en 48b1a6e; la validación Debug posterior fue exitosa, pero falta certificar la regresión física completa. No se certifica por revisión documental. Las observaciones independientes de WebPollosB3 no están incorporadas.

### Ubicación y datos de contacto
- Correo opcional en lugar de DNI en la interfaz de checkout.
- Ubicación nativa: precisión máxima de 100 m; geocodificación manual exige calle, número y distrito. Las coincidencias alternativas son sugerencias de texto, no destinos aprobados.
- Cambiar dirección o distrito invalida la ubicación y cotización previa; mapa externo para revisar coordenadas verificadas en delivery inmediato y programado. La cobertura sigue siendo responsabilidad del servidor.
- El temporizador del primer FORM reutiliza su lectura de interacción por ciclo; no cambia plazos ni recuperación. No hay mediciones de rendimiento posteriores a este cambio.
