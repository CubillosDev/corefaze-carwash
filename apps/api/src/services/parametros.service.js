const { supabase, crearClienteConUsuario } = require('../db/supabaseCliente');
const { aCamelCase } = require('../utils/mapearCampos');
const { crearTraductorErroresPostgres } = require('../utils/traducirErrorPostgres');
const { SolicitudInvalida } = require('../utils/errores');

// parametros_negocio es una tabla de una sola fila: la crea la propia
// migración (id = 1) y la BD le revoca insert/delete incluso a
// service_role (ver supabase/migrations/..._crear_parametros_negocio.sql),
// así que este service nunca crea ni elimina, solo lee y actualiza esa
// fila fija.
const ID_FILA_UNICA = 1;

// Nunca *: así nunca se filtran creado_en/actualizado_en mientras el
// contrato HTTP no las incluya (ver supabase/README.md, "Contrato de
// integración con la API").
const COLUMNAS = [
  'id',
  'nombre_negocio',
  'nit',
  'direccion',
  'telefono',
  'porcentaje_comision',
  'comision_vigente_desde',
  'descontar_comision_diaria',
  'costo_arriendo',
  'costo_luz',
  'costo_agua',
  'costo_nomina_fija',
  'costo_depreciacion',
  'costo_insumos',
  'costo_variable_lavado',
  'precio_promedio_referencia',
  'tope_prestamo_colaborador',
  'dias_operacion_mes',
  'hora_inicio_jornada',
  'hora_fin_jornada',
  'tolerancia_minutos',
  'extension_minutos',
  'aviso_minutos',
  'dias_laborales',
  'actualizado_por',
].join(', ');

// Las columnas `time` llegan como HH:MM:SS; la API habla en HH:MM.
const aParametros = (fila) => {
  const parametros = aCamelCase(fila);
  return {
    ...parametros,
    horaInicioJornada: parametros.horaInicioJornada.slice(0, 5),
    horaFinJornada: parametros.horaFinJornada.slice(0, 5),
  };
};

/**
 * Traduce un error de Postgres (vía supabase-js) a una de las clases de
 * utils/errores.js. El único código que la migración de
 * `parametros_negocio` puede disparar hoy es 23514 (check_violation),
 * cubierto por el mensaje por defecto del helper.
 */
const traducirErrorPostgres = crearTraductorErroresPostgres({
  tabla: 'parametros_negocio',
  etiqueta: 'parámetros de negocio',
});

/**
 * Obtiene los parámetros de negocio. La fila (id = 1) siempre existe —
 * la crea la propia migración — así que GET /api/parametros nunca
 * debería dar 404 en un entorno correctamente migrado.
 * @returns {Promise<object>}
 */
const obtenerParametros = async () => {
  const { data, error } = await supabase
    .from('parametros_negocio')
    .select(COLUMNAS)
    .eq('id', ID_FILA_UNICA)
    .single();

  if (error) {
    throw new Error(`No se pudo obtener los parámetros de negocio: ${error.message}`);
  }

  return aParametros(data);
};

/**
 * Actualiza los parámetros de negocio (fila única, id = 1). Restringido
 * a superadmin — lo exige el middleware de la ruta, no este service. No
 * hay crearParametros ni eliminarParametros (ver comentario de
 * ID_FILA_UNICA arriba).
 *
 * @param {object} datos campos a actualizar (parciales; el que no venga conserva su valor actual)
 * @param {number} usuarioId quién hace el cambio: queda en actualizadoPor y lo lee registrar_auditoria()
 * @returns {Promise<object>}
 */
const actualizarParametros = async (datos, usuarioId) => {
  const actual = await obtenerParametros();

  const cambios = {
    nombre_negocio: datos.nombreNegocio ?? actual.nombreNegocio,
    nit: datos.nit !== undefined ? datos.nit : actual.nit,
    direccion: datos.direccion !== undefined ? datos.direccion : actual.direccion,
    telefono: datos.telefono !== undefined ? datos.telefono : actual.telefono,
    porcentaje_comision: datos.porcentajeComision ?? actual.porcentajeComision,
    comision_vigente_desde: datos.comisionVigenteDesde ?? actual.comisionVigenteDesde,
    descontar_comision_diaria: datos.descontarComisionDiaria ?? actual.descontarComisionDiaria,
    costo_arriendo: datos.costoArriendo ?? actual.costoArriendo,
    costo_luz: datos.costoLuz ?? actual.costoLuz,
    costo_agua: datos.costoAgua ?? actual.costoAgua,
    costo_nomina_fija: datos.costoNominaFija ?? actual.costoNominaFija,
    costo_depreciacion: datos.costoDepreciacion ?? actual.costoDepreciacion,
    costo_insumos: datos.costoInsumos ?? actual.costoInsumos,
    costo_variable_lavado: datos.costoVariableLavado ?? actual.costoVariableLavado,
    precio_promedio_referencia: datos.precioPromedioReferencia ?? actual.precioPromedioReferencia,
    tope_prestamo_colaborador: datos.topePrestamoColaborador ?? actual.topePrestamoColaborador,
    dias_operacion_mes: datos.diasOperacionMes ?? actual.diasOperacionMes,
    hora_inicio_jornada: datos.horaInicioJornada ?? actual.horaInicioJornada,
    hora_fin_jornada: datos.horaFinJornada ?? actual.horaFinJornada,
    tolerancia_minutos: datos.toleranciaMinutos ?? actual.toleranciaMinutos,
    extension_minutos: datos.extensionMinutos ?? actual.extensionMinutos,
    aviso_minutos: datos.avisoMinutos ?? actual.avisoMinutos,
    dias_laborales: datos.diasLaborales ?? actual.diasLaborales,
    actualizado_por: usuarioId,
  };

  // Un PATCH parcial puede cruzar la hora nueva con la que ya estaba.
  if (cambios.hora_inicio_jornada >= cambios.hora_fin_jornada) {
    throw new SolicitudInvalida(
      [],
      'La hora de inicio de la jornada debe ser anterior a la hora de fin',
    );
  }

  const { data, error } = await crearClienteConUsuario(usuarioId)
    .from('parametros_negocio')
    .update(cambios)
    .eq('id', ID_FILA_UNICA)
    .select(COLUMNAS)
    .single();

  if (error) {
    throw traducirErrorPostgres(error);
  }

  return aParametros(data);
};

module.exports = { obtenerParametros, actualizarParametros };
