# Fixture — an English document the gate must pass

This document is English on purpose, and the english-only gate MUST pass it with
zero findings. It is the positive half of the pair: the negative half is
`spanish.md`, and a gate that reports neither, or both, is not measuring
anything.

## Typography is not a signal

English writes the em dash — like this —, the ellipsis character…, the angle
quotation marks «like these» and the euro sign, 12.00 €. A gate that reported
any of them would go red on correct English the first time it ran and would be
switched off the same afternoon.

## Names that stay in Spanish

Factuarea is the product this app talks to, VeriFactu is the Spanish electronic
invoicing regime, and AEAT is the tax authority. They are names, not words, and
an invented English rendering would name things that do not exist. The country
name España carries a letter the sweep reports and is allowed by a written
reason in the allowlist that sits next to the gate.

The tax identifier acronym NIF appears here too, and it is deliberately absent
from that allowlist: it reports nothing, and listing it would cut those three
letters out of the middle of the ordinary English word "manifest".

## A link whose path is not prose

The Spanish-language product page lives at
<https://www.factuarea.com/es/facturas>. Web addresses are removed before the
vocabulary sweep runs, because a path segment is not a sentence anybody reads.

## Words that are Spanish and English at once

There is no buyer personal data in this app, and the word "no" in that sentence
is why the enumerated vocabulary leaves it out. A false positive is paid as
noise by every future contributor, and a noisy gate is a bypassed gate.

## Code is not prose

A fenced block is dropped whole, so the Spanish inside the next one must not be
reported:

```ts
// Configuración de la tienda del cliente.
const etiqueta = 'No se pudo guardar la factura.';
```

An inline span such as `configuración de la tienda` is removed from the line
before inspection, so this paragraph must not be reported either.
