/**
 * A request that is never answered, as a transport sees it.
 *
 * Like the socket of a real request, it holds the process open until the deadline
 * aborts it: the timer behind `AbortSignal.timeout` does not, and on its own it
 * would let the event loop end with the test still waiting.
 *
 * @param signal The deadline of the request.
 * @returns A promise that rejects with the reason of the abort, and with an error
 *          of its own if no abort ever comes, so a missing deadline fails the test
 *          instead of hanging the suite.
 */
export function neverAnswers(signal: AbortSignal): Promise<never> {
	return new Promise((_resolve, reject) => {
		const socket = setTimeout(() => {
			reject(new Error('the deadline never aborted the request'));
		}, 1500);

		signal.addEventListener('abort', () => {
			clearTimeout(socket);
			reject(signal.reason);
		});
	});
}
