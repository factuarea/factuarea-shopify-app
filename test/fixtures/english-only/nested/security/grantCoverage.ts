/**
 * Fixture: a module written in Spanish on purpose, two directories below the
 * path the gate is given.
 *
 * Nothing imports it and nothing runs it. It exists so that the RECURSION is
 * measured rather than assumed: the modules this change adds — the grant
 * coverage module under `src/security/`, the scopes-update receiver under
 * `src/webhooks/` and the re-authorisation module under `src/ui/` — are all two
 * levels below the `src` argument of the frozen invocation, and a gate that only
 * ever reached the top level of a tree would report them clean for ever.
 *
 * This docblock is English and must NOT be reported. Every line below it must,
 * and the finding has to name the nested path.
 *
 * It lives under `test/`, which the frozen scope does not sweep, so a correct
 * repository stays green with this file in it.
 */

// Configuración de la cobertura: aquí se comparan los permisos de la tienda.
export const COBERTURA_ETIQUETA = 'No se pudo comprobar los permisos de la tienda.';

export const COBERTURA_AYUDA = 'Falta un permiso para emitir la factura del pedido del cliente.';
