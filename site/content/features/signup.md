---

title: Self-service sign-up
summary: A person makes an organisation of their own and becomes its first admin. Optional, and off unless the platform turns it on.
---

[[shot signup]]

A platform can let people make a tenant of their own. The person signs in through the platform's sign-in, chooses a name and an address, and becomes the first admin of the new organisation. The form suggests an address from the name and checks it as it is typed.

## Three modes

| Mode       | What happens                                                                                                                              |
| :--------- | :---------------------------------------------------------------------------------------------------------------------------------------- |
| `open`     | The tenant is made at once and is active                                                                                                  |
| `approval` | The tenant is made and waits. It answers "waiting for approval" until a platform admin approves or rejects it. Waiting sign-ups expire    |
| `invite`   | The person must give a valid invitation code. Codes are held in an environment variable, compared in constant time, and can be single use |

## What stops abuse

- Every sign-up route needs a signed-in person with a verified email address.
- A forged request is refused: the write needs a token tied to the person, must be JSON, and one from another site is refused.
- Limits per minute on the address check, the sign-up and the sign-in, per client address and per person.
- Quotas on tenants in all and per person, counted after aliases are made alike. The check and the creation are one step.
- Reserved words, such as `www`, `admin`, `api` and `platform`, cannot be used as an address.
- The address check says only "available or not". It does not reveal that an address is taken or reserved.

Behind a proxy, set the number of trusted proxy hops, or every visitor shares one set of limits. The server notices when this looks wrong and says so.

No email is needed to verify anyone. Where a platform admin sets up Resend, the person is told by a short fixed message that their request was received, approved, rejected or expired ([email](doc:email)); otherwise nothing is sent. A tenant made this way is not connected to anything: its first admin does that in the app. See [choose your backends](/features/backends/).

Read more in [self-service sign-up](doc:multi-tenancy#self-service-sign-up).
