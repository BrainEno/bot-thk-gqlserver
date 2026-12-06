# Request-scoped GraphQL reference loaders

## Purpose and migration boundary

Legacy blog resolvers declared their own explicit author/tag/category
population chains and projections on each root query. Mongoose `populate()` can
already batch references for a root query, so this migration does not claim that
those old calls were necessarily issuing one query per card. The refactor puts
reference resolution behind shared, request-scoped field loaders instead. This
makes the work selection-driven, reuses cached results across sibling GraphQL
fields, centralizes safe projections, and removes category/author/tag reads
when those fields are not selected. GraphQL field names and return DTOs are
unchanged, and MongoDB reference fields are not rewritten.

The migrated fields currently cover blog-card author/tag references,
full-blog author/tag/category references, and `Comment.by` author references.
Comment author resolution applies to comment lists, cursor pages, replies, and
new-comment/reply mutation results; it batches selected author lookups across
sibling comments and avoids fetching authors when `by` is not selected. The
comment list still explicitly loads reply and blog references, and
`deleteComment` retains its author lookup for the ownership check. Conversation
participants and message sender fields remain separate migration slices because
they have distinct membership and authorization contracts.

## Runtime design

`createRequestLoaders` creates three independent DataLoader instances for users,
tags, and categories. HTTP GraphQL context and GraphQL-SSE context each create
a fresh loader set when a request/operation context is established. No loader is
stored in a module-level singleton, shared between users, or reused across SSE
operations.

The migrated resolver slice uses the user, tag, and category loaders. Each
batch query uses an explicit projection: users return only `_id`, `name`,
`username`, `photo`, and `profile`; tags and categories return `_id`, `name`, and
`slug`. Credentials and private account fields are not selected. The `User`
privacy field resolvers continue to fail closed on these partial user records;
account-private values are not accidentally reconstructed from loader results.

A batch result is re-associated with its key by normalized Mongo ObjectId, not
by the database result order. This matters because MongoDB `$in` result order is
not guaranteed. Duplicate keys in one operation are cached by DataLoader, and
missing records map to `null` at the matching key position. The card tags
resolver drops deleted/missing array references, matching Mongoose populate's
usual array behavior. An unavailable author continues to fail the non-null
`author` field rather than returning a structurally invalid card.

Each batch is capped at 500 ObjectIds. This is a query-boundary safeguard for
legacy array results that do not yet have a page-size limit; it also prevents a
single wide GraphQL selection from issuing an unbounded `$in` operation. The
limit is internal to database batching and does not truncate the GraphQL list:
DataLoader schedules additional batches for remaining keys, preserving the
original result order. Cursor endpoints remain the preferred API for callers
that need bounded top-level result sets.

References may be raw ObjectIds/strings or already-populated documents. The
field resolvers pass populated values through without issuing a second read;
raw refs are normalized and loaded. Malformed identifiers fail closed and do
not become broad or empty Mongo queries.

## Request lifecycle and cache rules

Loaders are request-scoped because their values may be sensitive or depend on
request-specific authorization. Do not move `createRequestLoaders()` to module
scope. Mutation handlers that change a user/tag/category during the same GraphQL
operation should clear and prime the matching loader key if a later field in
that operation is expected to observe the mutation. DataLoader supports this
with `clear(key)` and `prime(key, value)`; cache invalidation should remain
explicit at mutation boundaries.

The loader projection is a data-minimization control, not an authorization
substitute. `UserPrivacyResolvers` still protects private fields on the full
`User` GraphQL type. `PopulatedUser` remains a public allowlist DTO and does not
expose private fields in the first place.

## Query migration checklist

When moving another resolver path to DataLoader:

1. Confirm that the DTO field is a reference and establish its public/private
   projection before adding a batch repository method.
2. Create one request-local loader per reference type; never use a global cache.
3. Normalize ObjectId and populated-reference forms and restore database results
   to requested key order.
4. Keep the parent's reference field selected when removing `.populate()`.
5. Preserve list ordering, missing-reference behavior, nullability, and
   authorization semantics.
6. Add deterministic tests for duplicate keys, missing records, out-of-order
   repository results, populated passthrough, rejected batches, cache isolation,
   and actual GraphQL execution across sibling parents.
7. Add a Mongo-backed integration test for projection and real model behavior;
   the test must use an isolated database and skip explicitly if no
   `MONGODB_URI` is configured.
8. Update `src/schemas/schema.graphql` if and only if the runtime GraphQL
   contract changes, then run the full test/typecheck/lint/build gate.

## Validation and limitations

`test/requestLoaders.spec.ts` verifies batching and GraphQL execution with
controlled repositories. Cases include unordered database results, duplicate
keys, cache misses, batch failures and retries, mutation-time cache priming,
invalid refs, batch-size boundaries, per-request cache isolation, and populated
reference passthrough. GraphQL execution asserts that authors/tags/categories
are fetched once for sibling blog results rather than once per blog, and that
comment authors are batched across sibling comments only when selected.
`test/requestLoadersMongo.integration.spec.ts` checks actual model projections
and real GraphQL field execution against MongoDB, including that account email,
password hash, and salt are not selected. The privacy Mongo integration test
also exercises nested comment-author resolution through request loaders. CI
provides a MongoDB service URI;
local execution without `MONGODB_URI` skips that integration case and does not
claim a live database check.

DataLoader batches calls within one event-loop turn. For a selected batch of
blog cards, the intended pattern is one author query and one tag query per
loader batch rather than one of each per card; unselected relationships issue no
query. If a relation list exceeds 500 unique keys, the database round trips grow
by one per 500-key chunk, while the GraphQL response still retains the full
reference order. This is batching behavior, not a promise about wall-clock
latency or MongoDB query-plan performance.

It does not remove the need for appropriate MongoDB indexes, bound result sizes,
cursor pagination, or query complexity limits. This change removes per-card
author/tag/category population from the migrated paths; it does not claim that
every backend relationship or every remaining Mongoose populate call has been
removed. Production query metrics should compare database operations per
response before extending the pattern to comments, participants, or messages.
