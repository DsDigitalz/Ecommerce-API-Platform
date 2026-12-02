import { PaystackGateway, FlutterwaveGateway } from '../../src/modules/payments/payment.gateway';
import { hmacSha512 } from '../../src/common/utils/crypto';
import { env } from '../../src/config/env';

describe('Payment Gateway Signature Verification', () => {
  it('validates Paystack HMAC-SHA512 webhook signature', () => {
    const gateway = new PaystackGateway();
    const rawBody = Buffer.from(JSON.stringify({ event: 'charge.success', data: { id: 1 } }));
    const validSig = hmacSha512(rawBody, env.PAYSTACK_SECRET_KEY);

    expect(gateway.verifyWebhookSignature(rawBody, { 'x-paystack-signature': validSig })).toBe(true);
    expect(gateway.verifyWebhookSignature(rawBody, { 'x-paystack-signature': 'tampered' })).toBe(false);
    expect(gateway.verifyWebhookSignature(rawBody, {})).toBe(false);
  });

  it('validates Flutterwave verif-hash header', () => {
    const gateway = new FlutterwaveGateway();
    const rawBody = Buffer.from('{}');

    expect(
      gateway.verifyWebhookSignature(rawBody, { 'verif-hash': env.FLUTTERWAVE_WEBHOOK_HASH })
    ).toBe(true);
    expect(gateway.verifyWebhookSignature(rawBody, { 'verif-hash': 'wrong-hash' })).toBe(false);
  });
});
