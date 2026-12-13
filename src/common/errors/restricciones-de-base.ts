/**
 * Mensajes en castellano para las restricciones que la base impone además del
 * back (CHECK, índices únicos, exclusiones y claves foráneas). Cada regla ya la
 * valida el back con un 400/409 legible antes de llegar a la base; esto cubre
 * lo que se escapa (dos operaciones al mismo tiempo, un camino sin validar) para
 * que el cliente reciba el motivo y no un 500.
 *
 * La clave es el nombre de la restricción o del índice, que Postgres informa en
 * `constraint` del error.
 */
export const MENSAJES_DE_RESTRICCIONES: Readonly<Record<string, string>> = {
  // Pedido
  CHK_order_intentos_codigo:
    'Los intentos del código de entrega no pueden ser negativos',
  CHK_order_montos: 'Los montos del pedido no pueden ser negativos',
  CHK_order_total_formula:
    'El total del pedido no coincide con la suma de ítems, recargos y envío',
  CHK_order_sin_transferencia:
    'La distribuidora ya no acepta transferencias. Elegí efectivo o Mercado Pago.',
  CHK_repurchase_invitation_sin_transferencia:
    'La distribuidora ya no acepta transferencias. Elegí efectivo o Mercado Pago.',
  CHK_order_pago_coherente:
    'El tipo de pago no corresponde al medio de pago elegido',
  CHK_order_aceptado_fecha:
    'Un pedido aceptado, en camino o entregado tiene que tener la fecha de aceptación',
  CHK_order_en_camino_fecha:
    'Un pedido en camino o entregado tiene que tener la fecha de salida',
  CHK_order_entregado_fecha:
    'La fecha de entrega sólo corresponde a un pedido entregado (y es obligatoria en ese caso)',
  CHK_order_confirmacion_con_entrega:
    'La ubicación de la confirmación sólo corresponde a un pedido entregado',
  CHK_order_confirmacion_precision:
    'La precisión del GPS al confirmar la entrega va de 0 a 10000 metros',
  CHK_order_confirmacion_distancia:
    'La distancia al domicilio al confirmar la entrega no puede ser negativa',
  CHK_order_confirmacion_fuera_de_radio:
    'Marcar la entrega fuera del radio requiere la ubicación de la confirmación',
  CHK_order_confirmacion_rol:
    'La entrega la confirma el chofer, un administrador o un super administrador',
  CHK_order_chofer_asignado:
    'Un pedido aceptado, en camino o entregado tiene que tener chofer asignado',
  CHK_order_cancelado_motivo:
    'Para cancelar un pedido hay que indicar el motivo',
  CHK_customer_veto_motivo: 'Para vetar a un cliente hay que indicar el motivo',
  CHK_customer_veto_levantado:
    'Un veto levantado tiene que llevar la fecha en que se levantó',
  UQ_customer_veto_vigente: 'El cliente ya está vetado por esta distribuidora',
  CHK_customer_distributor_baja:
    'La baja del cliente en la distribuidora tiene que llevar su fecha',
  CHK_order_item_cantidad:
    'La cantidad de cada renglón tiene que ser mayor a 0',
  CHK_order_item_importes: 'Los importes de un renglón no pueden ser negativos',
  UQ_order_item_pedido_producto:
    'El pedido ya tiene un renglón de esa garrafa: sumá la cantidad en el mismo renglón',
  CHK_cart_item_cantidad:
    'La cantidad de un producto en el carrito va de 1 a 999',
  CHK_cart_item_precio: 'El precio de un producto no puede ser negativo',
  // Pagos
  CHK_payment_importe: 'El importe del pago tiene que ser mayor a 0',
  CHK_payment_refund_importe:
    'El importe del reintegro tiene que ser mayor a 0',
  CHK_payment_refund_intentos:
    'Los intentos de un reintegro no pueden ser negativos',
  CHK_payment_refund_exito_fecha:
    'Un reintegro exitoso tiene que tener la fecha en que se devolvió',
  // Caja, cuentas corrientes, rendiciones y comisiones
  CHK_cash_session_montos:
    'Los importes de apertura y de arqueo no pueden ser negativos',
  CHK_cash_session_cierre_fecha:
    'La fecha de cierre sólo corresponde a una sesión cerrada (y es obligatoria en ese caso)',
  CHK_cash_session_cierre_completo:
    'Una sesión de caja cerrada necesita quién la cerró, lo contado, lo esperado y su diferencia',
  CHK_cash_session_periodo:
    'La sesión de caja no puede cerrarse antes de haberse abierto',
  CHK_customer_account_plazo_maximo:
    'El plazo de pago de la cuenta corriente no puede superar los 365 días',
  CHK_customer_account_cerrada_sin_saldo:
    'Una cuenta corriente con saldo no se puede cerrar',
  CHK_customer_account_cuit: 'El CUIT de la cuenta corriente no es válido',
  CHK_customer_account_entry_vencimiento:
    'El vencimiento no puede ser anterior a la fecha del asiento',
  CHK_driver_settlement_montos:
    'Los importes de la rendición no pueden ser negativos',
  CHK_driver_settlement_presentada:
    'Una rendición presentada necesita la fecha de presentación y el efectivo declarado',
  CHK_driver_settlement_aprobada:
    'La fecha de aprobación sólo corresponde a una rendición aprobada (y es obligatoria en ese caso)',
  CHK_driver_settlement_diferencia:
    'La diferencia de la rendición no coincide con declarado + gastos - esperado',
  CHK_driver_settlement_order_importe:
    'El importe de un pedido rendido no puede ser negativo',
  CHK_driver_settlement_collection_importe:
    'El importe de un cobro rendido tiene que ser mayor a 0',
  CHK_driver_liquidation_periodo:
    'El período de la liquidación empieza después de terminar',
  CHK_driver_liquidation_montos:
    'Los montos de la liquidación no cierran: neto = bruto - deducciones, sin negativos',
  CHK_driver_liquidation_aprobada:
    'Una liquidación aprobada o pagada necesita la fecha de aprobación',
  CHK_driver_liquidation_pagada:
    'La fecha de pago sólo corresponde a una liquidación pagada (y es obligatoria en ese caso)',
  CHK_driver_liquidation_anulada:
    'La fecha de anulación sólo corresponde a una liquidación anulada (y es obligatoria en ese caso)',
  CHK_commission_rule_porcentaje:
    'Una comisión porcentual no puede superar el 100 %',
  CHK_commission_entry_importe: 'El importe de la comisión no puede ser 0',
  CHK_commission_entry_signo:
    'El signo de la comisión no corresponde a su tipo (la comisión por entrega suma; el faltante resta)',
  EXC_commission_rule_solapada:
    'Se solapa con otra regla de comisión vigente del mismo alcance: cerrá esa regla antes de crear o cambiar ésta',
  // Catálogo y envases
  CHK_gas_cylinder_valores:
    'El precio y el peso tienen que ser mayores a 0; el stock, el déficit y el costo no pueden ser negativos',
  CHK_gas_cylinder_tipo: 'El tipo de garrafa no puede estar vacío',
  UQ_gas_cylinder_tipo_normalizado:
    'Ya existe una garrafa con ese tipo (no se distinguen mayúsculas ni espacios)',
  CHK_promocion_descuento: 'El descuento de una promoción va de 0,01 % a 99 %',
  CHK_cylinder_garantia: 'La garantía del envase no puede ser negativa',
  CHK_cylinder_cliente_segun_estado:
    'Un envase está con un cliente si y sólo si su estado es «con cliente»',
  CHK_cylinder_vencimiento:
    'El vencimiento del envase no puede ser anterior a su fabricación',
  CHK_cylinder_serial: 'El serial del envase no puede estar vacío',
  UQ_cylinder_serial_normalizado:
    'Ya existe un envase con ese serial (no se distinguen mayúsculas ni espacios)',
  CHK_cylinder_movement_cambio:
    'El movimiento del envase tiene que cambiar de estado (o llevar una nota si es una anotación del historial)',
  CHK_payment_estado_no_retrocede:
    'El estado de un pago no retrocede: un pago aprobado sólo puede pasar a reclamo, devuelto o contracargo',
  CHK_payment_historial_solo_crece:
    'El historial de estados de un pago sólo se agrega: no se quitan ni se cambian entradas',
  CHK_payment_detalle_del_estado:
    'El motivo del estado del pago no puede estar vacío',
  CHK_payment_historial_es_lista:
    'El historial de estados del pago tiene que ser una lista',
  CHK_cylinder_inspection_vencimiento:
    'El próximo vencimiento tiene que ser posterior a la revisión',
  CHK_cylinder_inspection_proxima:
    'Una revisión que no es rechazada necesita la fecha del próximo vencimiento',
  CHK_stock_movement_origen_destino_distintos:
    'El movimiento de stock tiene que cambiar de lugar o de condición',
  CHK_stock_adjustment_notas: 'El ajuste de stock necesita una nota',
  CHK_customer_container_account_owned:
    'La cantidad de envases propios no puede ser negativa',
  CHK_customer_container_movement_quantity:
    'El movimiento de envases tiene que tener una cantidad distinta de cero',
  CHK_customer_container_movement_note:
    'El ajuste de envases necesita una nota de entre 10 y 500 caracteres',
  // Compras
  CHK_purchase_order_cancelada:
    'Una orden de compra cancelada necesita el motivo',
  CHK_purchase_order_cerrada_corta:
    'Una orden de compra cerrada con faltante necesita el motivo',
  CHK_purchase_order_emitida:
    'Una orden de compra emitida necesita la fecha de emisión',
  CHK_purchase_order_total:
    'El total de la orden de compra no puede ser negativo',
  CHK_purchase_receipt_total: 'El total de la recepción no puede ser negativo',
  CHK_purchase_receipt_anulada_fecha:
    'La fecha de anulación sólo corresponde a una recepción anulada (y es obligatoria en ese caso)',
  CHK_purchase_receipt_anulacion_datos:
    'Una recepción anulada necesita el motivo y quién la anuló',
  CHK_supplier_cuit: 'El CUIT del proveedor no es válido',
  // Cargas de camión
  CHK_truck_load_salida:
    'Una carga en ruta o posterior necesita la fecha de salida',
  CHK_truck_load_regreso:
    'Una carga regresada o cerrada necesita la fecha de regreso',
  CHK_truck_load_cierre:
    'Una carga cerrada o cancelada necesita la fecha de cierre',
  CHK_truck_load_cancelada: 'Una carga cancelada necesita el motivo',
  // Flota
  CHK_traffic_fine_pago_voluntario:
    'El pago voluntario tiene que ser mayor a 0 y no superar el importe de la multa',
  CHK_traffic_fine_importe_pagado: 'El importe pagado tiene que ser mayor a 0',
  CHK_traffic_fine_pagada_datos:
    'Una multa pagada necesita la fecha y el importe del pago',
  CHK_traffic_fine_anulada_fecha:
    'Una multa anulada necesita la fecha de anulación',
  CHK_fuel_load_precio: 'El precio por litro tiene que ser mayor a 0',
  CHK_fuel_load_odometro: 'El odómetro no puede ser negativo',
  CHK_vehicle_accident_montos:
    'Los importes del siniestro no pueden ser negativos ni el reintegro superar el costo de reparación',
  CHK_vehicle_accident_cerrado_fecha:
    'Un siniestro cerrado necesita la fecha de cierre',
  CHK_maintenance_task_valores:
    'El costo, los kilómetros y el odómetro de la tarea no pueden ser negativos',
  CHK_maintenance_task_un_sujeto:
    'La tarea tiene que ser de un vehículo, de un chofer o de un empleado (uno solo)',
  CHK_maintenance_task_hecha_fecha:
    'Una tarea realizada necesita la fecha en que se hizo',
  CHK_tire_valores:
    'El costo, los kilómetros y los recapados del neumático no pueden ser negativos',
  CHK_tire_montaje:
    'Un neumático montado necesita vehículo y posición (y uno que no está montado no los tiene)',
  CHK_window_proposal_ventana:
    'La ventana de taller tiene que terminar después de empezar',
  CHK_window_proposal_respuesta:
    'Una propuesta respondida lleva la fecha de respuesta y, si se rechaza, el motivo',
  CHK_window_proposal_alternativa:
    'La alternativa del chofer es una ventana completa que termina después de empezar',
  UQ_window_proposal_caso_pendiente:
    'El caso ya tiene una propuesta esperando respuesta del chofer',
  UQ_window_proposal_caso_orden: 'El caso ya tiene una propuesta con ese orden',
  CHK_planning_case_ventana:
    'La ventana elegida tiene que ser completa y terminar después de empezar',
  CHK_planning_case_estado:
    'El estado del caso no coincide con sus datos (escalado, acordado o confirmado)',
  UQ_planning_case_tarea_abierto:
    'La tarea ya tiene un caso de planificación abierto',
  CHK_platform_technical_setting_valor:
    'El valor del ajuste técnico está fuera de su rango',
  CHK_platform_technical_setting_motivo:
    'El motivo del cambio tiene que tener entre 5 y 500 caracteres',
  CHK_module_config_sin_tecnicos:
    'Los ajustes técnicos de los procesos los fija la plataforma',
  CHK_module_config_despacho:
    'Algún parámetro del despacho está fuera de su rango',
  CHK_module_config_planificador:
    'Algún parámetro del planificador de flota está fuera de su rango',
  CHK_vehicle_usage_log_valores:
    'Los kilómetros, pedidos y horas de ruta no pueden ser negativos',
  CHK_vehicle_assignment_periodo:
    'La liberación del vehículo no puede ser anterior a su asignación',
  EXC_vehicle_assignment_vehiculo_solapada:
    'El vehículo ya está asignado a otro chofer en ese período',
  EXC_vehicle_assignment_chofer_solapada:
    'El chofer ya tiene otro vehículo asignado en ese período',
  CHK_car_patente:
    'La patente no es válida: tiene que ser AAA123 o AA123AA, en mayúsculas y sin espacios',
  UQ_car_patente_distribuidora_vigente:
    'Ya hay un vehículo vigente con esa patente en la distribuidora',
  // Personas
  CHK_delivery_calificacion: 'La calificación va de 0 a 5',
  CHK_customer_consumo: 'El consumo mensual tiene que ser mayor a 0',
  CHK_customer_aviso_recompra:
    'Los días de aviso de recompra tienen que estar entre 1 y 30',
  CHK_module_config_recompra:
    'Algún parámetro de la recompra anticipada está fuera de su rango',
  UQ_repurchase_invitation_abierta:
    'El cliente ya tiene una invitación de recompra abierta',
  CHK_employee_nacimiento:
    'La fecha de nacimiento tiene que ser anterior a la de ingreso',
  CHK_employee_cuil: 'El CUIL no es válido',
  CHK_employee_email: 'El correo personal no es válido',
  CHK_employee_cbu: 'El CBU tiene que tener 22 dígitos',
  CHK_user_telefono:
    'El teléfono tiene que estar en formato internacional (E.164), por ejemplo +5493794123456',
  CHK_user_email: 'El correo no es válido',
  UQ_user_email_minusculas:
    'Ya existe un usuario con ese correo (no se distinguen mayúsculas)',
  CHK_rating_valores:
    'La calificación va de 1 a 5 estrellas, no puede ser a uno mismo y, si se oculta, lleva fecha',
  UQ_user_address_principal: 'El usuario ya tiene otra dirección principal',
  // Agenda y zonas
  CHK_time_slot_horario: 'La hora de inicio tiene que ser anterior a la de fin',
  CHK_time_slot_capacidad: 'La capacidad de la franja tiene que ser mayor a 0',
  UQ_time_slot_nombre_activa: 'Ya existe una franja con ese nombre',
  EXC_time_slot_solapada:
    'La franja se solapa con otra franja activa de la distribuidora',
  EXC_employee_attendance_solapada:
    'La jornada se solapa con otra jornada del mismo empleado',
  CHK_coverage_zone_vigencia:
    'La vigencia de la zona tiene que terminar después de empezar',
  CHK_coverage_zone_nombre: 'El nombre de la zona no puede quedar vacío',
  UQ_coverage_zone_nombre_activa: 'Ya existe una zona activa con ese nombre',
  UQ_coverage_zone_prioridad_activa:
    'Ya existe una zona activa con esa prioridad: cada zona tiene una prioridad distinta',
  CHK_route_batch_stop_secuencia: 'El orden de la parada empieza en 1',
  UQ_route_batch_stop_secuencia: 'Ya hay otra parada con ese orden en la ruta',
  UQ_route_batch_stop_pedido_activo:
    'El pedido ya está en otra hoja o recorrido',
  CHK_route_batch_stop_ventana:
    'La franja estimada de la parada tiene que tener inicio y fin, y terminar después de empezar',
  CHK_route_batch_stop_salida:
    'Una parada que salió de la hoja necesita el motivo y la fecha de salida, y al revés',
  CHK_route_batch_stop_tramo_min: 'El tramo de la parada no puede ser negativo',
  CHK_route_plan_propuesta:
    'Una planificación con la propuesta armada necesita la fecha de la propuesta (una planificación abierta se puede cerrar sin propuesta)',
  CHK_route_plan_cierre:
    'La planificación cerrada necesita su fecha de cierre, y sólo ella',
  UQ_route_plan_dia:
    'Ya hay una planificación de ese día para la distribuidora',
  CHK_route_batch_hoja_fecha:
    'Sólo la hoja de ruta lleva fecha de reparto, y toda hoja de ruta la lleva',
  CHK_route_batch_estados_oferta:
    'Un lote ofrecido no puede estar en borrador ni confirmado',
  CHK_route_batch_estados_hoja:
    'Una hoja de ruta no puede estar formándose ni ofrecida',
  CHK_route_batch_hoja_confirmada:
    'Una hoja confirmada necesita chofer, vehículo y la fecha de confirmación',
  CHK_route_batch_hoja_iniciada:
    'Una hoja en curso necesita la fecha de inicio',
  CHK_route_batch_unidades: 'Las garrafas de la hoja no pueden ser negativas',
  CHK_route_batch_pico: 'El pico de envases de la hoja no puede ser negativo',
  CHK_route_batch_totales:
    'La distancia y la duración de la hoja no pueden ser negativas',
  CHK_route_batch_hoja_numero:
    'Sólo la hoja de ruta lleva número, y empieza en 1',
  CHK_route_batch_metodo:
    'El método de orden de la hoja tiene que ser nn_2opt o manual',
  CHK_route_batch_matriz:
    'El origen de los tiempos de la hoja tiene que ser osrm, google o haversine',
  CHK_route_batch_propuesta_por:
    'Quien propuso la hoja tiene que ser el sistema o un administrador',
  UQ_route_batch_hoja_chofer_dia:
    'El chofer ya tiene otra hoja de ruta confirmada o en curso ese día',
  UQ_route_batch_hoja_vehiculo_dia:
    'El vehículo ya tiene otra hoja de ruta confirmada o en curso ese día',
  UQ_route_batch_numero: 'Ya existe una hoja con ese número',
  CHK_car_max_cylinders:
    'La cantidad de garrafas del vehículo tiene que ser mayor que cero',
  CHK_module_config_hoja_de_ruta:
    'Algún parámetro de la hoja de ruta está fuera de su rango',
  CHK_order_dispatch_offer_vencimiento:
    'La oferta tiene que vencer después de ofrecerse',
  UQ_order_dispatch_offer_viva:
    'Ya hay una oferta vigente de este pedido para ese chofer',
  UQ_order_dispatch_offer_aceptada: 'El pedido ya tiene una oferta aceptada',
  CHK_document_sequence_valores: 'La numeración del documento no es válida',
  // Formatos
  CHK_distributor_cuit:
    'El CUIT de la distribuidora tiene que tener 11 dígitos, sin guiones',
  CHK_distributor_slug:
    'El identificador de la distribuidora sólo admite minúsculas, números y guiones',
  CHK_distributor_cbu:
    'El CBU de la distribuidora tiene que tener 22 dígitos con los verificadores correctos',
  CHK_distributor_alias:
    'El alias de la distribuidora tiene entre 6 y 20 caracteres: letras, números, punto y guion',
  CHK_distributor_titular:
    'El titular de la cuenta de la distribuidora tiene que tener al menos 2 caracteres',
  CHK_warehouse_codigo:
    'El código del depósito admite hasta 12 caracteres: mayúsculas, números, guion y guion bajo',
  CHK_warehouse_ubicacion:
    'La ubicación del depósito tiene que tener la latitud entre -90 y 90 y la longitud entre -180 y 180',
  CHK_claims_textos:
    'El motivo y la descripción del reclamo no pueden estar vacíos',
  CHK_incident_descripcion: 'La descripción del incidente no puede estar vacía',
  EXC_driver_liquidation_periodo_solapado:
    'El período se superpone con otra liquidación del mismo chofer que no está anulada',
  CHK_customer_account_allocation_tope:
    'Lo imputado a un asiento de la cuenta corriente no puede superar su importe',
  // Largo de los textos, importes y fechas (tanda V2)
  CHK_claims_largo_de_textos:
    'El motivo del reclamo admite hasta 120 caracteres; la descripción y la resolución, hasta 1000',
  CHK_incident_largo_de_textos:
    'La descripción y la resolución de la incidencia admiten hasta 1000 caracteres',
  CHK_rating_largo_de_textos:
    'El comentario y el motivo de moderación de una calificación admiten hasta 500 caracteres',
  CHK_order_nota_de_impago_largo:
    'La nota de resolución del impago admite entre 10 y 500 caracteres',
  CHK_traffic_fine_pago_contra_importe:
    'Lo pagado de una multa no puede superar su importe',
  CHK_purchase_order_fecha_esperada:
    'La fecha esperada de entrega no puede ser anterior al día en que se creó la orden',
  CHK_customer_account_entry_cobro_mayor_a_la_deuda:
    'El cobro supera la deuda de la cuenta corriente: registrá una nota de crédito por la diferencia',
  CHK_cylinder_fabricacion_futura:
    'La fecha de fabricación del envase no puede ser futura',
  CHK_driver_settlement_fecha_futura:
    'No se puede abrir la rendición de un día futuro',
  CHK_fuel_load_odometro_monotono:
    'El kilometraje de la carga no encaja entre el de la carga anterior y el de la siguiente; si es una corrección, indicá la nota',
  CHK_maintenance_task_odometro_monotono:
    'El kilometraje de la tarea no encaja entre el de la tarea anterior y el de la siguiente del vehículo',
  CHK_tire_event_odometro_monotono:
    'El kilometraje del movimiento es menor que el último del neumático en ese vehículo',
  // Transiciones de estado (triggers de la base)
  CHK_order_transicion_de_estado:
    'El pedido no puede pasar a ese estado desde el estado en que está',
  CHK_cylinder_transicion_de_estado:
    'El envase no puede pasar a ese estado desde el estado en que está',
  CHK_driver_settlement_transicion_de_estado:
    'La rendición no puede pasar a ese estado desde el estado en que está',
  CHK_driver_liquidation_transicion_de_estado:
    'La liquidación no puede pasar a ese estado desde el estado en que está',
  CHK_purchase_order_transicion_de_estado:
    'La orden de compra no puede pasar a ese estado desde el estado en que está',
  CHK_truck_load_transicion_de_estado:
    'La carga del camión no puede pasar a ese estado desde el estado en que está',
  CHK_claims_transicion_de_estado:
    'El reclamo no puede pasar a ese estado desde el estado en que está',
  CHK_customer_account_transicion_de_estado:
    'La cuenta corriente no puede pasar a ese estado desde el estado en que está',
  CHK_order_dispatch_offer_transicion_de_estado:
    'La oferta de despacho no puede pasar a ese estado desde el estado en que está',
  CHK_route_batch_transicion_de_estado:
    'El lote de recorrido no puede pasar a ese estado desde el estado en que está',
  // Cajas de cobro de las ventas
  CHK_cash_collection_settings_mercadopago_billetera:
    'La caja de Mercado Pago tiene que ser una billetera',
  CHK_cash_collection_settings_transferencia_banco:
    'La caja de transferencias tiene que ser una cuenta de banco',
  UQ_cash_movement_cobro_de_venta:
    'Ese cobro, comisión, devolución o transferencia ya está asentado en una caja',
  // Saldos contra el libro (constraint triggers diferidos)
  CHK_cash_box_saldo_contra_libro:
    'El saldo de la caja no coincide con la suma de sus movimientos: la operación se deshizo',
  CHK_stock_balance_saldo_contra_libro:
    'La existencia no coincide con la suma de los movimientos de stock: la operación se deshizo',
  CHK_customer_account_saldo_contra_libro:
    'El saldo de la cuenta corriente no coincide con la suma de sus asientos: la operación se deshizo',

  // Bandeja de avisos del administrador
  UQ_admin_notification_dedupe: 'Ese aviso ya está en la bandeja',
  CHK_admin_notification_texto:
    'El aviso necesita tipo, título y clave que no estén vacíos',
  CHK_admin_notification_destino:
    'El destino del aviso lleva entidad e id, o ninguno de los dos',
  CHK_admin_notification_destinatario:
    'Un aviso para una persona tiene que ser de una distribuidora',

  // Seguros de los vehículos
  CHK_insurer_cuit: 'El CUIT de la aseguradora no es válido',
  CHK_insurer_enlaces:
    'El enlace de pago tiene que ser https y la web, http o https',
  CHK_insurer_transferencia:
    'El alias (6 a 20 caracteres) o el CBU (22 dígitos) de la aseguradora no es válido, o falta el titular',
  CHK_insurer_nombre: 'El nombre de la aseguradora necesita al menos 2 letras',
  UQ_insurer_nombre_vigente: 'Ya hay una aseguradora con ese nombre',
  CHK_insurance_policy_vigencia:
    'La póliza tiene que vencer después de que empieza',
  CHK_insurance_policy_cancelada:
    'Una póliza cancelada necesita la fecha y el motivo',
  CHK_insurance_policy_textos:
    'El número de póliza y la cobertura no pueden estar vacíos',
  UQ_insurance_policy_numero_vigente:
    'Ya hay una póliza con ese número para la aseguradora',
  EXC_insurance_policy_solapada:
    'El vehículo ya tiene una póliza vigente en esas fechas: cancelala o renová desde su vencimiento',
  CHK_insurance_installment_importe:
    'El importe de la cuota tiene que ser mayor a 0',
  CHK_insurance_installment_numero:
    'El número de cuota tiene que estar entre 1 y el total',
  CHK_insurance_installment_gracia:
    'La gracia no puede ser anterior al vencimiento de la cuota',
  CHK_insurance_installment_pagada:
    'Una cuota paga necesita la fecha, el importe, quién pagó, el egreso de caja y el comprobante',
  UQ_insurance_installment_numero: 'La póliza ya tiene esa cuota',
  // Roles del personal del panel (F37)
  UQ_staff_role_nombre_vigente: 'Ya existe un rol con ese nombre',
  UQ_staff_role_sistema_vigente:
    'La distribuidora ya tiene su rol de sistema «Administrador»',
  UQ_staff_role_id_distribuidora: 'El rol ya existe en la distribuidora',
  CHK_staff_role_nombre: 'El nombre del rol tiene que tener al menos 2 letras',
  CHK_staff_role_sistema_sin_lista:
    'El rol de sistema tiene todos los permisos: no lleva una lista propia',
  // Modo soporte del administrador general
  UQ_support_session_activa:
    'Ya tenés una sesión de soporte activa: salí de esa antes de abrir otra',
  UQ_support_session_pendiente:
    'Ya hay un pedido de soporte pendiente para esa empresa',
  CHK_support_session_motivo:
    'El motivo del acceso de soporte tiene que tener entre 20 y 1000 caracteres',
  CHK_support_session_alcance:
    'El alcance del soporte sólo admite datos personales, archivos y exportes',
  CHK_support_session_minutos:
    'La duración del soporte tiene que ser de 15, 30, 60 o 120 minutos',
  CHK_support_session_pendiente:
    'Un pedido de soporte pendiente necesita su plazo de respuesta',
  CHK_support_session_activa:
    'Una sesión de soporte que empezó necesita su inicio y su vencimiento',
  CHK_support_session_duracion:
    'Una sesión de soporte dura como máximo 120 minutos (60 en emergencia)',
  CHK_support_session_emergencia:
    'Un acceso de emergencia no lleva aprobación de la empresa',
  CHK_support_session_fin:
    'Una sesión de soporte terminada necesita cuándo y por qué terminó',
  CHK_support_session_motivo_de_fin:
    'El motivo de fin de la sesión de soporte no es válido',
  CHK_admin_rol_de_personal:
    'Todo administrador de una distribuidora tiene que tener un rol de personal (y el super administrador, ninguno)',
  // Asistente del chat: base de conocimiento (CH-BOT B2)
  UQ_assistant_knowledge_base_id_distribuidora:
    'La base de conocimiento ya existe en la empresa',
  UQ_assistant_knowledge_base_distribuidora:
    'La distribuidora ya tiene su base de conocimiento',
  UQ_assistant_knowledge_base_plataforma:
    'La plataforma ya tiene su base de conocimiento',
  CHK_assistant_knowledge_base_version:
    'La versión de la base de conocimiento no puede ser negativa',
  UQ_assistant_faq_clave_vigente: 'Ya hay una pregunta frecuente con esa clave',
  UQ_assistant_faq_pregunta_vigente:
    'Ya hay una pregunta frecuente igual en la base',
  CHK_assistant_faq_pregunta:
    'La pregunta tiene que tener entre 5 y 200 caracteres',
  CHK_assistant_faq_respuesta: 'La respuesta puede tener hasta 1500 caracteres',
  UQ_assistant_faq_id_distribuidora:
    'La pregunta frecuente ya existe en la empresa',
  CHK_assistant_faq_posicion:
    'La posición de la pregunta frecuente empieza en 1',
  CHK_assistant_faq_sin_html:
    'La pregunta y la respuesta van en texto plano, sin HTML',
  CHK_assistant_faq_clave:
    'La clave va en minúsculas, con números y guiones bajos',
  CHK_assistant_faq_clave_de_plataforma:
    'Las preguntas de la plataforma tienen que tener su clave',
  CHK_assistant_faq_plantilla:
    'Sólo las preguntas de la plataforma se ofrecen como plantilla',
  // Probador, preguntas sin respuesta y lote de regresión del asistente (7b)
  CHK_assistant_test_usage_canal:
    'El uso de una prueba del asistente es de una distribuidora con sus clientes o del soporte de la plataforma',
  CHK_assistant_test_usage_tipo:
    'El uso de una prueba del asistente es del probador o del lote de casos',
  CHK_assistant_test_usage_resultado:
    'Una prueba del asistente respondió o pasó a una persona, con su motivo',
  CHK_assistant_test_usage_motivo:
    'El motivo de la derivación de la prueba no es válido',
  CHK_assistant_test_usage_tokens:
    'Los tokens y la demora de una prueba no pueden ser negativos',
  CHK_assistant_test_usage_herramientas:
    'Las herramientas de una prueba van en una lista',
  UQ_assistant_unanswered_resolution_grupo:
    'Esas preguntas sin respuesta ya se resolvieron o descartaron',
  CHK_assistant_unanswered_resolution_canal:
    'Las preguntas sin respuesta son de una distribuidora con sus clientes o del soporte de la plataforma',
  CHK_assistant_unanswered_resolution_estado:
    'Unas preguntas sin respuesta se resuelven con una pregunta frecuente o se descartan',
  CHK_assistant_unanswered_resolution_grupo:
    'El identificador de las preguntas sin respuesta no es válido',
  UQ_assistant_regression_case_pregunta_vigente:
    'Ya hay un caso de prueba con esa misma pregunta',
  CHK_assistant_regression_case_pregunta:
    'La pregunta del caso de prueba tiene que tener entre 2 y 500 caracteres',
  CHK_assistant_regression_case_esperado:
    'Lo esperado de un caso de prueba es que responda o que pase a una persona',
  CHK_assistant_regression_case_menciones:
    'Un caso de prueba pide hasta 10 menciones, y sólo si se espera que responda',
  UQ_assistant_regression_run_en_curso:
    'Ya hay una prueba de los casos en curso',
  CHK_assistant_regression_run_estado:
    'Una prueba de los casos terminada tiene que tener cuándo terminó',
  CHK_assistant_regression_run_conteos:
    'Los resultados de la prueba de los casos no cuadran con el total',
  CHK_assistant_trace_causa:
    'La causa de la derivación sólo va cuando el asistente pidió pasar a una persona, y tiene que ser una de las permitidas',
  CHK_assistant_regression_run_resultados:
    'Los resultados de la prueba de los casos van en una lista',
  // Catálogo de preguntas de ejemplo para distribuidoras (CH-BOT D-B7)
  UQ_assistant_faq_template_clave_vigente:
    'Ya hay una pregunta de ejemplo con esa clave',
  UQ_assistant_faq_template_pregunta_vigente:
    'Ya hay una pregunta de ejemplo igual en el catálogo',
  UQ_assistant_faq_template_posicion_vigente:
    'Ya hay una pregunta de ejemplo en esa posición del catálogo',
  CHK_assistant_faq_template_pregunta:
    'La pregunta de ejemplo tiene que tener entre 5 y 200 caracteres',
  CHK_assistant_faq_template_respuesta:
    'La respuesta de la pregunta de ejemplo tiene que tener entre 1 y 1500 caracteres',
  CHK_assistant_faq_template_sin_html:
    'La pregunta de ejemplo y su respuesta van en texto plano, sin HTML',
  CHK_assistant_faq_template_posicion:
    'La posición de la pregunta de ejemplo empieza en 1',
  CHK_assistant_faq_template_clave:
    'La clave de la pregunta de ejemplo va en minúsculas, con números y guiones bajos',
  // Mensajería: chat con la plataforma y tickets (CH1)
  UQ_conversation_general_abierta:
    'Ya hay una conversación general abierta con esa persona (o un chat abierto con la plataforma)',
  UQ_conversation_id_distribuidora: 'La conversación ya existe en la empresa',
  CHK_conversation_canal: 'El canal de la conversación no es válido',
  CHK_conversation_ambito:
    'El hilo de un ticket es de ese ticket, el chat es general y sólo la bandeja tiene conversaciones por pedido',
  CHK_conversation_estado: 'Una conversación está abierta o cerrada',
  CHK_conversation_cierre:
    'Una conversación cerrada necesita cuándo y por qué se cerró',
  CHK_conversation_motivo_de_cierre:
    'El motivo de cierre de la conversación no es válido',
  CHK_conversation_asunto:
    'El hilo de un ticket lleva el asunto (entre 5 y 120 caracteres) y el chat no',
  CHK_conversation_asignado:
    'Sólo el chat con la plataforma y las conversaciones de la bandeja se asignan',
  CHK_conversation_secuencia: 'El número de mensajes no puede ser negativo',
  CHK_conversation_partes: 'La conversación no tiene las partes de su canal',
  CHK_conversation_party_parte: 'La parte de la conversación no es válida',
  CHK_conversation_party_equipo_sin_usuario:
    'Los equipos de una conversación no llevan una persona; el cliente y el chofer, sí',
  CHK_conversation_party_lecturas: 'La lectura no puede ser negativa',
  UQ_message_id_distribuidora: 'El mensaje ya existe en la empresa',
  UQ_message_conversation_seq:
    'Ese número de mensaje ya se usó en la conversación',
  UQ_message_idempotencia: 'Ese mensaje ya se envió',
  CHK_message_seq: 'El número de mensaje tiene que ser positivo',
  CHK_message_parte: 'Quién escribe el mensaje no es válido',
  CHK_message_autor: 'Un mensaje lo escribe una persona, salvo los del sistema',
  CHK_message_tipo: 'El tipo de mensaje no es válido para quien lo escribe',
  CHK_message_visibilidad:
    'Las notas internas son de texto y las deja el equipo (o el asistente al pasar la conversación)',
  CHK_message_texto: 'El mensaje tiene que tener entre 1 y 2000 caracteres',
  CHK_message_texto_obligatorio: 'El mensaje no puede estar vacío',
  CHK_message_sistema: 'Un mensaje del sistema necesita su código',
  CHK_message_cita: 'La cita del chat está incompleta',
  CHK_message_payload_texto: 'Un mensaje de texto no lleva datos adjuntos',
  CHK_message_inmutable:
    'Un mensaje no se edita ni se borra: sólo su autor lo edita o lo retira en la bandeja; si no, se redacta o se da de baja',
  CHK_message_canal:
    'Ese mensaje no va en este canal (notas internas y citas, sólo en un ticket; responder a un mensaje, sólo en la bandeja)',
  // Mensajería: bandeja de la empresa (CH3)
  UQ_conversation_pedido_abierta:
    'Ya hay una conversación abierta por ese pedido (con ese chofer)',
  CHK_message_respuesta_vista:
    'La vista previa de la cita va sólo en una respuesta a otro mensaje',
  CHK_conversation_pedido:
    'Una conversación por pedido lleva el pedido; una general, no',
  CHK_conversation_personas:
    'Una conversación con un cliente lleva al cliente y una con un chofer, al chofer',
  CHK_conversation_reclamo:
    'Sólo una conversación con un cliente tiene un reclamo vinculado',
  CHK_conversation_personas_de_la_empresa:
    'El cliente, el chofer y quien atiende tienen que ser de la empresa de la conversación',
  CHK_message_respuesta:
    'Se responde a un mensaje anterior de la misma conversación',
  CHK_message_editado: 'Sólo se edita un mensaje de texto de una persona',
  CHK_message_retirado: 'Sólo el cliente retira su propio mensaje de texto',
  CHK_message_edit_texto:
    'El texto anterior tiene que tener entre 1 y 2000 caracteres',
  CHK_message_edit_inmutable:
    'El historial de ediciones no se edita ni se borra: sólo se redacta',
  UQ_message_mention_persona: 'Esa persona ya está mencionada en la nota',
  CHK_message_mention_lectura:
    'La mención no se puede leer antes de que exista',
  CHK_message_mention_nota:
    'Sólo se menciona a alguien en una nota interna de la bandeja',
  UQ_conversation_rating_pedido: 'Ese cierre ya tiene su encuesta',
  CHK_conversation_rating_puntaje: 'La calificación va de 1 a 5',
  CHK_conversation_rating_respuesta:
    'La encuesta se responde con una calificación (y, si querés, un comentario)',
  CHK_conversation_rating_comentario:
    'El comentario tiene que tener entre 1 y 280 caracteres',
  CHK_conversation_rating_plazo: 'La encuesta se responde dentro de su plazo',
  CHK_conversation_rating_atendio: 'Quién atendió la conversación no es válido',
  CHK_conversation_rating_unica: 'La encuesta ya se respondió o se anuló',
  CHK_conversation_rating_anulada:
    'Sólo se anula una encuesta sin responder, después de pedida',
  CHK_conversation_rating_conversacion:
    'La encuesta es de una conversación con un cliente, y la responde ese cliente',
  CHK_chat_company_settings_encuesta:
    'El texto de la encuesta tiene que tener entre 1 y 500 caracteres',
  CHK_chat_company_settings_acciones:
    'Los botones del chat tienen que ser del catálogo',
  CHK_message_mention_personal:
    'Sólo podés mencionar a alguien del equipo de la distribuidora',
  CHK_message_template_canal:
    'El canal de una respuesta guardada es el de los clientes o el de los choferes',
  CHK_chat_company_settings_horario:
    'El horario y los días sin atención tienen que ser listas',
  CHK_chat_company_settings_textos:
    'Las respuestas automáticas tienen que tener entre 1 y 500 caracteres',
  CHK_chat_company_settings_asistente:
    'El nombre del asistente tiene que tener entre 2 y 60 caracteres, en una sola línea',
  CHK_chat_company_settings_derivacion:
    'El mensaje al pasar a una persona tiene que tener entre 1 y 500 caracteres',
  CHK_chat_company_settings_objetivo:
    'El objetivo de primera respuesta va de 5 a 1440 minutos',
  UQ_claims_id_distribuidora: 'El reclamo ya existe en la empresa',
  UQ_support_ticket_id_distribuidora: 'El ticket ya existe en la empresa',
  UQ_support_ticket_conversation: 'Ese hilo ya es de otro ticket',
  UQ_support_ticket_number: 'Ese número de ticket ya se usó',
  CHK_support_ticket_asunto:
    'El asunto del ticket tiene que tener entre 5 y 120 caracteres',
  CHK_support_ticket_categoria: 'La categoría del ticket no es válida',
  CHK_support_ticket_prioridad: 'La prioridad del ticket no es válida',
  CHK_support_ticket_estado: 'El estado del ticket no es válido',
  CHK_support_ticket_quien_abre: 'Un ticket lo abre la empresa o la plataforma',
  CHK_support_ticket_rango: 'Elegí entre 1 y 200 mensajes del chat, en orden',
  CHK_support_ticket_numero: 'El número de ticket tiene que ser positivo',
  CHK_support_ticket_resuelto: 'Un ticket resuelto necesita cuándo se resolvió',
  CHK_support_ticket_cerrado: 'Un ticket cerrado necesita cuándo se cerró',
  CHK_support_ticket_satisfaccion:
    'La calificación va de 1 a 5 y sólo en un ticket resuelto o cerrado',
  CHK_support_ticket_canales:
    'El hilo de un ticket es un hilo de ticket y su origen, el chat con la plataforma',
  CHK_support_ticket_transicion_de_estado:
    'El ticket no puede pasar a ese estado',
  UQ_message_template_clave_vigente:
    'Ya hay una respuesta guardada con esa clave',
  CHK_message_template_alcance:
    'Una respuesta guardada es de la plataforma o, si es rápida de una empresa, de esa empresa',
  CHK_message_template_clave:
    'La clave va en minúsculas, con números y guiones bajos',
  CHK_message_template_titulo:
    'El título tiene que tener entre 2 y 60 caracteres',
  CHK_message_template_texto:
    'El texto tiene que tener entre 1 y 1000 caracteres',
  CHK_platform_support_settings_unica:
    'La configuración del soporte es una sola',
  CHK_platform_support_settings_horario: 'El horario tiene que ser una lista',
  CHK_platform_support_settings_aviso:
    'El aviso automático tiene que tener entre 1 y 500 caracteres',
  CHK_platform_support_settings_inactividad:
    'Las horas sin mensajes para cerrar el chat van de 1 a 168',
  CHK_platform_support_settings_plazos:
    'Los plazos de cierre de los tickets no son válidos',
  CHK_platform_support_settings_objetivos:
    'Los objetivos de respuesta van de 5 minutos a 30 días',
  // Adjuntos del chat (CH7).
  CHK_message_adjunto:
    'Un mensaje con adjunto lleva un epígrafe de hasta 500 caracteres y dice si es una foto o un archivo',
  CHK_message_sin_adjunto: 'Un mensaje de adjunto se guarda con su archivo',
  CHK_attachment_escaneo_estado:
    'El estado del escaneo del archivo no es válido',
  CHK_attachment_chat_mensaje:
    'El adjunto de un mensaje del chat tiene que ser de ese mensaje',
  CHK_attachment_chat_escaneo:
    'Sólo los archivos del chat pasan por el antivirus',
  CHK_attachment_foto_limpia:
    'Una foto del chat se guarda ya limpia (sin metadatos)',
  CHK_attachment_chat_tipo:
    'Ese tipo de archivo no se puede mandar por el chat',
  CHK_attachment_chat_tamano:
    'El archivo del chat tiene que pesar entre 1 byte y 10 MB',
  CHK_attachment_medidas:
    'Las medidas son sólo de las fotos y tienen que ser positivas',
  CHK_attachment_escaneado:
    'La fecha del escaneo es de un archivo ya revisado por el antivirus',
  CHK_attachment_mensaje_del_chat:
    'El adjunto del chat es de un mensaje de adjunto de quien lo sube',
  CHK_attachment_escaneo_inicial:
    'Un archivo del chat queda pendiente hasta que lo revise el antivirus',
  CHK_attachment_escaneo_transicion:
    'El escaneo de un archivo pasa de pendiente o fallido a limpio, infectado o fallido; limpio e infectado son finales',
  UQ_attachment_mensaje: 'Ese mensaje ya tiene su adjunto',
  CHK_attachment_escaneo_intentos:
    'Los intentos de escaneo van de 0 a 50 y son sólo de los archivos del chat',
  CHK_attachment_intentos_no_bajan:
    'Los intentos de escaneo de un archivo no bajan',
  CHK_conversation_label_nombre:
    'El nombre de la etiqueta tiene que tener entre 1 y 30 caracteres, en una sola línea',
  CHK_conversation_label_color: 'Elegí un color de la lista',
  UQ_conversation_label_nombre: 'Ya hay una etiqueta con ese nombre',
  CHK_conversation_label_tope:
    'Ya hay 50 etiquetas: da de baja alguna para crear otra',
  UQ_conversation_label_link_vigente: 'La conversación ya tiene esa etiqueta',
  CHK_conversation_label_link_tope: 'Una conversación lleva hasta 5 etiquetas',
  CHK_conversation_label_link_vigente:
    'Sólo se ponen etiquetas vigentes en conversaciones de la bandeja',
  CHK_chat_company_settings_inactividad:
    'El cierre por inactividad va de 30 minutos a 7 días y el aviso, de 5 minutos a 24 horas antes del cierre',
  // Asignación automática de la bandeja (8b).
  CHK_chat_company_settings_asignacion:
    'El tope de conversaciones abiertas por persona va de 1 a 50',
  CHK_chat_agent_settings_estado: 'El estado es «en línea» o «ausente»',
  CHK_chat_agent_settings_tope:
    'El tope propio de conversaciones abiertas va de 1 a 50',
  CHK_conversation_asignada_sola:
    'Sólo una conversación de la bandeja asignada a alguien puede figurar como asignada automáticamente',
  CHK_conversation_motivo_de_espera:
    'Una conversación que espera a una persona lleva el motivo (derivada o por la asignación automática), y una que no espera, ninguno',
  UQ_admin_id_distribuidora:
    'Esa persona ya es del personal de la distribuidora',
};

/** Las claves foráneas compuestas (id, distribuidora) se nombran `FK_<tabla>_<columna>_distribuidora`. */
const FK_DE_DISTRIBUIDORA = /^FK_[a-z0-9_]+_distribuidora$/;

/**
 * Violaciones que no son un dato mal cargado sino un choque con el estado actual
 * (transición inválida, saldo que no cierra con el libro): 409 y no 400.
 */
const CONFLICTO_DE_ESTADO =
  /_(transicion_de_estado|saldo_contra_libro|cobro_mayor_a_la_deuda|escaneo_transicion)$/;

export function esConflictoDeEstado(restriccion: string | undefined): boolean {
  return restriccion !== undefined && CONFLICTO_DE_ESTADO.test(restriccion);
}

/** Mensaje de una restricción conocida, o `undefined` si no la conocemos. */
export function mensajeDeRestriccion(
  restriccion: string | undefined,
): string | undefined {
  if (!restriccion) return undefined;
  if (FK_DE_DISTRIBUIDORA.test(restriccion)) {
    return 'El registro elegido pertenece a otra distribuidora';
  }
  return MENSAJES_DE_RESTRICCIONES[restriccion];
}
