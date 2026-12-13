## v2.8.0 - 2026-12-13

### Funcionalidades

- **platform:** ✨ bandeja por temas, avisos de empresas y administradores desde la plataforma (2bddfe5)
- **support:** ✨ ocultar los datos personales en modo soporte y registrar los archivos entregados (33541d7)
- **platform:** ✨ ajustes técnicos de los procesos, generales y por empresa (0f6f29f)
- **api:** ✨ todo lo que consume el panel queda publicado en la v3 (30cf397)
- **plataforma:** ✨ contadores de pendientes para el menú del panel (032c364)
- **soporte:** ✨ registrar cada lectura del modo soporte sin guardar datos personales (57cdb41)
- **process-run:** ✨ sumar quién pidió la corrida en el detalle v3 (34c8376)
- **leads:** ✨ captura, seguimiento y conversión de leads de la landing (v3) (bdf1d59)
- **plataforma:** ✨ alta guiada de empresas con plantillas (P7) (a682be3)
- **procesos:** ✨ estado por empresa, pausas y corrida manual de los procesos automáticos (O2–O4) (62a13a9)
- **seguros:** ✨ pagar la cuota por enlace o por transferencia con alias, CBU y titular de la aseguradora (117b110)
- **pagos:** ✨ saldo de la reserva al entregar, regenerar el enlace de pago y pagos correlacionados con su intento (11320aa)
- **correos:** ✨ cola de correos con reintentos, ritmo compartido y reenvío (1f3c017)

### Correcciones

- **soporte:** 🐛 que ninguna lectura del modo soporte quede sin registrar (b0f5035)
- **correos:** 🐛 encolar bienvenida, verificación y avisos dentro de su transacción (1f2f0f7)
- **plataforma:** 🐛 el reintento de un alta guiada toma su propia fecha (cb8ce3c)
- **procesos:** 🐛 la relectura de la pausa por empresa también mira la pausa del proceso entero (e216d19)
- **api:** 🐛 los contratos del 02/12 (zonas, choferes y opciones de asignación) van por la v3; v1 y v2 quedan congeladas (7cbfeac)
- **api:** 🐛 el listado y el exporte de pedidos con «esperando al admin» van por la v3; v1 y v2 quedan congeladas (8fd2180)
- **api:** 🐛 arreglos de la tanda 2: zonas de cobertura, cupo de altas, pedidos esperando al admin, retiro de login/dashboard y de delivery.isActive (00b9de1)
- **pedidos:** 🐛 el vencimiento de pedidos de Mercado Pago sin pagar corre cada 5 minutos (a3f9125)

### Mantenimiento

- **support:** ✅ probar el orden de los interceptores sin cargar la aplicación (282ce81)
- **integración:** ✅ crear todas las funciones de los CHECK antes de sincronizar el esquema (9aa2c60)

