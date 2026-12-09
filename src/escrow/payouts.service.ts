import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import type { BookingDocument } from '../bookings/schemas/booking.schema';
import { StripeService, fromMinor } from '../common/stripe/stripe.service';
import { NotificationsService } from '../notifications/notifications.service';
import {
  User,
  type UserDocument,
  type UserPayoutSettings,
} from '../users/schemas/user.schema';
import {
  MANUAL_PAYOUT_METHODS,
  Payout,
  type PayoutDocument,
  type PayoutMethod,
  type PayoutStatus,
} from './schemas/payout.schema';

/** Manual payout options offered per country (first = recommended). */
const REGIONAL_METHODS: Record<string, PayoutMethod[]> = {
  IN: ['razorpay', 'remitly', 'paypal', 'bank_transfer'],
  PK: ['remitly', 'bank_transfer'],
  // Caribbean markets served by WiPay
  TT: ['wipay', 'paypal', 'remitly'],
  JM: ['wipay', 'paypal', 'remitly'],
  BB: ['wipay', 'paypal', 'remitly'],
  GY: ['wipay', 'remitly'],
};
const DEFAULT_MANUAL_METHODS: PayoutMethod[] = [
  'paypal',
  'remitly',
  'bank_transfer',
];

export type PayoutSettingsView = {
  country: string | null;
  mode: 'stripe_connect' | 'manual' | null;
  method: string | null;
  handle: string | null;
  availableMethods: PayoutMethod[];
  stripe: {
    configured: boolean;
    accountConnected: boolean;
    payoutsEnabled: boolean;
    requirementsDue: boolean;
  };
  ready: boolean;
};

@Injectable()
export class PayoutsService {
  private readonly logger = new Logger(PayoutsService.name);

  constructor(
    @InjectModel(Payout.name)
    private readonly payoutModel: Model<PayoutDocument>,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    private readonly stripe: StripeService,
    private readonly notifications: NotificationsService,
    private readonly config: ConfigService,
  ) {}

  // ---------------------------------------------------------------------------
  // Traveler payout settings
  // ---------------------------------------------------------------------------

  isConnectCountry(country?: string | null): boolean {
    return (
      !!country &&
      this.stripe.connectCountries().includes(country.toUpperCase())
    );
  }

  methodsFor(country?: string | null): PayoutMethod[] {
    if (!country) return [];
    const c = country.toUpperCase();
    if (this.isConnectCountry(c)) return ['stripe_connect'];
    return REGIONAL_METHODS[c] ?? DEFAULT_MANUAL_METHODS;
  }

  async getSettings(
    userId: string,
    refreshStripe = true,
  ): Promise<PayoutSettingsView> {
    let user = await this.mustGetUser(userId);
    if (
      refreshStripe &&
      user.payout?.stripeAccountId &&
      this.stripe.isConfigured()
    ) {
      await this.syncStripeAccount(user).catch((e) =>
        this.logger.warn(`Stripe account refresh failed: ${String(e)}`),
      );
      user = await this.mustGetUser(userId);
    }
    return this.view(user.payout);
  }

  async updateSettings(
    userId: string,
    dto: { country: string; method?: string; handle?: string },
  ): Promise<PayoutSettingsView> {
    const country = dto.country.trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(country)) {
      throw new BadRequestException(
        'country must be a 2-letter ISO code, e.g. CA or IN',
      );
    }
    const user = await this.mustGetUser(userId);
    const prev = user.payout ?? {};
    const next: UserPayoutSettings = {
      ...prev,
      country,
      updatedAt: new Date(),
    };

    if (this.isConnectCountry(country)) {
      next.method = 'stripe_connect';
      next.handle = undefined;
    } else {
      const allowed = this.methodsFor(country);
      const method = (dto.method ?? '') as PayoutMethod;
      if (!allowed.includes(method)) {
        throw new BadRequestException(
          `For ${country} choose one of: ${allowed.join(', ')}`,
        );
      }
      const handle = dto.handle?.trim();
      if (!handle || handle.length < 3 || handle.length > 200) {
        throw new BadRequestException(
          'Enter where to send your payout (PayPal email, UPI ID, phone or account reference)',
        );
      }
      next.method = method;
      next.handle = handle;
    }
    await this.userModel
      .updateOne({ _id: user._id }, { $set: { payout: next } })
      .exec();
    await this.resumeOnHold(user._id);
    return this.getSettings(userId, false);
  }

  /** Creates (once) the traveler's Express account and returns a Stripe onboarding URL. */
  async createStripeOnboardingLink(userId: string): Promise<{ url: string }> {
    const user = await this.mustGetUser(userId);
    const country = user.payout?.country;
    if (!this.isConnectCountry(country)) {
      throw new BadRequestException(
        'Stripe payouts are not available for your country. Choose a payout method instead.',
      );
    }
    const stripe = this.stripe.stripe;
    let accountId = user.payout?.stripeAccountId;
    if (!accountId) {
      const platformCountry = (
        this.config.get<string>('STRIPE_PLATFORM_COUNTRY') ?? 'CA'
      ).toUpperCase();
      const domestic = country!.toUpperCase() === platformCountry;
      const account = await stripe.accounts.create(
        {
          type: 'express',
          country: country!,
          email: user.email,
          business_type: 'individual',
          capabilities: domestic
            ? {
                transfers: { requested: true },
                card_payments: { requested: true },
              }
            : { transfers: { requested: true } },
          // Cross-border connected accounts can only receive transfers.
          ...(domestic
            ? {}
            : { tos_acceptance: { service_agreement: 'recipient' } }),
          metadata: { userId: String(user._id) },
        },
        { idempotencyKey: `connect-account:${String(user._id)}` },
      );
      accountId = account.id;
      await this.userModel
        .updateOne(
          { _id: user._id },
          {
            $set: {
              'payout.stripeAccountId': accountId,
              'payout.stripePayoutsEnabled': false,
              'payout.stripeRequirementsDue': true,
              'payout.method': 'stripe_connect',
            },
          },
        )
        .exec();
    }
    const base = this.frontendUrl();
    const link = await stripe.accountLinks.create({
      account: accountId,
      type: 'account_onboarding',
      refresh_url: `${base}/app/traveler/payouts?stripe=refresh`,
      return_url: `${base}/app/traveler/payouts?stripe=return`,
    });
    return { url: link.url };
  }

  async createStripeDashboardLink(userId: string): Promise<{ url: string }> {
    const user = await this.mustGetUser(userId);
    const accountId = user.payout?.stripeAccountId;
    if (!accountId)
      throw new BadRequestException('Connect your Stripe account first');
    const link = await this.stripe.stripe.accounts.createLoginLink(accountId);
    return { url: link.url };
  }

  /** Webhook `account.updated`. */
  async handleStripeAccountUpdated(accountId: string): Promise<void> {
    const user = await this.userModel
      .findOne({ 'payout.stripeAccountId': accountId })
      .exec();
    if (!user) return;
    await this.syncStripeAccount(user);
  }

  // ---------------------------------------------------------------------------
  // Payouts
  // ---------------------------------------------------------------------------

  /** One payout per booking; a second call returns the existing one. */
  async createForBooking(
    booking: BookingDocument,
    amountCents: number,
    currency: string,
  ): Promise<PayoutDocument> {
    let payout: PayoutDocument;
    try {
      payout = await this.payoutModel.create({
        bookingId: booking._id,
        travelerId: booking.travelerId,
        amountCents,
        currency: currency.toUpperCase(),
        status: 'pending',
      });
    } catch (err: unknown) {
      if ((err as { code?: number }).code !== 11000) throw err;
      const existing = await this.payoutModel
        .findOne({ bookingId: booking._id })
        .exec();
      if (!existing) throw err;
      return existing;
    }
    return this.dispatch(payout._id, booking.stripeChargeId);
  }

  /**
   * Route a payout by the traveler's settings: Stripe transfer (automatic), manual queue
   * (admin pays), or on hold until the traveler finishes payout setup.
   */
  async dispatch(
    payoutId: Types.ObjectId | string,
    chargeId?: string,
  ): Promise<PayoutDocument> {
    const payout = await this.payoutModel.findById(payoutId).exec();
    if (!payout) throw new NotFoundException('Payout not found');
    if (payout.status === 'paid' || payout.status === 'processing')
      return payout;

    const traveler = await this.userModel.findById(payout.travelerId).exec();
    const settings = traveler?.payout;
    const method = settings?.method as PayoutMethod | undefined;

    const stripeReady =
      method === 'stripe_connect' &&
      !!settings?.stripeAccountId &&
      !!settings.stripePayoutsEnabled &&
      this.stripe.isConfigured();
    const manualReady =
      !!method &&
      method !== 'stripe_connect' &&
      MANUAL_PAYOUT_METHODS.includes(method) &&
      !!settings?.handle;

    if (!stripeReady && !manualReady) {
      if (payout.status !== 'on_hold') {
        payout.status = 'on_hold';
        payout.failureReason = 'Traveler has not finished payout setup';
        await payout.save();
        void this.notify(
          payout.travelerId,
          'payout_action_required',
          'Set up payouts to get paid',
          `You have ${this.fmt(payout)} waiting. Add your payout details to receive it.`,
          payout,
        );
      }
      return payout;
    }

    if (manualReady) {
      payout.status = 'pending';
      payout.method = method;
      payout.failureReason = undefined;
      await payout.save();
      return payout;
    }

    // Stripe Connect transfer: claim first so two dispatches cannot both transfer.
    const claimed = await this.payoutModel
      .findOneAndUpdate(
        {
          _id: payout._id,
          status: { $in: ['pending', 'on_hold', 'failed'] as PayoutStatus[] },
        },
        {
          $set: { status: 'processing', method: 'stripe_connect' },
          $inc: { attempts: 1 },
        },
        { new: true },
      )
      .exec();
    if (!claimed) return payout;

    try {
      const transfer = await this.stripe.stripe.transfers.create(
        {
          amount: claimed.amountCents,
          currency: claimed.currency.toLowerCase(),
          destination: settings.stripeAccountId as string,
          transfer_group: `booking_${String(claimed.bookingId)}`,
          ...(chargeId ? { source_transaction: chargeId } : {}),
          metadata: {
            bookingId: String(claimed.bookingId),
            payoutId: String(claimed._id),
          },
        },
        { idempotencyKey: `payout:${String(claimed._id)}:${claimed.attempts}` },
      );
      claimed.status = 'paid';
      claimed.stripeTransferId = transfer.id;
      claimed.paidAt = new Date();
      claimed.failureReason = undefined;
      await claimed.save();
      void this.notify(
        claimed.travelerId,
        'payout_sent',
        'Payout sent',
        `${this.fmt(claimed)} is on its way to your bank via Stripe.`,
        claimed,
      );
    } catch (err: unknown) {
      claimed.status = 'failed';
      claimed.failureReason =
        err instanceof Error ? err.message.slice(0, 500) : String(err);
      await claimed.save();
      this.logger.error(
        `Stripe transfer failed for payout ${String(claimed._id)}: ${claimed.failureReason}`,
      );
    }
    return claimed;
  }

  /** Admin recorded a manual payout (PayPal / Razorpay / Remitly / WiPay / bank). */
  async markPaid(
    adminId: string,
    payoutId: string,
    dto: { reference: string; method?: string },
  ): Promise<PayoutDocument> {
    if (!Types.ObjectId.isValid(payoutId))
      throw new NotFoundException('Payout not found');
    const payout = await this.payoutModel.findById(payoutId).exec();
    if (!payout) throw new NotFoundException('Payout not found');
    if (payout.status === 'paid')
      throw new BadRequestException('Payout is already paid');
    if (payout.status === 'processing') {
      throw new BadRequestException(
        'A Stripe transfer is in progress for this payout',
      );
    }
    const method = (dto.method ?? payout.method) as PayoutMethod | undefined;
    if (!method || !MANUAL_PAYOUT_METHODS.includes(method)) {
      throw new BadRequestException(
        `method must be one of: ${MANUAL_PAYOUT_METHODS.join(', ')}`,
      );
    }
    payout.status = 'paid';
    payout.method = method;
    payout.reference = dto.reference.trim();
    payout.paidAt = new Date();
    payout.paidBy = new Types.ObjectId(adminId);
    payout.failureReason = undefined;
    await payout.save();
    void this.notify(
      payout.travelerId,
      'payout_sent',
      'Payout sent',
      `${this.fmt(payout)} has been sent via ${method.replace('_', ' ')}.`,
      payout,
    );
    return payout;
  }

  async retry(payoutId: string): Promise<PayoutDocument> {
    if (!Types.ObjectId.isValid(payoutId))
      throw new NotFoundException('Payout not found');
    const payout = await this.payoutModel
      .findById(payoutId)
      .populate<{ bookingId: BookingDocument }>('bookingId', 'stripeChargeId')
      .exec();
    if (!payout) throw new NotFoundException('Payout not found');
    const chargeId = (
      payout.bookingId as unknown as { stripeChargeId?: string }
    )?.stripeChargeId;
    return this.dispatch(payout._id, chargeId);
  }

  /** Re-dispatch everything that was waiting on this traveler's payout setup. */
  async resumeOnHold(travelerId: Types.ObjectId | string): Promise<void> {
    const waiting = await this.payoutModel
      .find({
        travelerId: new Types.ObjectId(String(travelerId)),
        status: { $in: ['on_hold', 'failed'] },
      })
      .populate<{ bookingId: BookingDocument }>('bookingId', 'stripeChargeId')
      .exec();
    for (const p of waiting) {
      const chargeId = (p.bookingId as unknown as { stripeChargeId?: string })
        ?.stripeChargeId;
      await this.dispatch(p._id, chargeId).catch((e) =>
        this.logger.warn(`Resume payout ${String(p._id)} failed: ${String(e)}`),
      );
    }
  }

  async listMine(travelerId: string) {
    const rows = await this.payoutModel
      .find({ travelerId: new Types.ObjectId(travelerId) })
      .sort({ createdAt: -1 })
      .limit(200)
      .populate('bookingId', 'bookingRef status')
      .lean()
      .exec();
    return rows.map((p) => this.serialize(p));
  }

  async adminList(query: { status?: string; page?: number; limit?: number }) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
    const filter: Record<string, unknown> = {};
    if (query.status) filter.status = query.status;
    const [rows, total] = await Promise.all([
      this.payoutModel
        .find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .populate('bookingId', 'bookingRef status')
        .populate('travelerId', 'fullName email payout')
        .lean()
        .exec(),
      this.payoutModel.countDocuments(filter).exec(),
    ]);
    return {
      data: rows.map((p) => this.serialize(p, true)),
      total,
      page,
      limit,
    };
  }

  // ---------------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------------

  private serialize(
    p: Record<string, unknown> | PayoutDocument,
    includeTraveler = false,
  ) {
    const o = p as unknown as Payout & {
      _id: Types.ObjectId;
      createdAt?: Date;
      bookingId: unknown;
      travelerId: unknown;
    };
    const booking = o.bookingId as
      | { _id?: Types.ObjectId; bookingRef?: string; status?: string }
      | undefined;
    const traveler = o.travelerId as
      | {
          _id?: unknown;
          fullName?: string;
          email?: string;
          payout?: UserPayoutSettings;
        }
      | undefined;
    return {
      id: String(o._id),
      bookingId: booking?._id ? String(booking._id) : String(o.bookingId),
      bookingRef: booking?.bookingRef ?? null,
      amount: fromMinor(o.amountCents),
      currency: o.currency,
      status: o.status,
      method: o.method ?? null,
      reference: o.reference ?? null,
      failureReason: o.failureReason ?? null,
      paidAt: o.paidAt ?? null,
      createdAt: o.createdAt ?? null,
      ...(includeTraveler && traveler && typeof traveler === 'object'
        ? {
            traveler: {
              id: String(traveler._id),
              fullName: traveler.fullName ?? null,
              email: traveler.email ?? null,
              country: traveler.payout?.country ?? null,
              payoutMethod: traveler.payout?.method ?? null,
              payoutHandle: traveler.payout?.handle ?? null,
            },
          }
        : {}),
    };
  }

  private view(s?: UserPayoutSettings): PayoutSettingsView {
    const country = s?.country ?? null;
    const mode = !country
      ? null
      : this.isConnectCountry(country)
        ? 'stripe_connect'
        : 'manual';
    const stripe = {
      configured: this.stripe.isConfigured(),
      accountConnected: !!s?.stripeAccountId,
      payoutsEnabled: !!s?.stripePayoutsEnabled,
      requirementsDue: !!s?.stripeRequirementsDue,
    };
    const ready =
      mode === 'stripe_connect'
        ? stripe.accountConnected && stripe.payoutsEnabled
        : mode === 'manual'
          ? !!s?.method && !!s?.handle
          : false;
    return {
      country,
      mode,
      method: s?.method ?? null,
      handle: s?.handle ?? null,
      availableMethods: this.methodsFor(country),
      stripe,
      ready,
    };
  }

  private async syncStripeAccount(user: UserDocument): Promise<void> {
    const accountId = user.payout?.stripeAccountId;
    if (!accountId) return;
    const account = await this.stripe.stripe.accounts.retrieve(accountId);
    const enabled =
      !!account.payouts_enabled && account.capabilities?.transfers === 'active';
    const due = (account.requirements?.currently_due?.length ?? 0) > 0;
    const wasEnabled = !!user.payout?.stripePayoutsEnabled;
    await this.userModel
      .updateOne(
        { _id: user._id },
        {
          $set: {
            'payout.stripePayoutsEnabled': enabled,
            'payout.stripeRequirementsDue': due,
          },
        },
      )
      .exec();
    if (enabled && !wasEnabled) await this.resumeOnHold(user._id);
  }

  private async mustGetUser(userId: string): Promise<UserDocument> {
    if (!Types.ObjectId.isValid(userId))
      throw new NotFoundException('User not found');
    const user = await this.userModel.findById(userId).exec();
    if (!user) throw new NotFoundException('User not found');
    return user;
  }

  private frontendUrl(): string {
    return (
      this.config.get<string>('FRONTEND_URL') ?? 'http://localhost:5173'
    ).replace(/\/$/, '');
  }

  private fmt(p: { amountCents: number; currency: string }): string {
    try {
      return new Intl.NumberFormat('en', {
        style: 'currency',
        currency: p.currency,
      }).format(fromMinor(p.amountCents));
    } catch {
      return `${fromMinor(p.amountCents)} ${p.currency}`;
    }
  }

  private async notify(
    userId: Types.ObjectId,
    type: 'payout_sent' | 'payout_action_required',
    title: string,
    body: string,
    payout: PayoutDocument,
  ): Promise<void> {
    try {
      await this.notifications.createNotification({
        userId,
        type,
        title,
        body,
        metadata: {
          payoutId: String(payout._id),
          bookingId: String(payout.bookingId),
        },
      });
    } catch (err) {
      this.logger.warn(`Notification failed: ${String(err)}`);
    }
  }
}
