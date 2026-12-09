# Escrow & payouts

Tohdah holds the sender's payment until the delivery is confirmed, then pays the traveler.

## Money flow

```
Sender pays (Stripe PaymentIntent, platform account)
        │  payment_intent.succeeded
        ▼
  escrow: HELD ───── dispute raised ─────► FROZEN ──► admin resolves
        │                                              │ refund_requester → REFUNDED
        │ traveler submits proof of delivery           │ partial_refund   → PARTIALLY_REFUNDED + release rest
        │ (auto-release timer starts)                   │ release_traveler / no_action → release
        ▼
  sender confirms delivery  ── or ── timer expires (ESCROW_AUTO_RELEASE_HOURS)
        ▼
  RELEASED: platform keeps commission, a Payout is created for the traveler
        ▼
  Payout by the traveler's region
    • Stripe Connect (CA, US, UK, EEA…): automatic transfer to their Express account
    • Everywhere else (e.g. India): manual queue — admin pays via PayPal / Razorpay /
      Remitly / WiPay / bank and records the reference. Later these can be automated
      by adding a provider in `PayoutsService.dispatch`.
```

## Data

| Where | Field | Meaning |
|---|---|---|
| `bookings` | `escrowStatus` | `none` · `held` · `frozen` · `released` · `refunded` · `partially_refunded` |
| | `escrowAmountCents`, `stripeChargeId` | what was captured, and the charge transfers are funded from |
| | `autoReleaseAt`, `escrowReleasedAt` | auto-release deadline / when released |
| `escrow_entries` | append-only ledger | `charge`, `refund`, `commission`, `release` rows (cents) |
| `payouts` | one per booking (unique) | `pending` · `processing` · `paid` · `failed` · `on_hold` (no payout method yet) |
| `users.payout` | payout settings | `country`, `method` (`stripe_connect` or a manual method), Stripe account id/status, manual handle |

All new amounts are stored in **minor units (cents/paise)** to avoid float rounding.

## API

| Method | Path | Who |
|---|---|---|
| GET | `/payouts/settings` | traveler: payout setup + Stripe status |
| PATCH | `/payouts/settings` | traveler: country + manual method/handle |
| POST | `/payouts/stripe/onboard` | traveler: returns Stripe onboarding URL |
| POST | `/payouts/stripe/dashboard` | traveler: Stripe Express dashboard link |
| GET | `/payouts/my` | traveler: payout history |
| GET | `/bookings/:id/escrow` | booking party: escrow status + ledger |
| GET | `/admin/payouts` | admin: payout queue (filter by status) |
| POST | `/admin/payouts/:id/mark-paid` | admin: record manual payout reference |
| POST | `/admin/payouts/:id/retry` | admin: retry a failed / on-hold payout |
| GET | `/admin/escrow/summary` | admin: totals held / released / refunded |

Webhooks handled at `POST /payments/webhook`: `payment_intent.succeeded`,
`payment_intent.payment_failed`, `account.updated`, `charge.dispute.created`.

## Config

```
STRIPE_SECRET_KEY / STRIPE_WEBHOOK_SECRET / STRIPE_CURRENCY   (existing)
ESCROW_AUTO_RELEASE_HOURS=72        # after proof of delivery
ESCROW_SWEEP_INTERVAL_MS=300000     # how often auto-release runs
STRIPE_CONNECT_COUNTRIES=CA,US,GB   # payout via Stripe Connect; others use the manual queue
```

Local webhook testing: `stripe listen --forward-to localhost:3000/api/v1/payments/webhook`.
