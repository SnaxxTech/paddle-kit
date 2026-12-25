type CheckoutItem = {
    priceId: string;
    quantity: number;
};
type CheckoutOptions = {
    items: CheckoutItem[];
    userId: string;
    email?: string;
    /** Extra custom data (e.g. an order id) sent with the checkout. In this call `userId` is always set from `userId`; a buyer can still change custom data in the browser, so the server treats it as untrusted. */
    customData?: Record<string, unknown>;
};
declare function createCheckout(cfg: {
    token: string;
    environment: 'sandbox' | 'production';
    onEvent?: (event: unknown) => void;
}): Promise<{
    open(o: CheckoutOptions): void;
    /**
     * Since v0.8.4: opens the checkout for a transaction the server created (`createCheckoutTransaction` in
     * paddle-kit/server). Paddle starts from that transaction's items, customer and custom data; the buyer can still
     * change items and custom data in the browser, so the webhook hook decides what is granted. Since v0.8.5:
     * `email` prefills the email field when the transaction has no customer yet (a first purchase); Paddle ignores it
     * for a transaction created with `customerId`.
     */
    openTransaction(transactionId: string, o?: {
        email?: string;
    }): void;
}>;

export { createCheckout };
export type { CheckoutItem, CheckoutOptions };
