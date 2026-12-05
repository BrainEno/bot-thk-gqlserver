# GraphQL user-field privacy contract

This document records the privacy boundary for the `User` GraphQL object. It is
intended to be read alongside the resolver implementation and tests, rather than
as a replacement for them.

## Compatibility objective

Existing GraphQL field names and resolver return shapes remain in the schema so
clients do not fail validation just because a nested user object was selected.
The eight fields listed below have nullable GraphQL types. A caller without
access receives `null` for a protected field; public profile fields continue to
resolve normally. This preserves operation compatibility while preventing
incidental account data from being exposed through nested selections.

The change is deliberately at the field-resolver boundary. It does not rename
fields, change persisted MongoDB properties, rewrite relationship documents,
or remove the fields from authenticated account operations. Nullable fields are
necessary because GraphQL cannot return a redacted value for a non-null field
without propagating null to its containing object.

## Protected field inventory

`src/services/userFieldAccess.ts` is the canonical list:

- `email`
- `role`
- `commented`
- `likedBlogs`
- `followings`
- `followers`
- `followingIds`
- `followerIds`

The relationship arrays and identifier arrays are private together. Protecting
only the IDs while leaving populated relationships queryable (or vice versa)
would provide alternate routes to the same social graph. `role` is protected
because returning authorization metadata on another user's public profile is
not required for ordinary profile display.

## Access decision

A private value is returned only when both identities can be normalized and one
of these statements is true:

1. The viewer's account ID is equal to the account object's ID.
2. The authenticated viewer has the exact administrator role value `"1"`.

Identity comparison uses the existing normalization helper so a MongoDB
ObjectId and the string form carried in a verified token compare consistently.
A missing, empty, malformed, or otherwise unusable viewer ID denies access,
even if a role value claims administrator status. Display names and usernames
are never identity credentials. Every other case resolves to `null`.

The authorization source is the authenticated request context, not a GraphQL
argument, input object, or client-supplied target identity. Resolver methods are
kept thin: they delegate the decision to the shared policy and return the
existing source value only after authorization succeeds.

## Why protection is on `User` fields

A `User` object can be reached through many resolver paths: account queries,
blog authors, comment authors, message senders, conversation participants, and
relationship fields. Securing only one root query leaves nested paths open.
Field resolvers establish the same decision at every object boundary without
requiring each parent resolver to know every child selection a client may make.

Public response DTOs remain explicit allowlists. They should not gain private
fields merely because those fields exist on the persistence-backed `User`
entity. The schema contract tests guard both the protected field inventory and
the existing DTO allowlists.

## Change checklist

When adding a field to the GraphQL `User` entity:

1. Decide explicitly whether it is public or account-private; do not infer this
   from whether a field happens to be present on a MongoDB document.
2. For a private field, add it to `USER_PRIVATE_FIELDS`, make the GraphQL field
   nullable, and implement an explicit `UserPrivacyResolvers` field resolver.
3. Add owner, administrator, unrelated-user, and anonymous assertions where
   they make sense for the value's type. Include at least one nested GraphQL
   execution test so root-independent behavior stays covered.
4. Confirm public response DTOs remain allowlisted and persistence declarations
   are unchanged unless a separate migration explicitly requires otherwise.
5. Run `yarn typecheck`, `yarn lint`, `yarn test`, `yarn build`, and
   `git diff --check` before proposing the change.

A private field must not rely on GraphQL's default property resolver. An absent
resolver is a fail-open configuration risk if a future field becomes selectable
on a persistence-backed user object.

## Operational notes

Redaction is represented as GraphQL `null`, not as an error. This avoids
breaking an otherwise useful public profile query and avoids telling anonymous
callers which private properties exist in a stored account. Errors from an
underlying resolver continue to follow the API's normal error handling; the
privacy policy itself does not log account values or identifiers.

The Mongo-backed integration test is opt-in through `MONGODB_URI`. When that
variable is absent, deterministic policy, resolver, schema, and in-memory
GraphQL tests still run, but they do not substitute for a live MongoDB check.
A deployment or CI job intended to verify database population behavior should
provide a dedicated test database URI and ensure the test database is isolated.

This policy is not a replacement for authorization on mutations or account
management operations. Each mutation must continue to validate its own
permissions before changing persisted state. It also does not authorize
arbitrary administrators to access private data outside the GraphQL API.
