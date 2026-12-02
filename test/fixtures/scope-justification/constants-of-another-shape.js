/**
 * Self-check fixture: a module that loads perfectly and is not the constants.
 *
 * The gate reaches the permission set through a dynamic import, so "the file was
 * there and it loaded" is two steps short of "I can read the permissions". This
 * is the third step: a module whose exports are named something else entirely,
 * which is what a renamed constant looks like from the outside. It has to stop
 * the gate with the code that means "I could not run", never with the one that
 * means "nothing to report" — a gate that shrugs at a constant it can no longer
 * find is a gate that has quietly stopped checking anything.
 */

export const SCOPES_REQUESTED_BY_THIS_APP = ['read_orders', 'read_customers'];

export const WHY_EACH_SCOPE_IS_REQUESTED = {};
