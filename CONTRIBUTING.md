# Contributing

Thanks for looking. This is a small, opinionated app; the fastest way to
get a change merged is to keep its three core rules intact:

1. **Three percentage systems never mix.** Blue Today, green Habits and
   amber Deadlines read disjoint slices of the store. A change that lets
   one leak into another will not be merged.
2. **Dates are local-calendar `YYYY-MM-DD` keys**, built from local
   getters — never `toISOString().slice(0, 10)`. "Today" must be correct
   at 2 AM in UTC+6.
3. **No data loss paths.** Deletes are tombstones, imports are validated,
   empty stores never overwrite non-empty ones, and sync changes ship
   with a merge test.

## Setup

```bash
cd packaging
npm ci
npm run build:web     # bundle every shell runs
npm run typecheck     # strict TypeScript
npm test    # Drive merge proof tests
```

Node 22+. Android local builds need JDK 21 + the Android SDK; Windows
builds need Rust stable on Windows. See `packaging/README.md`.

## Pull requests

- One logical change per PR; describe what and why.
- CI (typecheck + merge tests) must be green.
- Sync/merge changes: add a case to `packaging/tests/merge.test.ts`.
- UI changes: keep it calm — borderless rows, soft pills, no loud red,
  44px touch targets, dark mode checked.
- Never commit secrets, keystores, `app.db`, or personal data. OAuth
  client IDs belong in each user's Settings, not in code.

## Issues

Bug reports with steps to reproduce, platform (web/APK/EXE) and what you
expected vs. saw are gold. Feature ideas: explain the problem first,
then the proposed shape.
