# Partner Sandbox API

These endpoints are isolated synthetic test endpoints. They do not create payment sessions, select wallets, change balances, write ledger entries, or initiate bank/blockchain transfers.

## Create a separate test key

An authenticated Owner sends:

`POST /api/owner/sandbox/partners`

JSON body:

```json
{"name":"Partner site name","ownerTotpCode":"123456"}
```

The response contains `apiKey` once. When Owner action verification is enabled, include the current six-digit `ownerTotpCode`. Store the API key only on the partner site's server. Never expose it in browser JavaScript. Each partner receives a distinct key. Revoke it with:

`POST /api/owner/sandbox/partners/{id}/revoke` with JSON body `{"ownerTotpCode":"123456"}` when Owner action verification is enabled.

List test partners:

`GET /api/owner/sandbox/partners`

## Test endpoints

Send `Authorization: Bearer ecpay_test_...` on each request.

- `POST /api/partner/sandbox/v1/deposits`
- `POST /api/partner/sandbox/v1/withdrawals`
- `GET /api/partner/sandbox/v1/transactions/{reference}`

Create body:

```json
{"reference":"ORDER-1001","amount":250,"currency":"TRY"}
```

A successful create returns HTTP 201 and `status: "pending"`. Status lookup is scoped to the key's partner. Duplicate references for the same partner return HTTP 409.

All records are marked `isSynthetic: true` and stored separately under `partner-sandbox-state`. No endpoint to approve or settle transactions is exposed; this sandbox only tests partner request submission and status polling.
