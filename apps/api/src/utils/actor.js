/** Quién hace la petición, para los services con reglas por rol. */
const actorDe = (req) => ({ id: req.usuario.id, rol: req.usuario.rol });

module.exports = { actorDe };
