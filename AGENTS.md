# Reglas de mantenimiento — Pollos B3 Android

- Rama de trabajo: feat/b3-android-agent-chat-images-20261129. Verificar HEAD y git status antes de editar.
- Alcance exclusivo Android; TU VERSO, Integrador y Administrador Web solo lectura.
- No modificar flujos que funcionan para cambios visuales; no introducir tráfico extra, duplicados, aprobación ficticia ni bypass de validaciones.
- No eliminar tests fallidos para obtener verde: corregir fixtures obsoletos, mantener pruebas de seguridad, documentar fallos reales. Separar compilación de suites históricas sin ocultar fallos.
- No incluir secretos, PII, comprobantes de clientes, APK, caches ni archivos locales de entorno en Git.
- Mantener assets de marca versionados, no descargar recursos necesarios en ejecución. No inventar sedes, ofertas ni precios.
- Cambios pequeños y verificables, commit descriptivo, pruebas focalizadas y compilación; reportar explícitamente pruebas no ejecutadas. No borrar ramas históricas, forzar refs ni cambiar main sin autorización específica.
- Actualizar README al cambiar contratos, arquitectura, comandos o pendientes. La rama consolidada es base de desarrollo, no certificación de producción.
