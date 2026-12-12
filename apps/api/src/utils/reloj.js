/**
 * Única fuente de "ahora" para las reglas que dependen de la hora. Las pruebas
 * la fijan con jest.spyOn, así que se llama siempre como `reloj.ahora()`.
 */
const ahora = () => new Date();

module.exports = { ahora };
