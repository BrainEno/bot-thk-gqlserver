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
full-blog author/tag/category references, the entity-backed comment references
`Comment.by`, `Comment.atBlog`, `Comment.replyTo`, and `Comment.replies`,
`Message.sender`, and entity-backed conversation fields
(`Conversation.participants`, `Conversation.messages`,
`Conversation.latestMessage`, `Participant.user`, and `Participant.conversation`).
Conversation list queries now return stored refs and resolve the selected edges
with request-local participant/message/user loaders; participant and message
ordering follows the stored reference arrays. Message sender resolution applies
to message lists/pages and nested message objects, including messages returned in
conversation events. Comment entity relations use loaders for `blogComments`
and new-comment/reply mutation results. All these fields load only when selected.
Conversation and comment cursor queries still return dedicated page DTOs and keep
their separate resolution paths. `deleteComment` now checks the stored author
reference directly rather than populating a User; it still enforces ownership.
`sendMessage` retains the conversation/participant population needed to build
its update event, while nested message senders resolve through the loader.

## Runtime design

`createRequestLoaders` creates independent DataLoader instances for blogs,
comments, users, tags, categories, conversations, messages, and participants.
HTTP GraphQL context
and GraphQL-SSE context each create a fresh loader set when a request/operation
context is established. No loader is stored in a module-level singleton, shared
between users, or reused across SSE operations.

Each batch query uses an explicit projection. Blogs return `_id` and `title` to
match the prior comment-to-blog populate contract; comments return their scalar
fields and reference IDs needed for nested comment selections. Users return only
`_id`, `name`, `username`, `photo`, and `profile`; tags/categories return `_id`,
`name`, and `slug`; conversations, messages, and participants return only the
fields needed by their GraphQL entity contracts. Credentials and private account
fields are not selected. The `User` privacy field resolvers continue to fail closed on
partial user records; account-private values are not reconstructed from loader
results.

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
scope. Mutation handlers that change a user/tag/category/conversation/message/
participant during the same GraphQL operation should clear and prime the matching
loader key if a later field in that operation is expected to observe the change.
DataLoader supports this with `clear(key)` and `prime(key, value)`; cache
invalidation should remain explicit at mutation boundaries.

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
reference passthrough. GraphQL execution asserts that author/tag/category,
participant, message, and user lookups batch across sibling objects only when
selected; conversation and comment relation tests cover key order, missing
refs, cache isolation, retries, chunk limits, and populated passthrough.
`test/commentReferenceLoadersMongo.integration.spec.ts` executes a real GraphQL
`blogComments` query against comment, blog, and user documents in MongoDB. The
other Mongo integration test exercises conversation participants/messages and
nested users while checking that private account fields are not selected. The
privacy Mongo integration test also exercises nested comment-author resolution.
CI
provides a MongoDB service URI;
local execution without `MONGODB_URI` skips that integration case and does not
claim a live database check.

DataLoader batches calls within one event-loop turn. For selected blog cards,
comments, participants, or messages, each unique reference is loaded once per
request batch rather than once per parent object; user/tag/category/participant/
message batches remain independent. Unselected relationships issue no query. If
a relation list exceeds 500 unique keys, database round trips grow by one per
500-key chunk while GraphQL retains the full reference order. This is batching
behavior, not a promise about wall-clock latency or MongoDB query-plan
performance.

It does not remove the need for appropriate MongoDB indexes, bound result sizes,
cursor pagination, or query complexity limits. This migration removes selected
comment entity reply/article population and conversation-list
participant/message population alongside the earlier blog/comment-author and
message-sender paths; it does not claim that every backend relationship or every
remaining Mongoose populate call has been removed. Cursor-page DTOs still use
their separate projection and resolution paths. Production query metrics should
compare database operations per response before extending the pattern further.
