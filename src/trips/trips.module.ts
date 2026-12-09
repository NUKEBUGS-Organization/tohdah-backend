import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from '../auth/auth.module';
import { Trip, TripSchema } from './schemas/trip.schema';
import { Booking, BookingSchema } from '../bookings/schemas/booking.schema';
import { Request, RequestSchema } from '../requests/schemas/request.schema';
import { TripsService } from './trips.service';
import { TripsController } from './trips.controller';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Trip.name, schema: TripSchema },
      { name: Booking.name, schema: BookingSchema },
      { name: Request.name, schema: RequestSchema },
    ]),
    AuthModule,
  ],
  controllers: [TripsController],
  providers: [TripsService],
  exports: [TripsService, MongooseModule],
})
export class TripsModule {}
