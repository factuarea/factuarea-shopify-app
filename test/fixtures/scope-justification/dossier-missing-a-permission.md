# Protected Customer Data — reference dossier, one permission short (fixture)

Self-check fixture: the document that stayed where it was while the permission
set moved. Six of the seven are enumerated under data minimization; the seventh,
`write_orders`, is named further down, under a heading that is not the one the
review reads for this question.

That placement is the point of the fixture. A gate that searched the whole file
would call this document complete, and the reviewer asking "which permissions
does this app request, and who exercises them?" would still be reading a list of
six. The answer has to be in the section that answers the question.

## 1. Data minimization

The app requests permissions at install time. Two of them read, and they are what
an invoice is made of: `read_orders` for the order, its lines, its taxes and its
refunds, and `read_customers` for the buyer's name, billing address and tax
identifier.

The rest write, and none of them is exercised by this app. `write_products`
publishes the catalogue and its prices into the store; `write_inventory`
publishes available stock; `write_merchant_managed_fulfillment_orders` publishes
preparation and shipment with its tracking for the orders the merchant serves
from their own locations; and `write_third_party_fulfillment_orders` does the
same for the orders assigned to an external logistics operator. All of them are
exercised by the Factuarea backend connector, using the token this application
obtains.

## 2. Data retention

A store record is deleted when the app is uninstalled and when a shop redaction
notice arrives. Nothing written into the store through `write_orders` is held
here: the refund of an accepted return lives in the merchant's order, not in this
application.
