import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  Booking,
  type BookingDocument,
  type EscrowStatus,
} from '../bookings/schemas/booking.schema';
import {
  StripeService,
  fromMinor,
  toMinor,
} from '../common/stripe/stripe.service';
import { NotificationsService } from '../notifications/notifications.service';
import {
  EscrowEntry,
  type EscrowEntryDocument,
  type EscrowEntryType,
} from './schemas/escrow-entry.schema';
import { Payout, type PayoutDocument } from './schemas/payout.schema';
import { PayoutsService } from './payouts.service';

/** Details of a successful capture from Stripe (or a dev/test stand-in). */
export type CaptureDetails = {
  paymentIntentId: string;
  amountCents: number;
  currency: string;
  chargeId?: string;
};

/** States in which money is still held by the platform and can be released or refunded. */
const RELEASABLE: EscrowStatus[] = ['held', 'frozen'];

const DEFAULT_AUTO_RELEASE_HOURS = 72;

@Injectable()
export class EscrowService {
  private readonly logger = new Logger(EscrowService.name);

  constructor(
    @InjectModel(Booking.name)
    private readonly bookingModel: Model<BookingDocument>,
    @InjectModel(EscrowEntry.name)
    private readonly entryModel: Model<EscrowEntryDocument>,
    @InjectModel(Payout.name)
    private readonly payoutModel: Model<PayoutDocument>,
    private readonly stripe: StripeService,
    private readonly payouts: PayoutsService,
    private readonly notifications: NotificationsService,
    private readonly config: ConfigService,
  ) {}

  // ---------------------------------------------------------------------------
  // Lifecycle hooks (called by BookingsService / PaymentsController)
  // ---------------------------------------------------------------------------

  /** Sender paid: money is now held. Idempotent per PaymentIntent. */
  async recordCapture(
    booking: BookingDocument,
    capture: CaptureDetails,
  ): Promise<void> {
    booking.escrowStatus = 'held';
    booking.escrowAmountCents = capture.amountCents;
    booking.currency = capture.currency.toUpperCase();
    if (capture.chargeId) booking.stripeChargeId = capture.chargeId;
    await this.addEntry(
      booking,
      'charge',
      capture.amountCents,
      `charge:${capture.paymentIntentId}`,
      {
        externalRef: capture.paymentIntentId,
        note: 'Payment captured from sender',
      },
    );
  }

  /** Deadline after which escrow is released if the sender neither confirms nor disputes. */
  autoReleaseDate(from = new Date()): Date {
    const raw = Number(this.config.get<string>('ESCROW_AUTO_RELEASE_HOURS'));
    const hours =
      Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_AUTO_RELEASE_HOURS;
    return new Date(from.getTime() + hours * 3_600_000);
  }

  /** Dispute opened: stop any auto-release. Mutates the document; caller saves. */
  freeze(booking: BookingDocument): void {
    if (booking.escrowStatus === 'held') booking.escrowStatus = 'frozen';
    booking.autoReleaseAt = undefined;
  }

  /**
   * Release held money: platform keeps its commission, the rest becomes a Payout for the
   * traveler. Safe to call more than once (only the first call moves money).
   */
  async release(
    bookingId: Types.ObjectId | string,
    reason: string,
  ): Promise<PayoutDocument | null> {
    const booking = await this.claim(bookingId, 'released');
    if (!booking) {
      return this.payoutModel
        .findOne({ bookingId: new Types.ObjectId(String(bookingId)) })
        .exec();
    }
    const base = this.capturedCents(booking);
    return this.settleToTraveler(booking, base, reason);
  }

  /**
   * Refund the sender. Without `amountCents` (or with the full amount) everything is
   * refunded; otherwise the remainder is released to the traveler minus commission.
   */
  async refund(
    bookingId: Types.ObjectId | string,
    opts: { amountCents?: number; reason: string },
  ): Promise<{ refundedCents: number; payout: PayoutDocument | null }> {
    const current = await this.bookingModel.findById(bookingId).exec();
    if (!current) throw new BadRequestException('Booking not found');
    if (!this.isReleasable(current)) {
      throw new BadRequestException(
        `Escrow is ${current.escrowStatus}; nothing to refund`,
      );
    }
    const base = this.capturedCents(current);
    const refundCents = Math.min(
      base,
      Math.max(0, Math.round(opts.amountCents ?? base)),
    );
    if (refundCents <= 0)
      throw new BadRequestException('Refund amount must be greater than 0');
    const full = refundCents >= base;

    // Move money first (idempotency key makes a retry safe), then record it.
    let refundId: string | undefined;
    if (current.paymentIntentId && this.stripe.isConfigured()) {
      const refund = await this.stripe.stripe.refunds.create(
        {
          payment_intent: current.paymentIntentId,
          amount: refundCents,
          metadata: { bookingId: String(current._id) },
        },
        { idempotencyKey: `refund:${String(current._id)}` },
      );
      refundId = refund.id;
    } else {
      this.logger.warn(
        `Booking ${String(current._id)}: no Stripe payment to refund; recording ledger only`,
      );
    }

    const booking = await this.claim(
      current._id,
      full ? 'refunded' : 'partially_refunded',
    );
    if (!booking)
      throw new BadRequestException(
        'Escrow changed while refunding; reload and retry',
      );
    booking.refundAmount = fromMinor(refundCents);
    await this.bookingModel
      .updateOne(
        { _id: booking._id },
        { $set: { refundAmount: booking.refundAmount } },
      )
      .exec();
    await this.addEntry(
      booking,
      'refund',
      refundCents,
      `refund:${String(booking._id)}`,
      {
        externalRef: refundId,
        note: opts.reason,
      },
    );

    void this.notifySafe(
      booking.requesterId,
      'escrow_refunded',
      'Refund issued',
      `${this.fmt(refundCents, booking.currency)} has been refunded to your payment method.`,
      booking,
    );

    const payout = full
      ? null
      : await this.settleToTraveler(booking, base - refundCents, opts.reason);
    return { refundedCents: refundCents, payout };
  }

  // ---------------------------------------------------------------------------
  // Read models
  // ---------------------------------------------------------------------------

  async getView(booking: BookingDocument) {
    const [entries, payout] = await Promise.all([
      this.entryModel
        .find({ bookingId: booking._id })
        .sort({ createdAt: 1 })
        .lean()
        .exec(),
      this.payoutModel.findOne({ bookingId: booking._id }).lean().exec(),
    ]);
    const currency = booking.currency || 'USD';
    return {
      bookingId: String(booking._id),
      escrowStatus: booking.escrowStatus ?? 'none',
      currency,
      amountHeld:
        booking.escrowAmountCents != null
          ? fromMinor(booking.escrowAmountCents)
          : null,
      autoReleaseAt: booking.autoReleaseAt ?? null,
      releasedAt: booking.escrowReleasedAt ?? null,
      refundAmount: booking.refundAmount ?? null,
      payout: payout
        ? {
            status: payout.status,
            amount: fromMinor(payout.amountCents),
            currency: payout.currency,
            method: payout.method ?? null,
            paidAt: payout.paidAt ?? null,
          }
        : null,
      ledger: entries.map((e) => ({
        type: e.type,
        amount: fromMinor(e.amountCents),
        currency: e.currency,
        note: e.note ?? null,
        at: (e as unknown as { createdAt?: Date }).createdAt ?? null,
      })),
    };
  }

  /** Totals per currency for the admin dashboard. */
  async summary() {
    const [ledger, held, payouts] = await Promise.all([
      this.entryModel
        .aggregate<{
          _id: { type: string; currency: string };
          cents: number;
        }>([
          {
            $group: {
              _id: { type: '$type', currency: '$currency' },
              cents: { $sum: '$amountCents' },
            },
          },
        ])
        .exec(),
      this.bookingModel
        .aggregate<{
          _id: { currency: string; status: string };
          cents: number;
          count: number;
        }>([
          { $match: { escrowStatus: { $in: RELEASABLE } } },
          {
            $group: {
              _id: { currency: '$currency', status: '$escrowStatus' },
              cents: { $sum: '$escrowAmountCents' },
              count: { $sum: 1 },
            },
          },
        ])
        .exec(),
      this.payoutModel
        .aggregate<{
          _id: { status: string; currency: string };
          cents: number;
          count: number;
        }>([
          {
            $group: {
              _id: { status: '$status', currency: '$currency' },
              cents: { $sum: '$amountCents' },
              count: { $sum: 1 },
            },
          },
        ])
        .exec(),
    ]);
    return {
      ledger: ledger.map((r) => ({
        type: r._id.type,
        currency: r._id.currency,
        amount: fromMinor(r.cents),
      })),
      currentlyHeld: held.map((r) => ({
        currency: r._id.currency,
        escrowStatus: r._id.status,
        amount: fromMinor(r.cents ?? 0),
        bookings: r.count,
      })),
      payouts: payouts.map((r) => ({
        status: r._id.status,
        currency: r._id.currency,
        amount: fromMinor(r.cents),
        count: r.count,
      })),
    };
  }

  // ---------------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------------

  /** Paid bookings created before escrow existed have status `none` but did take money. */
  private isReleasable(
    b: Pick<BookingDocument, 'escrowStatus' | 'paymentIntentId'>,
  ): boolean {
    const s = b.escrowStatus ?? 'none';
    return RELEASABLE.includes(s) || (s === 'none' && !!b.paymentIntentId);
  }

  /**
   * Atomically move escrow from a releasable state to `to`. Returns the booking as it is
   * after the claim, or null if another call already settled it.
   */
  private async claim(
    bookingId: Types.ObjectId | string,
    to: EscrowStatus,
  ): Promise<BookingDocument | null> {
    const now = new Date();
    return this.bookingModel
      .findOneAndUpdate(
        {
          _id: new Types.ObjectId(String(bookingId)),
          $or: [
            { escrowStatus: { $in: RELEASABLE } },
            {
              escrowStatus: { $in: ['none', null] },
              paymentIntentId: { $exists: true, $ne: null },
            },
          ],
        },
        {
          $set: { escrowStatus: to, escrowReleasedAt: now },
          $unset: { autoReleaseAt: 1 },
        },
        { new: true },
      )
      .exec();
  }

  private capturedCents(b: BookingDocument): number {
    if (b.escrowAmountCents != null) return b.escrowAmountCents;
    const fee = b.agreedFee ?? b.counterFee ?? b.offeredFee ?? 0;
    return toMinor(fee);
  }

  private async settleToTraveler(
    booking: BookingDocument,
    grossCents: number,
    reason: string,
  ): Promise<PayoutDocument | null> {
    const pct = booking.platformCommissionPct ?? 10;
    const commission = Math.round((grossCents * pct) / 100);
    const toTraveler = Math.max(0, grossCents - commission);
    const id = String(booking._id);
    await this.addEntry(booking, 'commission', commission, `commission:${id}`, {
      note: `${pct}% platform fee`,
    });
    await this.addEntry(booking, 'release', toTraveler, `release:${id}`, {
      note: reason,
    });
    if (toTraveler <= 0) return null;

    void this.notifySafe(
      booking.travelerId,
      'escrow_released',
      'Payment released',
      `${this.fmt(toTraveler, booking.currency)} has been released to you for booking ${booking.bookingRef}.`,
      booking,
    );
    return this.payouts.createForBooking(
      booking,
      toTraveler,
      booking.currency || 'USD',
    );
  }

  private async addEntry(
    booking: BookingDocument,
    type: EscrowEntryType,
    amountCents: number,
    idempotencyKey: string,
    extra: { externalRef?: string; note?: string } = {},
  ): Promise<void> {
    try {
      await this.entryModel.create({
        bookingId: booking._id,
        type,
        amountCents,
        currency: (booking.currency || 'USD').toUpperCase(),
        idempotencyKey,
        ...extra,
      });
    } catch (err: unknown) {
      // Duplicate key = this movement was already recorded (webhook retry etc.).
      if ((err as { code?: number }).code !== 11000) throw err;
    }
  }

  private fmt(cents: number, currency?: string): string {
    try {
      return new Intl.NumberFormat('en', {
        style: 'currency',
        currency: currency || 'USD',
      }).format(fromMinor(cents));
    } catch {
      return `${fromMinor(cents)} ${currency ?? ''}`.trim();
    }
  }

  private async notifySafe(
    userId: Types.ObjectId,
    type: 'escrow_released' | 'escrow_refunded',
    title: string,
    body: string,
    booking: BookingDocument,
  ): Promise<void> {
    try {
      await this.notifications.createNotification({
        userId,
        type,
        title,
        body,
        metadata: { bookingId: String(booking._id) },
      });
    } catch (err) {
      this.logger.warn(`Notification failed: ${String(err)}`);
    }
  }
}
