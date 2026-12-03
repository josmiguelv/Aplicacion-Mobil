# Pollos B3 — publicación Google Play (03/12/2026)

Rama candidata: release/pollos-b3-playstore-v1. Solo Android. No modificar Integrador ni TU VERSO. App gratuita, categoría propuesta Comida y bebida, Perú, español (Perú). Nombre público propuesto Pollos B3; versionName 1.0.0, versionCode 23 (incrementar si Play ya recibió un código >=23), applicationId com.integrab2g.pollosb3 invariable.

## Preparación técnica
compileSdk/targetSdk 36; minSdk 24; AGP 8.10.1; Gradle 8.11.1; JDK 17. Release no depurable; WebView debugging solo DEBUG; HTTPS fijo; permisos actuales mínimos para ubicación solicitada, notificaciones e Internet; selector de documentos sin acceso global a fotos. Ajuste de insets y teclado API35+. R8 y shrinkResources desactivados deliberadamente hasta certificar puente y regresión. No prometer compatibilidad hasta compilar y probar. Revisar manifest fusionado, dependencias, bibliotecas nativas y compatibilidad 16 KiB. No incluir secretos ni APK/AAB en Git. Los tres workflows Android que instalaban API 35 ahora instalan también API 36; no se lanzaron manualmente.

## Bloqueos de publicación
Consultar PRIVACY_POLICY_DRAFT.md para el borrador interno y el proceso real de eliminación. No publicar ese borrador con campos pendientes.
- Titular legal, nombre del desarrollador, correo de soporte, autorización de marca.
- URL pública HTTPS de privacidad y URL pública funcional para solicitar eliminación de cuenta/datos. Debe existir proceso real que incluya Firebase Auth y sistemas de pedidos/chat, con identidad verificada, retención legal y respuesta al titular; no basta borrar datos del dispositivo. No afirmar eliminación remota si no existe. Configurar estas URLs en release; su verificación de negocio es externa.
- Confirmar OAuth Web Client ID público y certificados SHA-1/SHA-256 de upload y Play App Signing en Firebase; obtener google-services.json vigente si procede, sin secretos privados.
- Confirmar cuenta Play Console (personal/organización, fecha de creación, verificación y acceso a producción); si personal posterior al 13/11/2023, prueba cerrada >=12 testers durante 14 días consecutivos antes de solicitar acceso a producción.
- Confirmar icono, gráfico y capturas reales de Release, recursos de marca y datos de prueba. Los cuatro WebP de splash/espera/pago están versionados; verificar su render en el APK final. Generar gráficos candidatos con python scripts/prepare-store-assets.py (Pillow), revisar build/playstore-assets y usar capturas reales. No publicar capturas con PII.
- 03/12/2026: Debug y Release compilados; 10/10 pruebas, firma AAB y validación estática 16 KiB aprobadas. QA de emulador Android 16 x86_64 con PAGE_SIZE=16384 confirmado por usuario, sin crashes registrados. APK universal firmado con debug; no certifica Google Login con firma Play. Advertencia de metadata Kotlin 2.4.0 frente a lector 2.1.0 pendiente de evaluación; no se ha suprimido ni cambiado Firebase.

## Construcción en Windows
Instalar Android SDK Platform 36, Build Tools 36.0.0, Platform Tools, JDK17 y Node22. Ejecutar scripts/prepare-playstore.ps1 para preflight, pruebas focalizadas, lint y APK debug. Después completar la configuración privada de firma y legal; véase SIGNING_GUIDE.md. Para release: .\scripts\prepare-playstore.ps1 -Release. Verificar AAB con bundletool validate y jarsigner -verify, manifest y APK generado; Android Studio APK Analyzer / bundletool dump config y dispositivo 16KiB. No subir si falla un control. Nunca bajar target SDK para ocultar un fallo.

## Play Console
1. Entrar https://play.google.com/console/ con cuenta titular verificada. Crear app Pollos B3, español (Perú), aplicación gratuita. No crear nueva ficha si el package ya existe.
2. Configurar Play App Signing; Play firma distribución y se sube AAB firmado con upload key. Copiar certificados públicos SHA a Firebase, registrar App Links de producción si corresponde. Verificar acceso Google desde build instalada por Play (certificado diferente al upload/debug).
3. Subir app-release.aab en prueba interna. Completar ficha, icono 512x512, feature graphic 1024x500, capturas reales (mínimo dos), contacto, privacidad.
4. Completar contenido de la app: acceso para revisión (invitado y flujo de prueba sin compras reales), anuncios, público objetivo, clasificación IARC, seguridad de datos, eliminación de cuenta, países y distribución. No declarar ausencia de recopilación sin auditoría. No usar Play Billing para pagos de comida física/delivery (política de bienes físicos).
5. Pruebas internas y, si aplica, cerradas. Certificar RELEASE_TESTING.md. Resolver informe previo al lanzamiento, crashes y ANR, 16 KiB, accesibilidad y permisos.
6. Solicitar acceso a producción si aplica; crear versión, subir AAB válido, notas de versión, enviar a revisión. Publicar solo con aprobación de titular y pruebas completas. Incrementar versionCode para cada nueva subida.

Fuentes oficiales:
- https://developer.android.com/google/play/requirements/target-sdk
- https://developer.android.com/build/releases/agp-8-10-0-release-notes
- https://developer.android.com/guide/practices/page-sizes
- https://developer.android.com/studio/publish/app-signing
- https://support.google.com/googleplay/android-developer/answer/14151465
- https://support.google.com/googleplay/android-developer/answer/13327111
- https://support.google.com/googleplay/android-developer/answer/10787469
- https://support.google.com/googleplay/android-developer/answer/9866151
- https://support.google.com/googleplay/android-developer/answer/9858738

## Control de 16 KiB
Instalar bundletool 1.18.3 desde https://github.com/google/bundletool/releases/tag/1.18.3 en %USERPROFILE%\PollosB3-Tools\bundletool-all-1.18.3.jar o indicar -BundletoolJar. El preflight Release verifica firma AAB, ELF64 LOAD, bundletool validate, PAGE_ALIGNMENT_16K y zipalign de APK universal y splits generados. Los APK temporales usan firma debug y se eliminan. El script no publica archivos. La automatización ampliada requiere una ejecución de validación antes de considerarse certificada.
Evidencia del AAB probado el 03/12/2026: SHA256 2062EA6B05D3E14D4ADBBDD61422CCAE4FF69736B0BEC6465C66B6C71FDB6476. Universal zipalign aprobado; emulador 16384, funcionamiento confirmado, logcat crash vacío. Los splits adicionales aún no se han probado. Repetir controles en cada nuevo artefacto y QA según cambios.

## GitHub Actions
Workflow .github/workflows/android-release-validation.yml: push a rama release ejecuta Debug; workflow_dispatch en rama release ejecuta además Release firmado. Para habilitar dispatch, el workflow debe existir en la rama por defecto; integrar mediante revisión, no cambiar la rama por defecto sin autorización. Crear entorno android-release con protección/aprobación cuando el plan lo permita. Configurar secretos B3_KEYSTORE_BASE64 (contenido base64 del keystore de upload), B3_UPLOAD_STORE_PASSWORD, B3_UPLOAD_KEY_PASSWORD y variable B3_GOOGLE_WEB_CLIENT_ID. Introducirlos directamente en GitHub, nunca por chat, commits ni logs. Mantener copia privada del keystore. El workflow genera artefactos con retención de 7 días; no publica en Play. Validar primera ejecución y restringir acceso al entorno. Si no se desea almacenar la clave en GitHub, mantener firma local.
Pendiente: cuenta Play Console y credenciales de API con mínimo privilegio para automatizar subida a pruebas internas, previa autorización. No configurar publicación automática a producción. No incrementar versionCode hasta preparar una nueva subida.

## Evidencia CI y control de migración
Run 47229192006: Debug SUCCESS, 10/10 pruebas, compilación 2m16s, APK publicado como artefacto 15784947438. Metadata Kotlin incompatible confirmada en logs; no equivale a fallo de build. Run 47229987838 valida actualización de acciones v5. Rama qa/pollos-b3-kotlin-compatibility evalúa AGP 9.6.0, Gradle 9.8.2 y Build Tools 37 sin modificar Firebase ni target SDK. No integrar hasta comprobar compilación, ausencia de mismatch, Release firmado, alineación y regresión funcional. La rama release conserva la configuración previamente probada.
