import type { IncomingMessage } from 'node:http';

/**
 * The ONLY place in this application that reads the body of an incoming
 * request.
 *
 *
 * ## Why there is exactly one of these, and why it has to run first
 *
 * A webhook signature is computed over the bytes Shopify sent, byte for byte
 * (`src/security/webhookSignature.ts`). The instant ANY layer reads and parses
 * the body before this function does — a body-parser middleware, a framework
 * that helpfully decodes JSON, a logger that stringifies the request, a call to
 * `setEncoding` anywhere upstream — the original bytes are GONE. What is left is
 * a parsed value, and everything reconstructed from it is a different byte
 * string with the same meaning: whitespace collapses, `1.50` becomes `1.5`,
 * integer-like keys are reordered by the serialiser.
 *
 * AND NOTHING REPORTS THIS. There is no exception, no warning, no failed
 * assertion. The signature simply stops matching, so every notice is refused,
 * so the compliance receivers answer 401 to Shopify's own retries and to the
 * reviewer's valid-signature probe alike. The code looks correct, the secret is
 * correct, the tests pass — because a unit test that builds its own body never
 * goes through the middleware that ate it. That is the entire reason this is one
 * function, in one file, wired ahead of everything else on the webhook routes
 * (`src/server.ts`), and the reason `test/webhookSignature.test.ts` sweeps the
 * source tree and fails if any other module reads a request body on its own.
 *
 * This function therefore does NOT parse, NOT decode, NOT validate and NOT log
 * the body. It returns the bytes. What they mean is somebody else's question,
 * asked only after the signature has authorised them.
 *
 *
 * ## What a caller does with a rejection
 *
 * Every rejection from `readRawBody` means the same thing: the material this
 * app would have had to authorise could not be obtained as sent. The webhook
 * guard maps ALL of them to `{ outcome: 'unreadable' }` and answers exactly
 * 401 with an empty body and no side effect (`design.md` D5). It must never
 * become a 500: a thrown exception escaping into a server error is the failure
 * mode the review's deliberately-wrong-signature probe would report as "does not
 * answer 401".
 */

/**
 * Largest webhook body this app will read, in bytes.
 *
 * 1 MiB, and the margin is enormous on purpose. The only five notices this app
 * receives are the three compliance topics, the uninstall notice and the
 * scope-change notice (`WEBHOOK_ROUTES` in `../contract/constants.js`) — the fifth
 * arrived with the write permissions and passes through this same reader, like the
 * other four. All five are a few hundred bytes of identifiers: the largest, the
 * scope change, carries two permission lists of seven names. Order payloads, which
 * are the large ones, are delivered to the Factuarea backend and never here.
 *
 * The limit exists because an unbounded reader turns one unauthenticated
 * request into as much resident memory as the sender cares to spend, and the
 * signature — the thing that would have rejected that sender — cannot be checked
 * until the body has already been read. So the cap is what stands between an
 * anonymous POST and the process, and it has to hold before authorisation
 * rather than after it.
 */
export const MAX_WEBHOOK_BODY_BYTES = 1_048_576;

/**
 * The body was larger than `MAX_WEBHOOK_BODY_BYTES`.
 *
 * Deliberately NOT one of the seven `ShopifyAppError` codes in
 * `../contract/errors.js`: that catalogue is the frozen contract of failures the
 * app raises about Shopify's rules, and this is a resource limit of this reader.
 * Callers do not branch on it — they treat every rejection from `readRawBody`
 * the same way — so it needs a name and a message, not a code in a closed union.
 */
export class WebhookBodyTooLarge extends Error {
	public readonly limitBytes: number;

	public constructor(limitBytes: number) {
		super(
			`This webhook body is larger than the ${limitBytes} bytes this app accepts, so it was refused ` +
				'without being read to the end and nothing was read, written or deleted. The compliance and ' +
				'uninstall notices this app receives are a few hundred bytes; a body this size did not come from ' +
				'one of them. Order payloads are delivered to the Factuarea backend, not here.',
		);
		this.name = 'WebhookBodyTooLarge';
		this.limitBytes = limitBytes;
	}
}

/**
 * The stream handed back text instead of bytes, which means something upstream
 * already decoded it.
 *
 * This is the silent failure described at the top of this file, caught at the
 * one moment it is still visible. Re-encoding the text would produce bytes that
 * are usually identical and occasionally are not, and the occasional case is a
 * signature that fails for no discoverable reason. Refusing is louder and
 * therefore cheaper.
 */
export class WebhookBodyAlreadyDecoded extends Error {
	public constructor() {
		super(
			'This webhook body arrived as decoded text rather than as bytes, which means a layer ahead of the ' +
				'raw-body reader consumed it. The original bytes no longer exist, so the Shopify signature over ' +
				'them can no longer be verified and the notice was refused. Remove whatever reads or decodes the ' +
				'request before the webhook routes reach their raw-body reader in src/server.ts.',
		);
		this.name = 'WebhookBodyAlreadyDecoded';
	}
}

/**
 * Reads an incoming request body and returns its bytes, unchanged.
 *
 * @param request The incoming request. Its body must not have been read,
 *                decoded or parsed by anything before this call.
 *
 * @returns The body exactly as it arrived. An empty body yields an empty buffer,
 *          which is a legitimate value and not a failure — an empty body is
 *          simply a body whose signature will not match.
 *
 * @throws WebhookBodyTooLarge      when the body exceeds `MAX_WEBHOOK_BODY_BYTES`.
 * @throws WebhookBodyAlreadyDecoded when the stream yields text instead of bytes.
 * @throws Error                     when the underlying stream fails or is cut short.
 */
export function readRawBody(request: IncomingMessage): Promise<Buffer> {
	return new Promise<Buffer>((resolve, reject) => {
		let chunks: Buffer[] = [];
		let received = 0;
		let settled = false;

		const fail = (error: Error): void => {
			if (settled) {
				return;
			}
			settled = true;
			// Drop what was accumulated: a rejected body is never inspected, and
			// holding a megabyte of it until the request object is collected is the
			// cost this limit exists to avoid.
			chunks = [];
			reject(error);
		};

		// Listeners are never removed and every one of them is guarded by
		// `settled`. Detaching the error listener after settling would leave a
		// stream that can still emit `error` with nobody listening, which in Node
		// is an uncaught exception and takes the process down — a worse outcome
		// than the handful of bytes a short-lived request object holds.
		request.on('data', (chunk: unknown): void => {
			if (settled) {
				return;
			}

			if (!Buffer.isBuffer(chunk)) {
				request.pause();
				fail(new WebhookBodyAlreadyDecoded());
				request.destroy();
				return;
			}

			received += chunk.byteLength;

			if (received > MAX_WEBHOOK_BODY_BYTES) {
				// Stop the flow first, then reject, then tear the stream down, so no
				// further byte is accumulated after the limit is reached.
				request.pause();
				fail(new WebhookBodyTooLarge(MAX_WEBHOOK_BODY_BYTES));
				request.destroy();
				return;
			}

			chunks.push(chunk);
		});

		request.on('end', (): void => {
			if (settled) {
				return;
			}
			settled = true;
			resolve(Buffer.concat(chunks));
		});

		request.on('error', (error: Error): void => {
			fail(error);
		});

		// `close` before `end` means the client went away mid-body. What arrived is
		// a truncated body, and a truncated body is not the body Shopify signed, so
		// it is a rejection rather than a short buffer nobody would question.
		request.on('close', (): void => {
			fail(
				new Error(
					'The connection closed before this webhook body was fully received, so the bytes Shopify ' +
						'signed are incomplete and the notice was refused without being read, written or deleted. ' +
						'Shopify retries a notice it could not deliver, so no action is needed unless this repeats.',
				),
			);
		});
	});
}
