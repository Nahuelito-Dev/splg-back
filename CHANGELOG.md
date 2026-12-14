# Changelog

Todas las versiones publicadas de este proyecto.

## v2.9.0 - 2026-12-14

### Funcionalidades

- **observabilidad:** ✨ salud de las integraciones con sondeo, avisos de caída y endpoints v3 (c893eb3)

### Correcciones

- **auth:** 🐛 dejar entrar el primer ingreso cuando otro pedido ya vinculó el uid (32e7c35)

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

## v2.6.0 - 2026-11-26

### Funcionalidades

- **seguridad:** ✨ contraseñas seguras, helmet, revocación de sesiones y logs sin secretos (b810e38)
- **recupero:** ✨ puntaje de riesgo por cliente y retiro oportunista en las hojas del día (ad683f6)
- **despacho:** ✨ ofrecer el pedido al chofer que llega antes por calle (OSRM) (3f6bb7d)
- **recompra:** ✨ ajuste de la fecha por cliente y aviso en su franja horaria (7524789)
- **hoja-de-ruta:** ✨ tiempo de atención aprendido de las entregas reales (v3) (314986a)
- **despacho:** ✨ método de asignación del pedido y filtro por stock del vehículo (dc6b211)
- **avisos:** ✨ registro de avisos enviados (push y correo) con destino enmascarado (v3) (1eddaa2)
- **reportes:** ✨ utilización por vehículo (días en uso, km, entregas y costos) en /v3/reports/vehicle-utilization (1dde68f)
- **reportes:** ✨ GraphQL de sólo lectura para reportes y estadísticas, con los guards globales aplicados al contexto GraphQL (691f102)
- **pedidos:** «No pude entregar» para todas las entregas y nueva visita con propuesta, respuesta del cliente y decisión del admin (v3) (2074695)
- **pagos:** ✨ la transferencia sale del sistema: sin datos bancarios, comprobantes ni cobros por transferencia; lo histórico se sigue viendo (6568fd1)

### Correcciones

- **migraciones:** 🐛 sacar la transferencia no borra datos: las columnas bancarias quedan sin uso (60dbb42)

### Mejoras internas

- **envases:** ♻️ arquitectura hexagonal y DDD en el módulo de envases (e95965d)

## v2.5.0 - 2026-11-23

### Funcionalidades

- **efectivo:** ✨ avisos del pago en efectivo al cliente, al chofer y al admin (efectivo sin rendir) (9ce4063)
- **pedidos:** ✨ código de entrega al revés: el cliente lo ve, el chofer lo escribe con su ubicación (v3) (f2bbaa1)
- **taller:** ✨ autocalibración del pronóstico por vehículo y aprobación del pago de cuotas de seguro (94677d1)
- **pagos:** ✨ la transferencia deja de aceptarse en pedidos nuevos (DTO, dominio y base); los históricos siguen operando (4732dab)
- **health:** ✨ página de estado de la API en /api/health con historial de 90 días (4b32dd6)
- **seguimiento:** ✨ flota en vivo para el panel (adf92fc)
- **plataforma:** ✨ logo y foto firmados en las pantallas de plataforma, y lectura del logo sin modo soporte (4547ee6)
- **fotos:** ✨ foto en proveedores, envases, cargas y productos de pedidos, stock y compras (46887ee)
- **vehiculos:** ✨ foto del vehículo en pedidos, asignaciones, hojas de ruta y tablero de flota (94d3d18)
- **plataforma:** ✨ logo de cada empresa en la lista de distribuidoras (fc66178)

### Mantenimiento

- **deploy:** 👷 poner al día el Orix cuando estuvo apagado en el deploy (389baa3)
- **stock:** ✅ la conciliación del e2e del seed recibe el servicio de fotos (e2c4e75)

## v2.4.1 - 2026-11-19

### Correcciones

- **planificador:** 🐛 pronóstico creíble con uso viejo o escaso, y vigilancia de hojas tolerante a paradas inválidas (28fa60d)
- **procesos:** 🐛 una corrida salteada a tiempo cuenta para el atraso sin tapar fallas ni cuelgues (5ae2597)

### Mantenimiento

- 🔧 licencia propietaria de OrixTech (88e9a47)
- ✅ reloj fijo en las pruebas que dependen del día argentino (107110c)

## v2.4.0 - 2026-11-18

### Funcionalidades

- **flota:** ✨ tablero de tareas de flota con columnas, movimiento y aviso en tiempo real (2cff8d4)
- **asistente:** ✨ contesta «¿cuánto falta?» con la hoja de ruta y la hora estimada (8d7d31c)

### Correcciones

- **flota:** 🐛 el aviso del tablero llega sólo a quien tiene permiso de flota (7476a28)

### Mantenimiento

- ✅ datos de ejemplo con un nombre de distribuidora neutro (370a801)

## v2.3.0 - 2026-11-17

### Funcionalidades

- **despacho:** ✨ métricas del despacho automático y hora de respuesta del chofer (61f2a27)
- **modulos:** ✨ recompra y planificador de taller miden el acierto de su predicción (925b163)

### Correcciones

- **flota:** 🐛 el planificador de taller proyecta con km por día de calendario (d4fc814)

## v2.2.0 - 2026-11-17

### Funcionalidades

- **chat:** ✨ asignación automática por carga y turno, con aviso de colisión (8b) (a547f80)
- **observabilidad:** ✨ errores, trazas y logs de la API en Sentry (258a6b6)
- **chat:** ✨ etiquetas de la bandeja, tiempo de respuesta esperado y cierre por inactividad (7c) (f4187ea)
- **assistant:** ✨ probador del asistente, preguntas sin respuesta y lote de regresión (7b) (dcbec91)

### Correcciones

- **procesos:** 🐛 recompra, recupero de envases y planificador de taller no pierden la corrida del día (23f2bb9)
- **seguridad:** 🐛 nadie sube ni baja a quien tiene más permisos en las cuentas de admins (d28cf80)

### Mantenimiento

- **servidor:** 🔧 aviso por Telegram al arrancar el Orix y textos de develop (b1097cc)
- **release:** 👷 el release nocturno despacha el deploy y corre fuera de la hora en punto (8d8a5d9)

## v2.1.0 - 2026-11-17

### Funcionalidades

- **chat:** ✨ métricas del chat y del asistente para la empresa y la plataforma (B4) (bde56c0)
- **chat:** ✨ adjuntos en el chat con escaneo antivirus (CH7) (99a2fd5)

### Correcciones

- **chat:** 🐛 quien supervisa puede leer las respuestas guardadas (7ad9292)
- **deploy:** 🐛 la API no espera a que el antivirus esté sano para arrancar (0adb12a)
- **route-batch:** 🐛 leer bien los UPDATE con RETURNING en el seguimiento de las hojas en curso (86d881e)

### Mantenimiento

- 👷 más tiempo para el deploy (el gate en GitHub tarda ~20 min) (15c13f3)
- 👷 avisos de Telegram con versión, cambios, paso que falló y duración (e70730b)
- 👷 release nocturno automático de develop a main (1679db0)

## v2.0.0 - 2026-11-16

### Funcionalidades

- **chat:** ✨ notas internas con menciones, encuesta al cerrar, resumen al derivar, fuentes y botones del cliente (b75d9d0)
- **chat:** ✨ resumen de la bandeja, personas para asignar, no editar lo ligado y marca hacia el cliente (5c3ef24)
- **chat:** ✨ asistente con IA que contesta y deriva, con topes y rescate (B3) (9f46351)
- **chat:** ✨ asistente de la distribuidora: nombre, derivación, sugerencias y firma de lo automático (B1) (ed2edec)
- **hoja-de-ruta:** ✨ recorrido por calles, envases por parada y reclamos por pedido (84c94e6)
- **assistant:** ✨ catálogo de preguntas de ejemplo aparte de las de OrixTech (0aecf61)
- **chat:** ✨ el personal recibe el id de quien escribió para mostrar su foto (6bbf907)
- **assistant:** ✨ base de conocimiento del asistente del chat (CH-BOT B2) (1a3423f)
- **chat:** ✨ bandeja de la empresa con clientes y choferes (CH3) (a54f24f)
- **platform:** ✨ el menú y los oscuros toman el tono de la distribuidora (7a0a092)
- **chat:** ✨ estado del soporte, leído en tickets y filtros de los listados (e146026)
- **observability:** ✨ traza de punta a punta y corrida de proceso enriquecida (O1) (54cb51c)
- **chat:** ✨ chat en tiempo real con la plataforma y tickets de soporte (CH1) (f7e4234)
- **platform:** ✨ apariencia propia de cada distribuidora (#2) (8d6014e)
- **email:** ✨ diseño común de los correos y redirección en desarrollo (#1) (1888bf1)
- **platform:** ✨ módulos por distribuidora (31cca1e)
- **route-batch:** ✨ confirmación automática de la hoja de ruta (8c23cbc)
- **route-batch:** ✨ ejecución automática de la hoja de ruta (2a8007d)
- **platform:** ✨ panel de plataforma OrixTech (4853e4c)
- **platform:** ✨ empresa propia de la plataforma para pruebas (c6d1e4b)
- **stock:** ✨ ubicación del galpón para la salida de la hoja de ruta (2f8eadd)
- **soporte:** ✨ el super admin ve sólo la plataforma y entra a una empresa por un modo soporte de sólo lectura (e98cd18)
- **hoja-de-ruta:** ✨ planificación y edición de las hojas de ruta del día siguiente por API (c47228d)
- **pedidos:** «Llegué» v2 con control de distancia al domicilio y radio por distribuidora (234dd79)
- **flota:** ✨ los documentos del vehículo y la foto de la patente se escanean al subirlos (557c032)
- **pedidos:** ✨ un pedido pendiente sin chofer vence solo y el super admin da de baja al admin de una distribuidora eliminada (ac9a38b)
- **recompra:** ✨ el cliente elige la dirección de entrega al aceptar la recompra (f8ce9ec)
- **admin:** ✨ la asignación manual avisa al chofer como asignada y los admins traen su rol de personal (8a36995)
- **permisos:** ✨ cada endpoint del panel declara el permiso que exige (F37 E2) (95f94d1)
- **admin:** ✨ roles y permisos del personal del panel (F37 E1): catálogo, rol de sistema, guard y endpoints v2 (d7ee75c)
- **recupero:** el recupero de envases sólo reclama lo que excede a los envases propios del cliente (F35 E5) (c28a50f)
- **lector:** confirmar o corregir actualiza la póliza, el legajo o la factura de compra en una transacción (módulo M6, etapa 4b) (e1a9e85)
- **entregas:** vacías recibidas en la entrega: el chofer declara cuántas recibe, el stock y la rendición usan lo declarado y el panel recibe el aviso de faltante (F35 E4) (9d4ec92)
- **envases:** interruptor «Cobrar envases» por distribuidora, apagado por omisión, y matriz HTTP de F35 (7470c1c)
- **pedidos:** cobrar los envases que le faltan al cliente en el pedido (F35 E3) (102049b)
- **envases:** cuenta de envases propios por cliente y tipo, con saldo inicial, historial y ajustes (F35 E2) (0a5cc65)
- **catalogo:** precio del envase por tipo de garrafa (F35 E1) (aad2d1a)
- **lector:** confirmar, corregir o rechazar la propuesta y pagar en una transacción (módulo M6, etapa 4a) (fd93d3d)
- **lector:** concilia lo leído con lo esperado y propone con vigencia (módulo M6, etapa 3b) (ee93980)
- **lector:** el lector de documentos trabaja solo (módulo M6, etapa 3a) (9c31c88)
- **lector:** lecturas de documentos guardadas en la base (módulo M6, etapa 2) (8cf5e91)
- **lector:** lector de documentos con Claude para el módulo M6 (etapa 1) (2edb7b9)
- **monitoreo:** corridas de los procesos automáticos, avisos y tablero (F31) (5629d08)
- **hoja-de-ruta:** modelo de la hoja de ruta y algoritmos de armado (E1 y E2) (190a432)
- **personal:** estado de la documentación en el listado de empleados (CU-180) (94267c0)
- **despacho:** choferes por terminar su entrega como candidatos de la asignación automática (CU-013) (3b6d950)
- **pedidos:** avisar al chofer cada código de entrega fallado y el bloqueo (e712fef)
- **personal:** el egreso del chofer se rechaza si tiene una rendición pendiente (CU-181) (f333732)
- **base:** procedimientos almacenados para la conciliación nocturna de stock y de saldos de caja (1a3c396)
- **route-batch:** explicar por qué «armar ahora» no armó ningún lote (0cfcb73)
- **reportes:** totales, impagos y total del día del chofer calculados en el back (v2) (3d39ba9)
- **entrega:** código de entrega de 6 dígitos con 5 intentos y regeneración por el chofer, QR validado contra el pedido y total de la carga de combustible calculado por el back (efb80b3)
- **montos:** vista previa del cierre de caja, totales de la conciliación de MP y costos de flota calculados por el back (09a70a5)
- **recibo:** aclara que los precios son finales con IVA incluido y que el recibo no es una factura (9d74f3b)
- **montos:** saldo de la reserva, estadísticas de compra del cliente y vista previa de la rendición calculados por el back (9716b57)
- **pagos:** Mercado Pago Checkout Pro listo para cobrar: los 9 estados del pago con su motivo e historial, webhook firmado y conciliación contra MP, reintegros automáticos, contracargos y alertas de fraude según la documentación oficial (7624456)
- **precios:** cada promoción del catálogo trae su precio unitario y la cotización el porcentaje aplicado, calculados por el back (d3981b3)
- **precios:** recargo por medio de pago configurable por distribuidora, total esperado al confirmar y promociones sin duplicados (9c1a6f6)
- **catalogo:** catálogo público de la distribuidora sin iniciar sesión (API v2) (f651614)
- **recorridos:** módulo inteligente M4, agrupación de pedidos por recorrido (API v2) (51e546a)
- **envases:** módulo inteligente M5, recupero de envases no devueltos (API v2) (f31d862)
- **recompra:** módulo inteligente M3, anticipación de la recompra con invitación al cliente (API v2) (89438c1)
- **pagos:** credenciales de Mercado Pago por distribuidora, cifradas, con la cuenta del cobro en cada pago (API v2) (4649c7b)
- **flota:** la propuesta del chofer trae la ventana que confirmó el administrador y el vencimiento proyectado; el aviso dice si es urgente (API v2) (41e233c)
- **flota:** la propuesta de taller del chofer trae el estado del caso, si es urgente y el caso en el aviso (API v2) (eedacc6)
- **flota:** M2 planificador de taller — pronóstico por uso real, ventanas propuestas al chofer, cobertura de zona y escalamiento (CU-105, API v2) (6f979b4)
- **caja:** estado de ingresos y egresos por período, categoría y caja, con su exporte (API v2) (21dc881)
- **caja:** conciliación de la caja de Mercado Pago con el reporte de liberaciones, con ajustes elegidos por el admin (API v2) (663f958)
- **caja:** lo cobrado por Mercado Pago, transferencias y señas entra a su caja, con comisiones, devoluciones y contracargos como egresos (API v2) (a8ef06c)
- **caja:** los gastos de la flota y las compras salen de efectivo, banco o billetera; el reintegro del seguro entra como ingreso (API v2) (89dde88)
- **multas:** pago por enlace con comprobante escaneado, egreso desde efectivo, banco o billetera y avisos por la bandeja (API v2) (4df559f)
- **personas:** fotos firmadas de varias personas en un pedido, acotadas a la distribuidora (API v2) (c086608)
- **auditoria:** auditoría de datos por triggers en la base, sesiones e inmutabilidad (API v2) (363a74a)
- **seguros:** aseguradoras, pólizas con plan de cuotas, pago con egreso en Caja, sincronización con Flota y avisos (API v2) (6b7d978)
- **avisos:** vencimientos de flota y personal y documentos faltantes en la bandeja del admin; un vencimiento avisado vuelve a avisar al vencer (8032b00)
- **avisos:** bandeja de notificaciones del admin (API v2): avisos guardados sin repetir, lectura por admin, en vivo y por mail (c1ff6d7)
- **fotos:** foto principal de proveedores, envases y cargas de camión (API v2) (82b6246)
- **sockets:** revalidar la sesión del socket, avisar incidencias y reclamos y limitar el origen (9ea3055)
- **importacion:** importación masiva de garrafas, precios, stock y proveedores con plantilla, vista previa y confirmación (API v2) (5c02dc7)
- **pdf:** PDFs desde el back (API v2): remito, recibo, rendición, liquidación, cierre de caja y reporte de ventas (a0e2799)
- **contratos:** evento de aviso al admin y puerto del lector de comprobantes (base de los pagos a terceros de la v2) (76533cc)
- **exportes:** exportes completos en CSV y Excel desde el back (API v2) (eb70f5b)
- **adjuntos,pedidos:** comprobante de transferencia, datos bancarios de la distribuidora y adjuntos Word/Excel/CSV (API v2) (35b9354)
- **api:** versionado por URI con /api/v1 explícito y Swagger sin rutas duplicadas (9863c32)
- **validaciones:** tanda 2 en la base — transiciones de estado, saldo contra el libro, tenant cruzado, períodos de liquidación y reglas del back (8a536b4)
- **validaciones:** restricciones en la base (CHECK, unicidades, FK, exclusiones, trigger de estado del pago), recargo online guardado y reglas nuevas en el back (a6ef513)
- **reservas:** tope de la seña al total, franja y enlace de pago vigente en las lecturas, y confirmación de seña según el medio (0e1e891)
- **pedidos:** filtrar y ordenar GET /orders por fecha de entrega y sumar cliente y dirección a la rendición del chofer (7b9eff1)
- **caja:** compras, multas y combustible pagados en efectivo salen de una caja; ningún cobro entra a caja si el chofer ya rindió el pedido (8eff7cc)
- **pedidos,caja:** el cobro del admin entra a una caja de efectivo y el cliente ve su reintegro (e9257d9)
- **personal,caja:** la app del chofer consulta su jornada abierta y las categorías de gasto (e40b2ea)
- **caja:** caja, arqueo, rendición del chofer, cuenta corriente, comisiones y tablero financiero (CU-225 a CU-245, CU-264, CU-265, CU-309, CU-310, CU-329 a CU-335, CU-340) (a0d749a)
- **pedidos,pagos:** compra express en moto y reintegro de pagos (CU-147 a CU-149, CU-168) (a9a2663)
- **flota:** combustible, multas, siniestros, neumáticos y costos de la flota (CU-195 a CU-206, CU-247, CU-320 a CU-328) (4beee41)
- **personal:** documentación, asistencia, licencias, tablero y habilitación laboral del chofer (CU-183 a CU-185, CU-187 a CU-194, CU-246, CU-313 a CU-319) (7e51737)
- **pedidos,zonas,catálogo:** zonas vencidas, procesos automáticos, productos inactivos, dirección y receptor del pedido (CU-127, CU-128, CU-151, CU-172, CU-268, CU-269) (9e012a0)
- **carrito,consumo:** carrito persistente, pedido desde el carrito y consumo declarado (CU-122 a CU-126, CU-143, CU-144) (67a47c7)
- **envases:** vigencia de envases y bloqueo del despacho de un envase vencido (CU-132 a CU-135) (2f4abb5)
- **m1:** parámetros del despacho y frecuencia de las tareas programadas por distribuidora (0d08eb4)
- **pedidos:** el cliente dueño modifica su pedido pendiente sin chofer (ea18094)
- **pedidos:** historial de estados, pedido activo del chofer y ajustes de cobros (83ebbd2)
- **demo:** purga acotada y seed realista de la distribuidora de demostración (a5b8374)
- **camion,compras,despacho:** vista previa del cierre, foto del remito, motivo de entrega manual y retiro de ofertas (d8a9829)
- **stock:** carga y rendición del camión con control de despacho por carga, sin cambios de vehículo ni entregas fuera de la jornada (be73d0d)
- **compras:** proveedores, órdenes de compra, recepciones y cierre con faltante, con costo promedio sobre el stock físico (3296236)
- **s3:** blindaje de archivos: sin URLs de texto, quitar foto de reclamo, inline seguro, topes en multer, foto del chofer firmada y seeds sin bucket real (698748d)
- **pagos:** cobro en efectivo confirmado por el chofer, impago con incidencia, resolución del admin y ventas sólo de lo cobrado (ad2a92b)
- **stock:** stock físico por depósito y camión con libro inmutable, conteo inicial, ajustes, transferencias, umbrales y conciliación del vendible (f056060)
- **app-cliente:** baja de la propia cuenta (DELETE /users/me) y reclamos propios (GET /claims/mine) (dc08e75)
- **admin,order,audit,time-slot,users:** franjas inactivas, historial de auditoría por pedido, estado de pago y editable, y edición/baja de administradores (ac7da91)
- **seed:** script fotos:demo que completa en S3 las fotos de la demo sobre los datos existentes (fe40119)
- **s3:** fotos de usuario, legajo, vehículo, producto, logo de distribuidora e incidencia en S3 con URL firmada (e4a6df3)
- **crud:** edición, baja lógica y detalle en las entidades que faltaban, con oferta de despacho reemplazada al editar (c1af661)
- **audit:** auditoría de datos por entidad (Auditoria, DetalleAuditoria, TipoAccionAuditoria) (222d763)
- **personal:** puestos de trabajo, legajos, alta unificada de chofer, egreso y cuenta de acceso (9c5772c)
- **api:** filtros para el panel y envases por pedido y por cliente (450704a)
- **storage:** integración S3 completa con MinIO en dev, foto de reclamo y URLs firmadas (6c732a3)
- **adjuntos:** adjuntos genéricos con resolver por módulo dueño (13fed0f)
- **pedidos:** fechas del pedido y reclamos con zona y numeración correlativa de comprobantes (3aeacb2)
- **pedidos:** precio por renglón, reportes con días en hora argentina y distribuidora en el pedido (ce03110)
- **flota:** documentación de vehículos y choferes con vencimientos y adjuntos (CU-136 a CU-142) (50e99be)
- **envases:** el envase trae su producto, quién lo tiene y sus fechas (fc178ae)
- **zonas:** recargo fijo o porcentual por zona de cobertura, con snapshot en el pedido (c232c6b)
- **distributor:** GET /distributor/current, la distribuidora de la sesión (568fe3e)
- **orders:** datos del cliente, búsqueda y filtros para el panel (4d78bf1)
- **api:** lo que necesita el panel — Swagger completo, total de los listados y búsqueda de clientes (ba02e5c)
- **customer:** los clientes ya no se validan (6ceb591)
- **db:** poder apagar el log de consultas sin salir de dev (d493569)
- **seed:** script de datos de demostración (cedf9b3)

### Correcciones

- **arranque:** 🐛 la documentación se arma al pedirla, no al arrancar (d4e529e)
- **plataforma:** 🐛 una distribuidora no deja sin servicio a otra (rescate, cupo del soporte, procesos) (ec4ad92)
- **plataforma:** 🐛 avisos de funciones a la empresa sin hablar de habilitación (bb40ef1)
- **soporte:** 🐛 un ticket cerrado no suma al contador ni marca sin leer (f85bfdf)
- **plataforma:** 🐛 mensaje del 403 de función no disponible sin hablar del plan (85a64f7)
- **chat:** 🐛 un reintento simultáneo con el mismo id no saltea el cupo (3d72412)
- **chat:** 🐛 el reintento de un mensaje que dio 429 vuelve a consumir cupo (ce476ba)
- **observability:** 🐛 el id de traza que manda el cliente lleva prefijo (7a43dce)
- **email:** 🐛 remitente y correo de soporte configurables (e45edbc)
- **config:** 🐛 etiquetas de parámetros sin términos técnicos (bf9366a)
- **platform:** 🐛 cerrar el acceso de la plataforma a datos de las distribuidoras (6e26481)
- **platform:** 🐛 permisos y vigencia de la empresa propia (57d3eb7)
- **rutas:** 🐛 la ruta del chofer usa la Routes API de Google (9cd4ca1)
- **pedidos:** 🐛 el recargo por medio de pago no se aplica al cobro de envases (fa1abb5)
- **lectura-documentos:** 🐛 decidir una propuesta compara el vencimiento al milisegundo (ec01cf8)
- **seed-demo:** 🐛 la purga borra las lecturas de documentos y el cobro de envases se activa después de confirmar (9b87063)
- **lectura-documentos:** 🐛 el listado de lecturas trae el adjunto de cada una (cdc08bf)
- **validacion:** «1 elemento» y «1 carácter» en singular, y las vacías del pedido se nombran Vacías (a317144)
- **pedidos:** cancelar como administrador borra las vacías que había declarado el chofer (F35 E4) (9871703)
- **catalogo:** Swagger publica el precio del envase como número (27c1e05)
- **lector:** rechazar sin motivo responde que el motivo es obligatorio (39c2e3e)
- **usuarios:** GET /users ordenado por fecha de alta con desempate por id (dd98a5f)
- **mensajes:** validaciones, códigos HTTP y errores en castellano con etiquetas legibles (3defd23)
- **hoja-de-ruta:** RoutePlan registrada en el módulo del lote y spec que arma la metadata con las entidades que carga la app (103074c)
- **mensajes:** errores y respuestas de la API en castellano, sin ids ni texto interno (2423fae)
- **zonas:** la vigencia sólo-fecha se toma en día argentino (desde 00:00, hasta inclusive) (bcd8380)
- **recompra:** el total de la invitación sale de la misma cotización que el pedido (7af3149)
- **flota:** el alta y la edición de una tarea toman el turno sólo-fecha como día argentino (8cbbbd1)
- **flota:** el turno agendado de la tarea mueve o cancela la ventana confirmada del planificador (29b6003)
- **pagos:** la bandeja de avisos de Mercado Pago no borra nada salvo que se configure la retención (borrado lógico) (f775213)
- **pagos:** el pago sin completar de un pedido cancelado ya no dice «Esperando el pago» (93e003a)
- **pagos:** el pago pasa a reintegrado en la misma transacción que cierra la devolución y asienta el egreso (d7a0be0)
- **precios:** el carrito y la recompra aplican las promociones por cantidad con la misma regla que el pedido (edb732a)
- **despacho:** no ofrecer pedidos a un chofer con un pedido en curso (677f5cb)
- **pagos:** estados de Mercado Pago que impactan en el pedido, vencimiento del link y pago reintentado en el mismo checkout (37725b7)
- **flota:** el planificador acepta por API los días de taller, la vigencia del uso, la anticipación en km y el correo al chofer (65fc4d6)
- **seed:** la demo vuelve a sembrarse completa y la purga cubre gestión, caja y flota sin tocar otras distribuidoras (dc6dceb)
- **migraciones:** entidades de seguros y reintegros alineadas con sus migraciones (sin enumName por defecto, exclusión de pólizas declarada) (5f96271)
- **auditoria:** la bitácora de operaciones guarda el recurso real en las rutas versionadas (/api/v1, /api/v2) (93754b3)
- **exportes:** la auditoría de datos se exporta por la lectura v2, con el filtro origin y el origen técnico (5acc09d)
- **auditoria:** las lecturas de la bandeja quedan registradas con la distribuidora del admin (9a153ca)
- **pedidos:** un pedido de Mercado Pago sin pagar no se ofrece, no se acepta ni se asigna (la reserva con seña paga sí) (70726c4)
- **clientes:** orden estable en el listado de dados de baja (la paginación no repite filas) (564e3cc)
- **comprobantes:** el aviso en vivo del comprobante incluye la distribuidora (el superadmin filtra por la que mira) (b7570e6)
- **clientes:** el cliente dado de alta desde el panel queda vinculado a la distribuidora; baja y reactivación por empresa (API v2) (cea2702)
- **order,gascylinder:** asentar la reasignación de chofer en el historial y no vender garrafas desactivadas (9a09c10)
- **api:** operationId de Swagger sin el sufijo de versión, iguales a los de antes del versionado (e05a549)
- **back:** revisión final — checkout de MercadoPago por el total exacto, migraciones que adaptan el historial e instalación desde cero, seriales normalizados y seña de reserva (b1ca54a)
- **envases:** validaciones de dueño, estado y bloqueo en asignación y transición, y depósito de la recepción con orden (c73ab16)
- **pedidos:** el título del renglón es el tipo del producto, sin repetir «Garrafa» (02ab68d)
- **pedidos,pagos:** reintegro del recargo express con outbox y reintento, devolución parcial por monto devuelto y express sin cambio de dirección (048694d)
- **flota:** el siniestro se registra siempre, odómetro coherente con las tareas, avisos escapados y migraciones reversibles en cualquier orden (29eac87)
- **config:** la ruta del despacho express gana a la ruta genérica de procesos (859f50d)
- **flota:** el tipo de documento del plan acepta null para quitarlo (874fe03)
- **compras,incidencias:** anular una recepción con el depósito dado de baja responde 409 y el chofer no reporta sobre pedidos ajenos (404/410) (44fc206)
- **seed:** scripts con ts-node --files y perfil de staff recreado tras la purga (6599bc7)
- **seguridad,pagos,pedidos:** blindaje de la revisión integral (799b67e)
- **stock,compras,camion:** blindaje del libro, del costo promedio y de la carga del camión (b6d2a58)
- **idempotencia:** la misma clave con otros datos responde 422 en lugar de devolver la respuesta guardada (f168e3a)
- **pagos:** resolver un impago cierra su incidencia en la misma transacción; pérdidas con campos propios y ventas sólo pagadas (d212ee1)
- **order:** el chofer no puede marcar entregado sin el QR del cliente (129944b)
- **order:** transacción colgada al aceptar y entregar, timeouts de sesión con 503, y fechas y franjas en día argentino (9c7cd8c)
- **order:** desempatar por id el orden de los listados paginados de pedidos (a3ea8f9)
- **fotos:** firmar la foto del usuario anidado en chofer y cliente, y permitir la propia en "ver como" (be4f15b)
- **personal:** enums con el nombre por defecto para que las migraciones no den diff de esquema (72dd067)
- **despacho:** tope de 3 ofertas vencidas por chofer y pedido (d22e59b)
- **reclamos:** enlace de la foto sin 404 y tests de integración estables (f0b5b98)
- **despacho:** re-ofrecer pedidos con oferta vencida tras un cooldown y avisar order:no-drivers (f37e8ee)
- reglas de vehículo en uso, bajas, reclamos y coherencia con los contratos (4db05f3)
- **pedidos:** la asignación manual genera el código de entrega del QR (3d2da04)
- **choferes:** separar la habilitación del admin de la presencia del chofer (70b70be)
- **direcciones:** desmarcar la principal no deja al cliente sin ninguna (e6ffd75)
- **orders:** el filtro de estado acepta out_for_delivery, el valor que devuelve la respuesta (042cfaf)
- **users:** "Ver como" ya no deja afuera al administrador general (5feef1b)
- **api:** un 404 ya no revela la ruta del servidor (H-03) (622768f)
- **api:** búsqueda en el catálogo de garrafas y tipo de los cambios auditados (cdd3033)
- **gitignore:** la regla .env.bak* se habia pegado a *.pid.lock (ea38914)
- **seed:** crear la distribuidora antes que los usuarios (4a8dd07)
- **seed:** usar los servicios de registro que existen hoy (d99c250)

### Mejoras internas

- **demo:** renombrar la distribuidora de demostración a "Distribuidora Demo" (slug demo) (1fccefc)
- **s3:** S3 como único proveedor de archivos en src/s3, sin driver local (6de4440)
- las cuatro mejoras de las bases (H-90 a H-93) (5323bee)
- backend alineado a Nest y TypeScript estricto, aislamiento entre distribuidoras y modelo de datos completo (d961ae4)

### Documentacion

- **swagger:** parámetros del despacho con el radio de choferes por terminar (cb27bb2)
- **swagger:** declarar los 400/409 que la API devuelve y no estaban documentados (35d9192)
- **swagger:** los parámetros de module-config los leen los módulos M2 a M5, que ya existen (7447730)
- **swagger:** los campos opcionales de los datos bancarios declaran su tipo (el panel los tipaba como objeto) (5f18c5f)
- la documentación del repo pasa a splg-docs; queda un README que apunta allí (b0fbef1)
- **back:** la documentación técnica pasa a splg-docs/sistema/back (9512852)

### Mantenimiento

- 👷 el deploy corre el gate completo antes de publicar (2a58062)
- 👷 el deploy sólo acepta commits que ya están en main (810dac0)
- 👷 deploy de la API al servidor con avisos a Telegram (3769836)
- **despliegue:** 🔧 imagen de producción y compose del servidor (8a4d292)
- **chat:** ✅ el cupo de la bandeja quita la marca del id al dar 429 (7e4ef28)
- 👷 mostrar la salida completa del revisor automático (#4) (b56aedc)
- **integración:** ✅ huecos de la matriz T7 y el cierre v2 de una tarea ya cerrada da 409 (006d1b4)
- **ruteo:** ✅ la medición de tiempo de planFleet corre aparte y en serie (5c799a0)
- **integración:** ✅ matriz HTTP T7 de vehículos, flota v1 y v2 y seguros (feb29b9)
- 👷 el verify corre con 4 GB de heap para que Jest no se quede sin memoria (441ab7a)
- **migraciones:** 🔧 el data-source resuelve entidades y migraciones relativo a su archivo (4e7c367)
- **matriz-http:** ✅ tanda T6 de envases, stock, depósitos y recupero, con dos arreglos (2640944)
- **matriz-http:** tanda T5 de entregas, rendiciones, recorridos y cargas del camión con todos sus códigos (ec0b6a0)
- **flota:** el aviso por hora de la distribuidora no depende de la fecha real (eb11d98)
- **demo:** precios de recarga y de envase de noviembre de 2026 (5003bd8)
- **entidades:** el spec carga los módulos sin el raíz y termina solo en la CI (69431c1)
- **entidades:** el spec de autoLoadEntities corre sin .env, como en la CI (872726d)
- **matriz-http:** tanda T4 — distribuidoras, configuración, zonas, franjas y rutas (7980102)
- **procesos:** la suite de monitoreo frena los crons reales (8dea95c)
- **matriz-http:** tanda T3 — clientes, direcciones, cuentas corrientes y recompra (7383bba)
- **procesos:** la purga compara sólo los procesos que sembró el test (4603a30)
- **matriz-http:** tanda T2 — pedidos v1 y v2, express, carrito y calificaciones (9a65d46)
- **matriz-http:** tanda T1 — validaciones y códigos HTTP de auth, registro, usuarios, roles, admin, salud, correo y fotos (c7815fa)
- **integracion:** suite completa sin quedarse sin memoria y con los procesos y columnas nuevas (015e084)
- **recompra:** las fechas del aviso no dependen del día en que corre el test (d9031c3)
- **recupero:** el reloj del caso parte del presente para que los vencimientos no queden detrás del now() de la base (f047edb)
- **integracion:** suite completa en verde y purga del seed que conserva las credenciales de Mercado Pago (609ea0f)
- vuelve la revisión automática de cada PR (6f9a847)
- saca la configuración local del entorno y los revisores automáticos del repositorio (a87ae94)
- checks e integración en cada PR a develop, revisores automáticos en castellano y el test de filtros por fecha independiente de la zona horaria (2a77fc2)
- **route-batch:** fijar el reloj del test para que las ofertas no venzan según el día en que corre (7fb6a89)
- **auditoria:** mapa completo de la auditoría tras recompra, recupero y cuentas de Mercado Pago (aa0ef80)
- **auditoria:** el caso del teléfono con cero adelante usa números válidos para CHK_user_telefono (5b2553b)
- **demo:** fotos reales con licencia libre en vez de las figuras generadas (reclamos, incidencias, proveedores, envases y cargas) (3830888)
- **http:** sin keep-alive y escuchando una sola vez en los tests por HTTP (fallaban al azar con la suite en paralelo) (1b50a78)
- **pdf:** el test HTTP del controller escucha una sola vez (no más «socket hang up» con la suite en paralelo) (3ef864c)
- **envases:** reloj fijo en el test de vigencia; los días restantes son de calendario (80fcdd9)
- **dev:** sacar MinIO del docker-compose; el entorno local es sólo Postgres y Redis (a226aa9)
- **postman:** colección completa regenerada desde el OpenAPI contra la demo (a3557ea)
- Jest más estricto (pisos de cobertura por módulo, reglas de eslint-plugin-jest y mocks limpios) (f24edb5)
- AGENTS.md, script verify y checks en cada PR (d1f51d9)
- **postman:** colección completa con casos de éxito y de fallo (ef645ac)
- la version se calcula sola en cada merge a main (daaadb0)
- tag y Release automaticos al mergear a main (4b07071)
- mover ignores de herramientas locales a .git/info/exclude (6dcac51)

