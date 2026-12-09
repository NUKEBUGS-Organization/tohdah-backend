import {
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  Length,
  MaxLength,
} from 'class-validator';
import { MANUAL_PAYOUT_METHODS } from '../schemas/payout.schema';

export class UpdatePayoutSettingsDto {
  /** ISO 3166-1 alpha-2 country where the traveler receives money, e.g. CA, IN. */
  @IsString()
  @Length(2, 2)
  country: string;

  /** Required outside Stripe Connect countries. */
  @IsOptional()
  @IsIn([...MANUAL_PAYOUT_METHODS])
  method?: string;

  /** Where to send a manual payout: PayPal email, UPI id, phone or account reference. */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  handle?: string;
}

export class MarkPayoutPaidDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  reference: string;

  @IsOptional()
  @IsIn([...MANUAL_PAYOUT_METHODS])
  method?: string;
}
