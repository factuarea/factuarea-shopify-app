# Protected Customer Data — reference dossier (fixture)

Self-check fixture: the second of the two places a permission has to be written
down, complete. Only the section this gate reads is spelled out; whether the
dossier carries all seven of its Level 2 sections, and whether each one is
anchored to a guarantee, is the business of `scripts/check-protected-data-dossier.mjs`
and of its own suite.

## 1. Data minimization

The app requests seven permissions at install time. Two of them read, and they
are what an invoice is made of: `read_orders` for the order, its lines, its taxes
and its refunds, and `read_customers` for the buyer's name, billing address and
tax identifier.

Five of them write, and none of them is exercised by this app. `write_products`
publishes the catalogue and its prices into the store; `write_inventory`
publishes available stock; `write_merchant_managed_fulfillment_orders` publishes
preparation and shipment with its tracking for the orders the merchant serves
from their own locations; `write_third_party_fulfillment_orders` does the same
for the orders assigned to an external logistics operator; and `write_orders`
publishes the refund of an accepted return. All five are exercised by the
Factuarea backend connector, using the token this application obtains. This
application mutates nothing in the store.

## 2. Data retention

A store record is deleted when the app is uninstalled and when a shop redaction
notice arrives. Nothing about the granted permissions is persisted at all.
