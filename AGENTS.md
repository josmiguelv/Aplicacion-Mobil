# Reglas de mantenimiento — Pollos B3 Android

- Rama de trabajo vigente para esta candidata: release/pollos-b3-playstore-v1. Verificar HEAD y git status antes de editar.
- Alcance exclusivo Android; TU VERSO, Integrador y Administrador Web solo lectura.
- No modificar flujos que funcionan para cambios visuales; no introducir tráfico extra, duplicados, aprobación ficticia ni bypass de validaciones.
- No eliminar tests fallidos para obtener verde: corregir fixtures obsoletos, mantener pruebas de seguridad, documentar fallos reales. Separar compilación de suites históricas sin ocultar fallos.
- No incluir secretos, PII, comprobantes de clientes, APK, caches ni archivos locales de entorno en Git.
- Mantener assets de marca versionados, no descargar recursos necesarios en ejecución. No inventar sedes, ofertas ni precios.
- Cambios coordinados y verificables, commit descriptivo, pruebas focalizadas y compilación; reportar explícitamente pruebas no ejecutadas. No borrar ramas históricas, forzar refs ni cambiar main sin autorización específica.
- Actualizar README al cambiar contratos, arquitectura, comandos o pendientes. La rama consolidada es base de desarrollo, no certificación de producción.

## Política obligatoria de pruebas por alcance
- Cada cambio funcional ejecuta únicamente pruebas de la funcionalidad modificada y dependencias directamente afectadas. No exigir suites completas históricas para cambios aislados.
- Cambios visuales: validar recursos, render y navegación afectada; no ejecutar regresión comercial completa por un cambio de imagen.
- Cambios de chat: probar contrato de mensajes, imágenes, orden, seguridad y dependencias de transporte tocadas. Cambios de FORM/pagos: probar el contrato, ACK, idempotencia, expiración y fallos pertinentes.
- Cambios exclusivos de documentación: revisión de texto y enlaces, sin compilación ni pruebas funcionales obligatorias.
- Cambios de código Android: sintaxis pertinente y compilación APK; los cambios compartidos pueden requerir varias suites focalizadas.
- Suite integral: certificación de release, cambios transversales o solicitud expresa. Los fallos de suites ajenas se documentan y tratan por separado; nunca se ocultan ni se declaran aprobados.
- Registrar en cada entrega qué archivos cambiaron, qué pruebas se ejecutaron, resultados y alcance no verificado.

## Mantenimiento del contrato de integración
- Actualizar [docs/INTEGRADOR_API.md](docs/INTEGRADOR_API.md) junto con README cuando cambien rutas, métodos, campos, headers, ACK, WSS, límites de medios o estados. Contrastar MainActivity.java y order-availability.js antes de documentar; separar contrato observado de comportamiento certificado en producción.
- No confundir imagen de chat con comprobante; no introducir secretos S2S en Android. Documentar mapeos de cierre y conservar pendientes de validación.

## Rama Release
- `release/pollos-b3-playstore-v1` es candidata de publicación, no reemplaza la rama funcional. No modificar main ni servicios externos. No subir AAB/keystore/credenciales a Git. No publicar sin firma y revisión de privacidad, eliminación real, Firebase y matriz física. Seguir [PLAYSTORE_RELEASE.md](docs/PLAYSTORE_RELEASE.md).
