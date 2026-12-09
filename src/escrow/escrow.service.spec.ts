import { Types } from 'mongoose';
import { EscrowService } from './escrow.service';

function execOf<T>(v: T) {
  return { exec: jest.fn().mockResolvedValue(v) };
}

describe('EscrowService', () => {
  const bookingId = new Types.ObjectId();
  let booking: Record<string, unknown>;
  let bookingModel: {
    findOneAndUpdate: jest.Mock;
    findById: jest.Mock;
    updateOne: jest.Mock;
  };
  let entryModel: { create: jest.Mock };
  let payoutModel: { findOne: jest.Mock };
  let stripe: {
    isConfigured: jest.Mock;
    stripe: { refunds: { create: jest.Mock } };
  };
  let payouts: { createForBooking: jest.Mock };
  let service: EscrowService;

  beforeEach(() => {
    booking = {
      _id: bookingId,
      bookingRef: 'TOH-1',
      escrowStatus: 'held',
      escrowAmountCents: 10_000,
      currency: 'CAD',
      platformCommissionPct: 10,
      paymentIntentId: 'pi_1',
      travelerId: new Types.ObjectId(),
      requesterId: new Types.ObjectId(),
    };
    bookingModel = {
      findOneAndUpdate: jest.fn(() => execOf({ ...booking })),
      findById: jest.fn(() => execOf({ ...booking })),
      updateOne: jest.fn(() => execOf({})),
    };
    entryModel = { create: jest.fn().mockResolvedValue({}) };
    payoutModel = { findOne: jest.fn(() => execOf(null)) };
    stripe = {
      isConfigured: jest.fn(() => true),
      stripe: {
        refunds: { create: jest.fn().mockResolvedValue({ id: 're_1' }) },
      },
    };
    payouts = {
      createForBooking: jest.fn().mockResolvedValue({ status: 'pending' }),
    };
    service = new EscrowService(
      bookingModel as never,
      entryModel as never,
      payoutModel as never,
      stripe as never,
      payouts as never,
      { createNotification: jest.fn().mockResolvedValue({}) } as never,
      { get: jest.fn(() => '48') } as never,
    );
  });

  const entries = () =>
    entryModel.create.mock.calls.map(
      (c) => c[0] as { type: string; amountCents: number },
    );

  it('release keeps commission and creates a payout for the rest', async () => {
    await service.release(bookingId, 'confirmed');
    expect(entries()).toEqual([
      expect.objectContaining({ type: 'commission', amountCents: 1000 }),
      expect.objectContaining({ type: 'release', amountCents: 9000 }),
    ]);
    expect(payouts.createForBooking).toHaveBeenCalledWith(
      expect.anything(),
      9000,
      'CAD',
    );
  });

  it('release is a no-op when escrow was already settled', async () => {
    bookingModel.findOneAndUpdate.mockReturnValue(execOf(null));
    await service.release(bookingId, 'again');
    expect(entryModel.create).not.toHaveBeenCalled();
    expect(payouts.createForBooking).not.toHaveBeenCalled();
  });

  it('full refund refunds via Stripe and creates no payout', async () => {
    const res = await service.refund(bookingId, { reason: 'dispute' });
    expect(stripe.stripe.refunds.create).toHaveBeenCalledWith(
      expect.objectContaining({ payment_intent: 'pi_1', amount: 10_000 }),
      { idempotencyKey: `refund:${String(bookingId)}` },
    );
    expect(res.refundedCents).toBe(10_000);
    expect(payouts.createForBooking).not.toHaveBeenCalled();
  });

  it('partial refund releases the remainder minus commission', async () => {
    await service.refund(bookingId, { amountCents: 4000, reason: 'damaged' });
    expect(entries()).toEqual([
      expect.objectContaining({ type: 'refund', amountCents: 4000 }),
      expect.objectContaining({ type: 'commission', amountCents: 600 }),
      expect.objectContaining({ type: 'release', amountCents: 5400 }),
    ]);
    expect(payouts.createForBooking).toHaveBeenCalledWith(
      expect.anything(),
      5400,
      'CAD',
    );
  });

  it('refund is refused when nothing is held', async () => {
    bookingModel.findById.mockReturnValue(
      execOf({ ...booking, escrowStatus: 'released' }),
    );
    await expect(service.refund(bookingId, { reason: 'x' })).rejects.toThrow(
      'nothing to refund',
    );
    expect(stripe.stripe.refunds.create).not.toHaveBeenCalled();
  });

  it('freeze stops auto-release', () => {
    const b = {
      escrowStatus: 'held',
      autoReleaseAt: new Date(),
    } as never as Parameters<EscrowService['freeze']>[0];
    service.freeze(b);
    expect(b.escrowStatus).toBe('frozen');
    expect(b.autoReleaseAt).toBeUndefined();
  });

  it('autoReleaseDate uses ESCROW_AUTO_RELEASE_HOURS', () => {
    const from = new Date('2026-01-01T00:00:00Z');
    expect(service.autoReleaseDate(from).toISOString()).toBe(
      '2026-01-03T00:00:00.000Z',
    );
  });

  it('duplicate ledger writes are ignored', async () => {
    entryModel.create.mockRejectedValueOnce(
      Object.assign(new Error('dup'), { code: 11000 }),
    );
    await expect(service.release(bookingId, 'r')).resolves.toBeDefined();
  });
});
