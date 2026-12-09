import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { StripeService } from '../common/stripe/stripe.service';
import { PaymentsService } from './payments.service';

const stripeInstance = {
  paymentIntents: {
    create: jest.fn(),
    retrieve: jest.fn(),
  },
  webhooks: {
    constructEvent: jest.fn(),
  },
};

jest.mock('stripe', () => jest.fn().mockImplementation(() => stripeInstance));

function makeConfig(values: Record<string, string | undefined>): ConfigService {
  return { get: jest.fn((k: string) => values[k]) } as unknown as ConfigService;
}

describe('PaymentsService', () => {
  let service: PaymentsService;

  beforeEach(() => {
    jest.clearAllMocks();
    const config = makeConfig({
      STRIPE_SECRET_KEY: 'sk_test_xxx',
      STRIPE_WEBHOOK_SECRET: 'whsec_test',
    });
    service = new PaymentsService(config, new StripeService(config));
  });

  it('createPaymentIntent charges the platform in cents with a booking transfer group', async () => {
    stripeInstance.paymentIntents.create.mockResolvedValue({
      id: 'pi_1',
      client_secret: 'secret_1',
    });

    const res = await service.createPaymentIntent({
      amount: 12.5,
      currency: 'CAD',
      bookingId: 'bid',
      requesterId: 'rid',
    });

    expect(res).toEqual({ clientSecret: 'secret_1', paymentIntentId: 'pi_1' });
    expect(stripeInstance.paymentIntents.create).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 1250,
        currency: 'cad',
        transfer_group: 'booking_bid',
        metadata: { bookingId: 'bid', requesterId: 'rid' },
      }),
    );
  });

  it('getSucceededCapture returns booking id and captured amount/charge', async () => {
    stripeInstance.paymentIntents.retrieve.mockResolvedValue({
      id: 'pi_1',
      status: 'succeeded',
      amount: 1250,
      amount_received: 1250,
      currency: 'cad',
      latest_charge: 'ch_1',
      metadata: { bookingId: 'booking-abc' },
    });

    const res = await service.getSucceededCapture('pi_1');
    expect(res).toEqual({
      bookingId: 'booking-abc',
      capture: {
        paymentIntentId: 'pi_1',
        amountCents: 1250,
        currency: 'cad',
        chargeId: 'ch_1',
      },
    });
  });

  it('getSucceededCapture rejects a payment that is not complete', async () => {
    stripeInstance.paymentIntents.retrieve.mockResolvedValue({
      id: 'pi_1',
      status: 'processing',
      metadata: { bookingId: 'booking-abc' },
    });
    await expect(service.getSucceededCapture('pi_1')).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('constructWebhookEvent throws on invalid signature', () => {
    stripeInstance.webhooks.constructEvent.mockImplementation(() => {
      throw new Error('bad sig');
    });
    expect(() =>
      service.constructWebhookEvent(Buffer.from('{}'), 'sig'),
    ).toThrow('bad sig');
  });
});

describe('PaymentsService without Stripe key', () => {
  it('createPaymentIntent throws BadRequestException', async () => {
    const config = makeConfig({});
    const svc = new PaymentsService(config, new StripeService(config));
    await expect(
      svc.createPaymentIntent({
        amount: 1,
        currency: 'usd',
        bookingId: 'a',
        requesterId: 'b',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
