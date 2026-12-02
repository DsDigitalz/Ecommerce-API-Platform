import { PaymentProvider } from '@prisma/client';
import { env } from '../../config/env';
import { hmacSha512, timingSafeEqualString } from '../../common/utils/crypto';
import { BadRequestError } from '../../common/errors/AppError';

export interface InitializePaymentRequest {
  email: string;
  amountMinor: number;
  currency: string;
  reference: string;
  callbackUrl?: string;
  metadata?: Record<string, unknown>;
}

export interface InitializePaymentResponse {
  authorizationUrl: string;
  accessCode?: string;
  reference: string;
}

export interface VerifyPaymentResponse {
  status: 'SUCCESS' | 'FAILED' | 'PENDING';
  amountMinor: number;
  currency: string;
  providerRef?: string;
  raw: Record<string, unknown>;
}

export interface RefundPaymentResponse {
  status: 'REFUNDED' | 'PENDING';
  providerRefundRef?: string;
  raw: Record<string, unknown>;
}

export interface PaymentGateway {
  provider: PaymentProvider;
  initialize(input: InitializePaymentRequest): Promise<InitializePaymentResponse>;
  verify(reference: string): Promise<VerifyPaymentResponse>;
  refund(reference: string, amountMinor?: number): Promise<RefundPaymentResponse>;
  verifyWebhookSignature(rawBody: Buffer, headers: Record<string, string | string[] | undefined>): boolean;
}

export class PaystackGateway implements PaymentGateway {
  public readonly provider = PaymentProvider.PAYSTACK;

  async initialize(input: InitializePaymentRequest): Promise<InitializePaymentResponse> {
    if (env.NODE_ENV === 'test' || env.PAYSTACK_SECRET_KEY.startsWith('sk_test_demo')) {
      return {
        authorizationUrl: `https://checkout.paystack.com/demo/${input.reference}`,
        accessCode: `acc_${input.reference}`,
        reference: input.reference,
      };
    }

    const response = await fetch(`${env.PAYSTACK_BASE_URL}/transaction/initialize`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.PAYSTACK_SECRET_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        email: input.email,
        amount: input.amountMinor,
        currency: input.currency,
        reference: input.reference,
        callback_url: input.callbackUrl,
        metadata: input.metadata,
      }),
    });

    const json = (await response.json()) as {
      status: boolean;
      message?: string;
      data?: { authorization_url: string; access_code: string; reference: string };
    };

    if (!response.ok || !json.status || !json.data) {
      throw new BadRequestError(json.message ?? 'Paystack initialization failed');
    }

    return {
      authorizationUrl: json.data.authorization_url,
      accessCode: json.data.access_code,
      reference: json.data.reference,
    };
  }

  async verify(reference: string): Promise<VerifyPaymentResponse> {
    if (env.NODE_ENV === 'test' || env.PAYSTACK_SECRET_KEY.startsWith('sk_test_demo')) {
      return {
        status: 'PENDING',
        amountMinor: 0,
        currency: env.DEFAULT_CURRENCY,
        raw: { simulated: true, reference },
      };
    }

    const response = await fetch(
      `${env.PAYSTACK_BASE_URL}/transaction/verify/${encodeURIComponent(reference)}`,
      {
        headers: { Authorization: `Bearer ${env.PAYSTACK_SECRET_KEY}` },
      }
    );

    const json = (await response.json()) as {
      status: boolean;
      data?: { status: string; amount: number; currency: string; id?: number };
    };

    if (!response.ok || !json.status || !json.data) {
      throw new BadRequestError('Unable to verify Paystack transaction');
    }

    const mapped =
      json.data.status === 'success'
        ? 'SUCCESS'
        : json.data.status === 'failed'
          ? 'FAILED'
          : 'PENDING';

    return {
      status: mapped,
      amountMinor: Number(json.data.amount),
      currency: json.data.currency,
      providerRef: json.data.id ? String(json.data.id) : undefined,
      raw: json as unknown as Record<string, unknown>,
    };
  }

  async refund(reference: string, amountMinor?: number): Promise<RefundPaymentResponse> {
    if (env.NODE_ENV === 'test' || env.PAYSTACK_SECRET_KEY.startsWith('sk_test_demo')) {
      return {
        status: 'REFUNDED',
        providerRefundRef: `rf_${reference}`,
        raw: { simulated: true, reference, amountMinor },
      };
    }

    const response = await fetch(`${env.PAYSTACK_BASE_URL}/refund`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.PAYSTACK_SECRET_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        transaction: reference,
        ...(amountMinor ? { amount: amountMinor } : {}),
      }),
    });

    const json = (await response.json()) as {
      status: boolean;
      message?: string;
      data?: { id?: number };
    };
    if (!response.ok || !json.status) {
      throw new BadRequestError(json.message ?? 'Paystack refund failed');
    }

    return {
      status: 'REFUNDED',
      providerRefundRef: json.data?.id ? String(json.data.id) : undefined,
      raw: json as unknown as Record<string, unknown>,
    };
  }

  verifyWebhookSignature(
    rawBody: Buffer,
    headers: Record<string, string | string[] | undefined>
  ): boolean {
    const sigHeader = headers['x-paystack-signature'];
    const signature = Array.isArray(sigHeader) ? sigHeader[0] : sigHeader;
    if (!signature) return false;
    const expected = hmacSha512(rawBody, env.PAYSTACK_SECRET_KEY);
    return timingSafeEqualString(signature, expected);
  }
}

export class FlutterwaveGateway implements PaymentGateway {
  public readonly provider = PaymentProvider.FLUTTERWAVE;

  async initialize(input: InitializePaymentRequest): Promise<InitializePaymentResponse> {
    if (env.NODE_ENV === 'test' || env.FLUTTERWAVE_SECRET_KEY.includes('demo')) {
      return {
        authorizationUrl: `https://checkout.flutterwave.com/v3/hosted/pay/${input.reference}`,
        reference: input.reference,
      };
    }

    const response = await fetch(`${env.FLUTTERWAVE_BASE_URL}/payments`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.FLUTTERWAVE_SECRET_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        tx_ref: input.reference,
        amount: Number((input.amountMinor / 100).toFixed(2)),
        currency: input.currency,
        redirect_url: input.callbackUrl ?? `${env.APP_URL}/api/v1/payments/callback`,
        customer: { email: input.email },
        meta: input.metadata,
      }),
    });

    const json = (await response.json()) as {
      status: string;
      message?: string;
      data?: { link: string };
    };

    if (!response.ok || json.status !== 'success' || !json.data) {
      throw new BadRequestError(json.message ?? 'Flutterwave initialization failed');
    }

    return {
      authorizationUrl: json.data.link,
      reference: input.reference,
    };
  }

  async verify(reference: string): Promise<VerifyPaymentResponse> {
    if (env.NODE_ENV === 'test' || env.FLUTTERWAVE_SECRET_KEY.includes('demo')) {
      return {
        status: 'PENDING',
        amountMinor: 0,
        currency: env.DEFAULT_CURRENCY,
        raw: { simulated: true, reference },
      };
    }

    const response = await fetch(
      `${env.FLUTTERWAVE_BASE_URL}/transactions/verify_by_reference?tx_ref=${encodeURIComponent(reference)}`,
      {
        headers: { Authorization: `Bearer ${env.FLUTTERWAVE_SECRET_KEY}` },
      }
    );

    const json = (await response.json()) as {
      status: string;
      data?: { status: string; amount: number; currency: string; id?: number };
    };

    if (!response.ok || json.status !== 'success' || !json.data) {
      throw new BadRequestError('Unable to verify Flutterwave transaction');
    }

    const mapped =
      json.data.status === 'successful'
        ? 'SUCCESS'
        : json.data.status === 'failed'
          ? 'FAILED'
          : 'PENDING';

    return {
      status: mapped,
      amountMinor: Math.round(Number(json.data.amount) * 100),
      currency: json.data.currency,
      providerRef: json.data.id ? String(json.data.id) : undefined,
      raw: json as unknown as Record<string, unknown>,
    };
  }

  async refund(reference: string, amountMinor?: number): Promise<RefundPaymentResponse> {
    if (env.NODE_ENV === 'test' || env.FLUTTERWAVE_SECRET_KEY.includes('demo')) {
      return {
        status: 'REFUNDED',
        providerRefundRef: `flw_rf_${reference}`,
        raw: { simulated: true, reference, amountMinor },
      };
    }

    const response = await fetch(
      `${env.FLUTTERWAVE_BASE_URL}/transactions/${encodeURIComponent(reference)}/refund`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.FLUTTERWAVE_SECRET_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(
          amountMinor ? { amount: Number((amountMinor / 100).toFixed(2)) } : {}
        ),
      }
    );

    const json = (await response.json()) as {
      status: string;
      message?: string;
      data?: { id?: number };
    };
    if (!response.ok || json.status !== 'success') {
      throw new BadRequestError(json.message ?? 'Flutterwave refund failed');
    }

    return {
      status: 'REFUNDED',
      providerRefundRef: json.data?.id ? String(json.data.id) : undefined,
      raw: json as unknown as Record<string, unknown>,
    };
  }

  verifyWebhookSignature(
    _rawBody: Buffer,
    headers: Record<string, string | string[] | undefined>
  ): boolean {
    const hashHeader = headers['verif-hash'];
    const signature = Array.isArray(hashHeader) ? hashHeader[0] : hashHeader;
    if (!signature) return false;
    return timingSafeEqualString(signature, env.FLUTTERWAVE_WEBHOOK_HASH);
  }
}

export function getPaymentGateway(provider: PaymentProvider): PaymentGateway {
  switch (provider) {
    case PaymentProvider.PAYSTACK:
      return new PaystackGateway();
    case PaymentProvider.FLUTTERWAVE:
      return new FlutterwaveGateway();
  }
}
