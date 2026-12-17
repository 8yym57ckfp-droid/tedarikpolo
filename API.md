# SafePays v252 API

## Portal sign-in and separation
- Member accounts and member sign-in were removed in V255. Partners use API keys (see Partner payment API below).
- The Owner signs in at `/owner/login.html` using `ADMIN_EMAIL`, `ADMIN_PASSWORD`, and `ADMIN_TOTP_SECRET`.
- The Admin team signs in at `/admin/login.html` using the separate `TEAM_ADMIN_EMAIL`, `TEAM_ADMIN_PASSWORD`, and `TEAM_ADMIN_TOTP_SECRET` values.
- Owner and Admin use separate HTTP-only session cookies. `/api/owner/me` and `/api/admin/me` verify only their matching portal session. An authenticated Admin is redirected away from every `/owner/*.html` route, including `/owner/login.html`; Owner sessions are likewise redirected away from `/admin/*.html` routes.
- Both management roles can use day-to-day transaction operations. Content, maintenance, member security, wallet-address changes, and rate changes require the Owner session. Admin credentials must differ from Owner credentials.

## Owner member operations
- `GET /api/owner/user-center?q=...` — search production members for the Owner panel.
- `GET /api/owner/user/:id/security` and `POST /api/owner/user/:id/security` — read or update account security; supported actions include `suspend`, `restore`, `deposit`, `deposit_restore`, `withdrawal`, and `withdrawal_restore`.
- `POST /api/owner/user/:id/account` — update a member email and optionally set a new password. Passwords are stored as hashes, duplicate email addresses are rejected, and a credential update closes the member's active sessions. Synthetic and test accounts cannot be changed through this endpoint.

## Ledger
- Member ledger (`GET /api/ledger`) was removed in V255. Owner/admin ledger below remains.
- `GET /api/admin/ledger?userId=USR-10001` — admin ledger sorgusu.

Ledger kayıtları: `balanceBefore`, `balanceAfter`, `direction`, `amount`, `reason`, `transactionId`, `createdAt`.

## Partner payment API

Owner API Integrations page creates one live API key per partner. Keep the key on the partner's server; never put it in browser JavaScript. Every payment session uses a unique partner reference, customer first and last name, and an amount within the integration's configured minimum/maximum. TRY integrations use a bank wallet; USDT integrations use the configured TRC20 or ERC20 network.

### Create a payment session

`POST /api/partner/v1/payment-sessions`

Headers: `Authorization: Bearer sp_live_…`, `Content-Type: application/json`

```json
{
  "reference": "ORDER-123",
  "firstName": "Ada",
  "lastName": "Yilmaz",
  "amount": 2500
}
```

`amount` is optional and only pre-fills the customer form. Success response includes `checkoutUrl` and `expiresAt`. Redirect the customer to the returned checkout URL. The customer selects an amount between the configured minimum and maximum; the page then posts `{"amount":2500}` to `POST /api/partner/v1/checkout/{session-token}/amount`. This call is authorized by the unguessable checkout token. SafePays assigns an eligible wallet and reserves the team's capacity/collateral at that point. If no eligible team can safely accept the amount, the API returns HTTP 409 without assigning the request or exceeding collateral.

### Check payment status

`GET /api/partner/v1/payment-sessions/ORDER-123` with the same Bearer key returns `created`, `pending`, `approved`, `rejected`, or `expired`. `created` means the customer has not submitted a payment yet. A partner reference may only be used once. Save the checkout URL when the creation call succeeds; a duplicate reference returns HTTP 409.

For crypto, the customer submits a transaction hash from the checkout page; SafePays verifies the transfer against the assigned wallet before Owner approval. For bank transfer, the customer can notify SafePays from checkout; the Owner must verify the incoming transfer against the bank account before approval. No card processing or automatic payout is performed. Webhook URLs are stored for future use but this version does not send webhooks; partners should poll the status endpoint.
