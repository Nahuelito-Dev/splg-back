## v2.7.0 - 2026-11-29

### Funcionalidades

- **auth:** ✨ sesión única por usuario: el último ingreso reemplaza al anterior, también en los sockets (4e39f1c)
- **plataforma:** ✨ suspender, reactivar y pasar a prueba empresas con motivo e historial; la suspendida no opera (f6ce187)
- **auth:** ✨ barrido de sesiones vencidas, cierre de sesiones al bloquear, dar de baja o cambiar la clave, e ingreso fallido de session (8459cbe)
- **chat:** ✨ el mensaje del botón del cliente guarda su acción (3858847)
- **hoja-de-ruta:** ✨ hora estimada del pedido suelto, hojas confirmadas de hoy como ocupadas y PDF con avance (b841330)
- **usuarios:** ✨ listado de bajas de choferes y administradores con su restauración (v3) (5821527)
- **auth:** ✨ registro e ingreso con Google para clientes (v3) (13d28a6)
- **auth:** ✨ veto de clientes por empresa, topes del plan en las altas y restaurar una baja (v3) (6e65a74)
- **auth:** ✨ consentimiento versionado de términos y privacidad en el alta (v3) y correo de verificación (52b6e66)
- **auth:** ✨ sesión auditada en la API, identidad por firebase_uid y códigos en los rechazos (c507afd)

### Correcciones

- **permisos:** 🐛 toda acción incluye su ver y se retira la visita fallida v2 sin GPS (5044e21)
- **auth:** 🐛 sólo marca verificado el correo de la base si es el mismo del token (a32c6a1)

### Mejoras internas

- ⚡️ exceljs, pdfkit y el SDK de Anthropic se cargan recién al usarlos (c42fa35)

### Mantenimiento

- **integracion:** ✅ doble de Firebase con uid coherente, trigger del tablero y contraseñas de fixture; health sin puerto efímero y tipos del DTO de bajas (61fb1b4)

