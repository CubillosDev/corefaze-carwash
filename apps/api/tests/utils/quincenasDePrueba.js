const { supabase } = require('../../src/db/supabaseCliente');
const { fechaDeHoyEnBogota } = require('../../src/utils/fechaNegocio');

/**
 * Quincenas reales para las pruebas que liquidan nómina. liquidar_quincena()
 * rechaza un periodo anterior a cualquier liquidación ya guardada, y las
 * pruebas no borran las suyas: por eso cada quincena empieza después de la
 * última que exista en la base, sea de esta corrida o de una anterior.
 */

/** Así la primera quincena, con la base vacía, es la del 1 al 15 de enero de 1800. */
const ANTES_DE_LA_PRIMERA = '1799-12-31';

const aFecha = (anio, mesIndexado, dia) =>
  new Date(Date.UTC(anio, mesIndexado, dia)).toISOString().slice(0, 10);

/** La quincena (1-15 o 16-fin de mes) que empieza justo después de `fecha`. */
const quincenaSiguienteA = (fecha) => {
  const [anio, mes, dia] = fecha.split('-').map(Number);
  return dia <= 15
    ? { inicio: aFecha(anio, mes - 1, 16), fin: aFecha(anio, mes, 0) }
    : { inicio: aFecha(anio, mes, 1), fin: aFecha(anio, mes, 15) };
};

const ultimaLiquidada = async () => {
  const { data, error } = await supabase
    .from('liquidaciones_nomina')
    .select('periodo_fin')
    .order('periodo_fin', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) {
    throw error;
  }
  return data?.periodo_fin;
};

let ultimaEntregada;

/** @returns {Promise<{ inicio: string, fin: string }>} */
const siguienteQuincena = async () => {
  ultimaEntregada ??= (await ultimaLiquidada()) ?? ANTES_DE_LA_PRIMERA;
  const quincena = quincenaSiguienteA(ultimaEntregada);
  if (quincena.fin > fechaDeHoyEnBogota()) {
    throw new Error('No quedan quincenas de prueba ya terminadas: corre `npx supabase db reset`.');
  }
  ultimaEntregada = quincena.fin;
  return quincena;
};

module.exports = { siguienteQuincena };
