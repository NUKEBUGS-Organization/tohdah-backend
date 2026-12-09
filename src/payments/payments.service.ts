import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { StripeService, toMinor } from '../common/stripe/stripe.service';
import type { CaptureDetails } from '../escrow/escrow.service';

/** Narrow shape used after `webhooks.constructEvent` verification. */
export type StripeVerifiedEvent = {
  id: string;
  type: string;
  account?: string;
  data: {
    object: Record<string, unknown> & {
      id: string;
      metadata?: Record<string, string>;
    };
  };
};

@Injectable()
export class PaymentsService {
  constructor(
    private readonly config: ConfigService,
    private readonly stripeService: StripeService,
  ) {}

  /**
   * Charge the sender into the platform account. Funds stay there (escrow) until the
   * booking is released; `transfer_group` links the later payout transfer to this charge.
   */
  async createPaymentIntent(params: {
    amount: number;
    currency: string;
    bookingId: string;
    bookingRef?: string;
    requesterId: string;
  }): Promise<{ clientSecret: string; paymentIntentId: string }> {
    const stripe = this.stripeService.stripe;
    const intent = await stripe.paymentIntents.create({
      amount: toMinor(params.amount),
      currency: params.currency.toLowerCase(),
      automatic_payment_methods: { enabled: true },
      transfer_group: `booking_${params.bookingId}`,
      description: params.bookingRef
        ? `Tohdah booking ${params.bookingRef}`
        : 'Tohdah booking',
      metadata: {
        bookingId: params.bookingId,
        requesterId: params.requesterId,
      },
    });
    return {
      clientSecret: intent.client_secret!,
      paymentIntentId: intent.id,
    };
  }

  /** Verifies with Stripe that the PaymentIntent succeeded and returns what was captured. */
  async getSucceededCapture(
    paymentIntentId: string,
  ): Promise<{ bookingId: string; capture: CaptureDetails }> {
    const stripe = this.stripeService.stripe;
    const intent = await stripe.paymentIntents.retrieve(paymentIntentId);
    if (intent.status !== 'succeeded') {
      throw new BadRequestException(
        `Payment is not complete (status: ${intent.status})`,
      );
    }
    const bookingId = intent.metadata?.bookingId;
    if (!bookingId) {
      throw new BadRequestException('PaymentIntent missing bookingId metadata');
    }
    const charge = intent.latest_charge;
    return {
      bookingId,
      capture: {
        paymentIntentId: intent.id,
        amountCents: intent.amount_received || intent.amount,
        currency: intent.currency,
        chargeId: typeof charge === 'string' ? charge : charge?.id,
      },
    };
  }

  constructWebhookEvent(
    payload: Buffer,
    signature: string,
  ): StripeVerifiedEvent {
    const stripe = this.stripeService.stripe;
    const secret = this.config.get<string>('STRIPE_WEBHOOK_SECRET')?.trim();
    if (!secret) {
      throw new BadRequestException('STRIPE_WEBHOOK_SECRET is not configured');
    }
    return stripe.webhooks.constructEvent(
      payload,
      signature,
      secret,
    ) as unknown as StripeVerifiedEvent;
  }
}
