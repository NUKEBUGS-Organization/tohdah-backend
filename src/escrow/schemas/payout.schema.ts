import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export const PAYOUT_STATUSES = [
  'on_hold',
  'pending',
  'processing',
  'paid',
  'failed',
] as const;
export type PayoutStatus = (typeof PAYOUT_STATUSES)[number];

/** How a traveler is paid. `stripe_connect` is automatic; the rest go through the admin queue. */
export const PAYOUT_METHODS = [
  'stripe_connect',
  'paypal',
  'razorpay',
  'remitly',
  'wipay',
  'bank_transfer',
] as const;
export type PayoutMethod = (typeof PAYOUT_METHODS)[number];
export const MANUAL_PAYOUT_METHODS: readonly PayoutMethod[] =
  PAYOUT_METHODS.filter((m) => m !== 'stripe_connect');

export type PayoutDocument = HydratedDocument<Payout>;

/** What the platform owes a traveler for one released booking. */
@Schema({ timestamps: true })
export class Payout {
  @Prop({ type: Types.ObjectId, ref: 'Booking', required: true, unique: true })
  bookingId: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  travelerId: Types.ObjectId;

  @Prop({ type: Number, required: true, min: 0 })
  amountCents: number;

  @Prop({ type: String, required: true, uppercase: true, trim: true })
  currency: string;

  @Prop({
    type: String,
    enum: PAYOUT_STATUSES,
    default: 'pending',
    index: true,
  })
  status: PayoutStatus;

  /** Method used (or to be used); unset while on hold. */
  @Prop({ type: String, enum: PAYOUT_METHODS, required: false })
  method?: PayoutMethod;

  @Prop({ required: false, trim: true })
  stripeTransferId?: string;

  /** Manual payouts: transaction reference recorded by the admin. */
  @Prop({ required: false, trim: true })
  reference?: string;

  @Prop({ type: Types.ObjectId, ref: 'User', required: false })
  paidBy?: Types.ObjectId;

  @Prop({ type: Date, required: false })
  paidAt?: Date;

  @Prop({ required: false, trim: true })
  failureReason?: string;

  @Prop({ type: Number, default: 0 })
  attempts: number;
}

export const PayoutSchema = SchemaFactory.createForClass(Payout);
PayoutSchema.index({ status: 1, createdAt: -1 });
