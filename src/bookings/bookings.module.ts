import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from '../auth/auth.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { RequestsModule } from '../requests/requests.module';
import { TripsModule } from '../trips/trips.module';
import { GatewayModule } from '../gateway/gateway.module';
import { EscrowModule } from '../escrow/escrow.module';
import { EscrowReleaseScheduler } from './escrow-release.scheduler';
import { Booking, BookingSchema } from './schemas/booking.schema';
import { BookingsService } from './bookings.service';
import { BookingsController } from './bookings.controller';

@Module({
  imports: [
    MongooseModule.forFeature([{ name: Booking.name, schema: BookingSchema }]),
    AuthModule,
    NotificationsModule,
    TripsModule,
    RequestsModule,
    GatewayModule,
    EscrowModule,
  ],
  controllers: [BookingsController],
  providers: [BookingsService, EscrowReleaseScheduler],
  exports: [BookingsService, MongooseModule],
})
export class BookingsModule {}
