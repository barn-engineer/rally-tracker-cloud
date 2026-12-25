# Car registration with codes: the reference

A controller (RallyDash Controller 2.3.0 and later) becomes a car by entering a **registration code**. Customers
get codes from the account site (`ACCOUNTS.md`), inside the car's **set-up link** (`/api/setup/<code>`), which opens
the controller app with the code; you can also make one with `make-code.ps1`.

```
 account site (My cars › Register a car) ──invoke──▶ rallydash-registration ──▶ RallyRegistrations (codes, hashed)

 laptop ─▶ controller setup ─▶ controller ── POST https://account.rally-tracker.co.uk/api/car/register ──▶ rallydash-registration
           (types the code)    makes its own key,                                                      makes the thing, AWS IoT
                               sends code + CSR                                                        signs the certificate
```

Set up with `setup-accounts.ps1` (which runs `setup-registration.ps1`). The registration function can be run alone
with `setup-registration.ps1`; it then also has its own address (`.../register`), printed by the script.

## Issuing a code

Something holding AWS credentials allowed `lambda:InvokeFunction` on `rallydash-registration` invokes it directly
(there is no public address for this):

```json
{"action": "issue", "name": "Mini R56", "owner": "<Cognito sub of the account>", "created_by": "who asked"}
{"action": "issue", "vehicle_id": "veh-...", "owner": "...", "created_by": "..."}     a replacement controller
{"action": "revoke", "code": "ABCD-EFGH-JKMN"}
{"action": "revoke", "code_id": "...", "owner": "..."}                                 only that owner's code
{"action": "check", "code": "ABCD-EFGH-JKMN"}           can it still be used? (the set-up page); uses nothing up
```

`check` answers `{"ok": true, "vehicle_name": "...", "vehicle_id": "..." or null, "owner": "...", "expires": "..."}` or
`{"ok": false, "message": "..."}` (unknown, cancelled, used, expired).

Answer: `{"ok": true, "code": "S6KD-DP9M-VEPE", "code_id": "...", "expires": "2026-12-25T10:00:00Z", "vehicle_name": "Mini R56", ...}`
or `{"ok": false, "message": "..."}`. A code is single use, for 7 days. Only its SHA-256 hash is stored, so it can
be shown only when made; `code_id` (not secret) lists and cancels it afterwards.

## Registering (the controller)

`POST /api/car/register` (no sign-in):

```json
{"code": "S6KDDP9MVEPE", "csr": "-----BEGIN CERTIFICATE REQUEST-----...", "app": "RallyDash Controller", "version": "2.4.0"}
```

Answer: the certificate AWS IoT signed for the controller's own key, and the car's settings (`vehicle_name`,
`thing_name`, `client_id`, `topic`, `aws_host`, `certificate_pem`, `ca_pem`, `s3_bucket`, `cred_host`,
`role_alias`, `region`, `owner`). **No private key is ever sent**: the controller made it and keeps it.

Refusals (`ok: false`, with a `message` to show): 404 wrong code, 409 already used, 410 expired or cancelled,
400 a malformed request. If anything fails part-way, the code is freed again and nothing half-made is left behind.

## The cars

A registered car is the same as one from `new-vehicle.ps1`: an IoT thing `veh-<guid>`, the `rallydash-vehicle`
policy, the topic `RALLY/LOC/<thing>` (positions arrive through the existing rule, with `vehicle_id` = the thing
name), and a row in `RallyVehicles`: `vehicle_id`, `name`, `owner`, `team`, `created`, `registered`,
`registered_with: "code"`.

## Other systems

The Rally Tracker web app (or anything else) can issue codes the same way, given an AWS identity allowed only:

```json
{"Effect": "Allow", "Action": "lambda:InvokeFunction",
 "Resource": "arn:aws:lambda:eu-west-1:<account>:function:rallydash-registration"}
```
