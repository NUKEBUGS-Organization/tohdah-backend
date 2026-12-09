import { BadRequestException } from '@nestjs/common';
import { Types } from 'mongoose';
import { PayoutsService } from './payouts.service';

function execOf<T>(v: T) {
  return { exec: jest.fn().mockResolvedValue(v) };
}

describe('PayoutsService', () => {
  const travelerId = new Types.ObjectId();
  let payout: Record<string, unknown> & { save: jest.Mock };
  let traveler: Record<string, unknown>;
  let payoutModel: { findById: jest.Mock; findOneAndUpdate: jest.Mock };
  let userModel: { findById: jest.Mock; updateOne: jest.Mock };
  let transfers: { create: jest.Mock };
  let service: PayoutsService;

  beforeEach(() => {
    payout = {
      _id: new Types.ObjectId(),
      bookingId: new Types.ObjectId(),
      travelerId,
      amountCents: 9000,
      currency: 'CAD',
      status: 'pending',
      attempts: 0,
      save: jest.fn().mockResolvedValue(undefined),
    };
    traveler = { _id: travelerId, payout: undefined };
    payoutModel = {
      findById: jest.fn(() => execOf(payout)),
      findOneAndUpdate: jest.fn(() =>
        execOf(Object.assign(payout, { status: 'processing', attempts: 1 })),
      ),
    };
    userModel = {
      findById: jest.fn(() => execOf(traveler)),
      updateOne: jest.fn(() => execOf({})),
    };
    transfers = { create: jest.fn().mockResolvedValue({ id: 'tr_1' }) };
    const stripe = {
      isConfigured: () => true,
      connectCountries: () => ['CA', 'US', 'GB'],
      stripe: { transfers },
    };
    service = new PayoutsService(
      payoutModel as never,
      userModel as never,
      stripe as never,
      { createNotification: jest.fn().mockResolvedValue({}) } as never,
      { get: jest.fn() } as never,
    );
  });

  it('puts the payout on hold when the traveler has no payout method', async () => {
    await service.dispatch(payout._id as Types.ObjectId);
    expect(payout.status).toBe('on_hold');
    expect(transfers.create).not.toHaveBeenCalled();
  });

  it('queues a manual payout for an Indian traveler with a UPI handle', async () => {
    traveler.payout = { country: 'IN', method: 'razorpay', handle: 'name@upi' };
    await service.dispatch(payout._id as Types.ObjectId);
    expect(payout.status).toBe('pending');
    expect(payout.method).toBe('razorpay');
    expect(transfers.create).not.toHaveBeenCalled();
  });

  it('transfers to a ready Stripe Connect account', async () => {
    traveler.payout = {
      country: 'CA',
      method: 'stripe_connect',
      stripeAccountId: 'acct_1',
      stripePayoutsEnabled: true,
    };
    await service.dispatch(payout._id as Types.ObjectId, 'ch_1');
    expect(transfers.create).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 9000,
        currency: 'cad',
        destination: 'acct_1',
        source_transaction: 'ch_1',
      }),
      expect.objectContaining({
        idempotencyKey: expect.stringContaining('payout:'),
      }),
    );
    expect(payout.status).toBe('paid');
    expect(payout.stripeTransferId).toBe('tr_1');
  });

  it('marks the payout failed when the transfer errors', async () => {
    traveler.payout = {
      country: 'CA',
      method: 'stripe_connect',
      stripeAccountId: 'acct_1',
      stripePayoutsEnabled: true,
    };
    transfers.create.mockRejectedValue(new Error('insufficient_funds'));
    await service.dispatch(payout._id as Types.ObjectId);
    expect(payout.status).toBe('failed');
    expect(payout.failureReason).toContain('insufficient_funds');
  });

  it('does not transfer when Stripe onboarding is unfinished', async () => {
    traveler.payout = {
      country: 'CA',
      method: 'stripe_connect',
      stripeAccountId: 'acct_1',
      stripePayoutsEnabled: false,
    };
    await service.dispatch(payout._id as Types.ObjectId);
    expect(payout.status).toBe('on_hold');
    expect(transfers.create).not.toHaveBeenCalled();
  });

  it('offers regional manual methods outside Stripe Connect countries', () => {
    expect(service.methodsFor('IN')).toEqual([
      'razorpay',
      'remitly',
      'paypal',
      'bank_transfer',
    ]);
    expect(service.methodsFor('CA')).toEqual(['stripe_connect']);
    expect(service.methodsFor('TT')[0]).toBe('wipay');
  });

  it('rejects a method not offered in the country', async () => {
    await expect(
      service.updateSettings(String(travelerId), {
        country: 'IN',
        method: 'wipay',
        handle: 'x@y.z',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('refuses to mark an already-paid payout as paid again', async () => {
    payout.status = 'paid';
    await expect(
      service.markPaid(new Types.ObjectId().toString(), String(payout._id), {
        reference: 'REF1',
      }),
    ).rejects.toThrow('already paid');
  });
});
