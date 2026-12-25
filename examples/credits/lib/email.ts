// The app's own email after a purchase. Paddle emails the buyer a receipt by itself, so say what Paddle's cannot:
// how many credits were added and where to use them. Nothing to say? Leave out the `enqueue` in lib/fulfilment.ts.
// Replace the body with your email provider's call, with its own timeout (e.g. `signal: AbortSignal.timeout(1_000)`).
// Pass `item.id` as its idempotency key: an item can be sent twice
// (a crash after sending, or a send that outlives its lease), and the key keeps the customer from getting two.
export async function sendDeliveryEmail(payload: { userId: string }, item: { id: string }): Promise<void> {
  console.info('paddle-kit delivery email', item.id, payload.userId);
}
