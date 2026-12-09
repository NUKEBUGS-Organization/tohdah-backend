import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export const ESCROW_ENTRY_TYPES = [
  'charge',
  'refund',
  'commission',
  'release',
] as const;
export type EscrowEntryType = (typeof ESCROW_ENTRY_TYPES)[number];

export type EscrowEntryDocument = HydratedDocument<EscrowEntry>;

/**
 * Append-only money ledger per booking (amounts in minor units).
 * `charge` = captured from sender, `refund` = returned to sender,
 * `commission` = platform fee kept, `release` = owed to traveler.
 */
@Schema({
  timestamps: { createdAt: true, updatedAt: false },
  collection: 'escrow_entries',
})
export class EscrowEntry {
  @Prop({ type: Types.ObjectId, ref: 'Booking', required: true, index: true })
  bookingId: Types.ObjectId;

  @Prop({ type: String, enum: ESCROW_ENTRY_TYPES, required: true })
  type: EscrowEntryType;

  @Prop({ type: Number, required: true, min: 0 })
  amountCents: number;

  @Prop({ type: String, required: true, uppercase: true, trim: true })
  currency: string;

  /** Stripe object id (pi_/ch_/re_/tr_) when the movement went through Stripe. */
  @Prop({ required: false, trim: true })
  externalRef?: string;

  @Prop({ required: false, trim: true })
  note?: string;

  /** Prevents recording the same movement twice (e.g. webhook + client confirm). */
  @Prop({ required: true, unique: true, trim: true })
  idempotencyKey: string;
}

export const EscrowEntrySchema = SchemaFactory.createForClass(EscrowEntry);
