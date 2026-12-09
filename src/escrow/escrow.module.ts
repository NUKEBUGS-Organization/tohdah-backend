import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from '../auth/auth.module';
import { Booking, BookingSchema } from '../bookings/schemas/booking.schema';
import { NotificationsModule } from '../notifications/notifications.module';
import { User, UserSchema } from '../users/schemas/user.schema';
import { EscrowService } from './escrow.service';
import { PayoutsController } from './payouts.controller';
import { PayoutsService } from './payouts.service';
import { EscrowEntry, EscrowEntrySchema } from './schemas/escrow-entry.schema';
import { Payout, PayoutSchema } from './schemas/payout.schema';

/** Escrow ledger, release/refund, and traveler payouts. See ESCROW.md. */
@Module({
  imports: [
    ConfigModule,
    AuthModule,
    NotificationsModule,
    MongooseModule.forFeature([
      { name: Booking.name, schema: BookingSchema },
      { name: User.name, schema: UserSchema },
      { name: EscrowEntry.name, schema: EscrowEntrySchema },
      { name: Payout.name, schema: PayoutSchema },
    ]),
  ],
  controllers: [PayoutsController],
  providers: [EscrowService, PayoutsService],
  exports: [EscrowService, PayoutsService],
})
export class EscrowModule {}
