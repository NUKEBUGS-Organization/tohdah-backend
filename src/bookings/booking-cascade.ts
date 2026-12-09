import { BadRequestException } from '@nestjs/common';
import { Types, type Model } from 'mongoose';
import type { BookingDocument, BookingStatus } from './schemas/booking.schema';

/** Bookings that have not been paid yet: safe to cancel without moving money. */
export const UNPAID_OPEN_STATUSES: BookingStatus[] = [
  'pending_acceptance',
  'countered',
  'confirmed',
];

/** Bookings holding the sender's money (or under dispute): must not be silently cancelled. */
export const FUNDED_STATUSES: BookingStatus[] = ['paid', 'in_transit', 'delivered', 'disputed'];

/**
 * Used when a trip or request is cancelled. Refuses if any linked booking is already
 * funded, otherwise cancels the unpaid open bookings and returns them so the caller
 * can revert the other side (request back to pending / trip match counter).
 */
export async function cancelLinkedUnpaidBookings(
  bookingModel: Model<BookingDocument>,
  link: Record<string, unknown>,
  actorUserId: string,
  reason: string,
): Promise<BookingDocument[]> {
  const funded = await bookingModel
    .exists({ ...link, status: { $in: FUNDED_STATUSES } })
    .exec();
  if (funded) {
    throw new BadRequestException(
      'This has a paid booking. Complete it, or raise a dispute so an admin can refund the sender, before cancelling.',
    );
  }

  const open = await bookingModel
    .find({ ...link, status: { $in: UNPAID_OPEN_STATUSES } })
    .exec();
  if (open.length === 0) return [];

  await bookingModel
    .updateMany(
      { _id: { $in: open.map((b) => b._id) } },
      {
        $set: {
          status: 'cancelled',
          cancelledBy: new Types.ObjectId(actorUserId),
          cancelledAt: new Date(),
          cancellationReason: reason,
        },
      },
    )
    .exec();
  return open;
}
