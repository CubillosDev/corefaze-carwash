# 0012 — Jornada con horario laboral

**Estado:** Aceptado.

## Contexto

Cualquier administrador podía abrir, operar y cerrar la jornada a cualquier hora y desde cualquier lugar, también con
`POST /api/jornadas` desde la app móvil sin pasar por el QR. El dueño quiere que la jornada funcione como un turno:
el administrador solo la controla dentro del horario del lavadero.

## Decisión

- **Horario configurable** en `parametros_negocio`: 07:30 a 18:00 hora de Bogotá, de lunes a domingo, con 60 minutos
  de tolerancia. Lo edita el superadmin con `PATCH /api/parametros`.
- **Solo el administrador está sujeto.** Superadmin y soporte quedan exentos. Reabrir sigue siendo exclusivo del
  superadmin y no tiene horario.
- **Fases** (calculadas en cada petición, nunca guardadas): `antes`, `abierto`, `tolerancia` y `vencida`.

  | El administrador puede… | Cuándo |
  |---|---|
  | Abrir la jornada (botón, QR, generar el QR) | Solo en `abierto` |
  | Operar: avanzar órdenes, cobros, egresos, abrir caja | `abierto` y `tolerancia` |
  | Registrar una orden nueva | `abierto`, o `tolerancia` con extensión |
  | Terminar o cancelar órdenes, cerrar caja y jornada | Siempre |

- **Solo la jornada de hoy.** Una jornada de un día anterior que siga abierta queda `vencida` para el administrador:
  solo puede cerrarla. Sobre una de fecha futura recibe 403, incluso al cerrar.
- **Extensión (lavado extra):** una sola por jornada, con motivo de al menos 10 caracteres, solo con la jornada
  abierta y en `tolerancia`. Suma `extension_minutos` (60) al límite: 19:00 pasa a 20:00. Queda guardado quién la
  pidió, cuándo, por qué y hasta qué hora vale (`extensiones_jornada.vigente_hasta`), así que cambiar los
  parámetros después no altera las extensiones pasadas. Una segunda extensión responde 409.
- **Cierre tardío:** todo cierre en fase `vencida` queda con `jornadas.cierre_tardio = true`, lo haga quien lo haga.
  El administrador no necesita al superadmin para cerrar una jornada vencida.
- **No se cierra con órdenes registradas o en proceso** (409, para cualquier rol): quedarían sin poder avanzar y
  bloquearían la liquidación de la quincena. Por eso, aun vencida la jornada, el administrador puede terminarlas o
  cancelarlas. Una orden de una jornada cerrada ya no cambia de estado.
- **Cuenta regresiva:** `GET /api/jornadas/actual`, `GET /api/jornadas` y `GET /api/jornadas/:id` incluyen el bloque
  `horario` (fase, límite, segundos restantes, desde cuándo avisar, extensión). La hora del servidor manda; web y
  móvil solo descuentan segundo a segundo y se resincronizan al refrescar.
- **Errores:** toda denegación por horario es 403. La única 409 nueva es la segunda extensión.
- **Una sola implementación.** La regla vive en la API (`horarioJornada.service.js`, sin acceso a datos) y se
  aplica en un único punto, `asegurarPermitido`. La hora sale de `src/utils/reloj.js`, que las pruebas fijan con
  `jest.spyOn`. La base solo guarda la configuración y valida sus rangos.

## Consecuencias

- **Presencia física:** se apoya en el QR de un solo uso (30 s) más el horario. Riesgo aceptado: dentro del horario,
  un administrador podría pasarle el QR a alguien que no está en el lavadero.
- **No hay cierre automático:** cerrar exige la caja cerrada con el efectivo contado. Una jornada vencida la cierra el
  propio administrador, y la marca de cierre tardío deja la trazabilidad para el dueño. Como solo puede haber una
  jornada abierta, hay que cerrar la del día anterior antes de abrir la siguiente.
- **Órdenes terminadas sin cobrar** pueden quedar en una jornada cerrada, igual que antes de este cambio: no bloquean
  la nómina.

## Alternativas descartadas

- **Geolocalización:** se puede falsear fácilmente desde el teléfono.
- **Cierre automático:** no puede contar el efectivo de la caja.
- **Horario por usuario:** el negocio tiene un solo horario.
- **Regla en una función SQL:** dejaría la regla repartida entre la base y la API.
