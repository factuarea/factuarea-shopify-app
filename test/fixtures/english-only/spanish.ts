/**
 * Fixture: this file is Spanish on purpose, and the english-only gate MUST
 * report it.
 *
 * Nothing imports it and nothing runs it. It exists so that the gate is proved
 * able to go RED: a gate only ever seen green on a clean repository has not been
 * shown to be looking at anything, which is the phantom guardrail this project
 * hunts by name.
 *
 * This docblock is English and must NOT be reported. Every line below it must.
 * It lives under `test/`, which the frozen scope of `check:english` does not
 * sweep, so a correct repository stays green with this file in it.
 */

// Configuración de la tienda: aquí se guarda el año de alta y su contraseña.
export const SPANISH_COMMENT_MARKER = 1;

export const SPANISH_LABEL = 'No se pudo conectar con la tienda. Guardar los ajustes de nuevo.';

export const SPANISH_HELP = 'Introduce los datos del cliente para emitir una factura.';

export const SPANISH_QUESTION = '¿Quieres desconectar la empresa del usuario?';

export const SPANISH_ACCENT_ONLY = 'El pedido está pendiente de revisión según la Ñ mayúscula.';
