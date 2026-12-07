import { logFailure } from '../services/LogService'
import {
    Arg,
    Ctx,
    FieldResolver,
    Int,
    Mutation,
    Query,
    Resolver,
    Root,
} from 'type-graphql'
import { TContext } from '../types'
import { publishEvent, Topic } from '../topic'
import { ApolloError, AuthenticationError } from '../errors/graphqlErrors'
import {
    buildCursorPage,
    buildCursorConstraint,
    combineCursorConstraint,
    normalizePageSize,
} from '../services/cursorPagination'
import {
    CommentCursorPage,
    CommentReplyCursorPage,
} from '../dtos/paginatedResults'
import { BlogModel } from '../models'
import { Blog } from '../entities/blog'
import { Comment, CommentModel } from '../entities/comment'
import { User } from '../entities/user'
import { resolveReference, resolveReferenceList, sourceField } from '../services/resolveReferences'
import { toObjectId } from '../utils/toObjectId'
import {
    MAX_LEGACY_COMMENT_PAGE_SIZE,
    normalizeCommentText,
} from '../services/contentPolicy'
import { UserInputError } from '../errors/graphqlErrors'
import { performAuditedDeletion } from '../services/deletionAudit'

@Resolver(() => Comment)
export default class CommentResolvers {
    @FieldResolver(() => User)
    async by(
        @Root() comment: Comment,
        @Ctx() { loaders }: TContext
    ): Promise<User> {
        // TypeGraphQL copies Mongoose documents into the target class; sourceField
        // handles both the class property and the original `_doc` backing value.
        const author = await resolveReference(sourceField(comment, 'by'), loaders.users)
        if (!author) throw new Error('Comment author reference is unavailable')
        return author as User
    }

    @FieldResolver(() => Blog, { nullable: true })
    atBlog(
        @Root() comment: Comment,
        @Ctx() { loaders }: TContext
    ): Promise<Blog | null> {
        return resolveReference(sourceField(comment, 'atBlog'), loaders.blogs)
    }

    @FieldResolver(() => Comment, { nullable: true })
    replyTo(
        @Root() comment: Comment,
        @Ctx() { loaders }: TContext
    ): Promise<Comment | null> {
        return resolveReference(sourceField(comment, 'replyTo'), loaders.comments)
    }

    @FieldResolver(() => [Comment])
    replies(
        @Root() comment: Comment,
        @Ctx() { loaders }: TContext
    ): Promise<Comment[]> {
        const references = sourceField(comment, 'replies') as unknown[] | undefined
        return resolveReferenceList(
            references?.slice(0, MAX_LEGACY_COMMENT_PAGE_SIZE),
            loaders.comments
        )
    }

    @Query(() => [Comment])
    async blogComments(@Arg('blogId') blogId: string) {
        try {
            const comments = await CommentModel.find({
                atBlog: blogId,
                $or: [{ replyTo: { $exists: false } }, { replyTo: null }],
            })
                .select('_id content by atBlog replyTo replies createdAt updatedAt')
                .sort({ createdAt: 1, _id: 1 })
                .limit(MAX_LEGACY_COMMENT_PAGE_SIZE)
                .exec()
            if (comments) return comments
            return []
        } catch (error) {
            logFailure('resolver.comment.operation.failed', error)
            return []
        }
    }

    @Query(() => CommentCursorPage)
    async blogCommentsPage(
        @Arg('blogId') blogId: string,
        @Arg('first', () => Int, { nullable: true }) first?: number,
        @Arg('after', { nullable: true }) after?: string
    ): Promise<CommentCursorPage> {
        const pageSize = normalizePageSize(first)
        const cursorFilter = buildCursorConstraint(after, 'asc')
        const baseFilter = {
            atBlog: blogId,
            $or: [{ replyTo: { $exists: false } }, { replyTo: null }],
        }
        const filter = combineCursorConstraint(baseFilter, cursorFilter)

        try {
            const records = await CommentModel.find(filter)
                .select('_id content by createdAt updatedAt')
                .sort({ createdAt: 1, _id: 1 })
                .limit(pageSize + 1)
                .exec()

            return buildCursorPage(records, pageSize, 'createdAt', after) as unknown as CommentCursorPage
        } catch (error) {
            logFailure('resolver.comment.page.failed', error)
            throw new ApolloError('Unable to load comment page')
        }
    }

    @Query(() => CommentReplyCursorPage)
    async commentRepliesPage(
        @Arg('commentId') commentId: string,
        @Arg('first', () => Int, { nullable: true }) first?: number,
        @Arg('after', { nullable: true }) after?: string
    ): Promise<CommentReplyCursorPage> {
        const pageSize = normalizePageSize(first)
        const cursorFilter = buildCursorConstraint(after, 'asc')
        const filter = combineCursorConstraint({ replyTo: commentId }, cursorFilter)

        try {
            const records = await CommentModel.find(filter)
                .select('_id content by createdAt updatedAt')
                .sort({ createdAt: 1, _id: 1 })
                .limit(pageSize + 1)
                .exec()

            return buildCursorPage(records, pageSize, 'createdAt', after) as unknown as CommentReplyCursorPage
        } catch (error) {
            logFailure('resolver.comment.replies_page.failed', error)
            throw new ApolloError('Unable to load comment replies')
        }
    }

    @Mutation(() => Comment)
    async newComment(
        @Ctx() { user }: TContext,
        @Arg('content') content: string,
        @Arg('blogId') blogId: string
    ) {
        if (!user) {
            throw new AuthenticationError('Not authorized')
        }
        const normalizedContent = normalizeCommentText(content)

        const blogToUpdate = await BlogModel.findOne({ _id: blogId })

        if (!blogToUpdate) throw new Error('Blog not exisit')

        const comment = await new CommentModel({
            content: normalizedContent,
            atBlog: blogId,
            by: user._id,
            createdAt: new Date(),
        }).save()

        await BlogModel.updateOne(
            { _id: blogToUpdate._id },
            { $addToSet: { comments: comment._id } }
        )

        await publishEvent(Topic.NewComment, {
            commentedAt: blogId,
            commentedBy: user._id.toString(),
            dateTime: comment.createdAt.toString(),
        })

        return comment
    }

    @Mutation(() => Comment)
    async replyComment(
        @Ctx() { user }: TContext,
        @Arg('commentId') commentId: string,
        @Arg('content') content: string
    ) {
        if (!user) {
            throw new AuthenticationError('Not authorized')
        }
        const normalizedContent = normalizeCommentText(content)

        const toReply = await CommentModel.findOne({ _id: commentId })
            .select('_id replyTo replies')
            .exec()

        if (!toReply) throw new UserInputError('The parent comment does not exist')
        if (toReply.replyTo) {
            throw new UserInputError('Replies may only target a top-level comment')
        }

        const comment = await new CommentModel({
            content: normalizedContent,
            replyTo: commentId,
            by: user._id,
            createdAt: new Date(),
        }).save()

        await toReply.updateOne({ $addToSet: { replies: comment._id } })

        await publishEvent(Topic.ReplyComment, {
            repliedAt: commentId,
            commentedBy: user._id.toString(),
            dateTime: comment.createdAt.toString(),
        })

        return comment
    }

    @Mutation(() => Boolean)
    async deleteComment(
        @Ctx() { user }: TContext,
        @Arg('commentId') commentId: string
    ) {
        if (!user) {
            throw new AuthenticationError('Not authorized')
        }

        const commentToDel = await CommentModel.findById(commentId)
            .select('_id by atBlog replyTo replies')
            .exec()

        if (!commentToDel) return false

        const authorId = toObjectId(commentToDel.by).toString()
        if (user._id.toString() !== authorId) {
            throw new AuthenticationError('Access denied')
        }
        if (!commentToDel.replyTo && commentToDel.replies?.length) {
            // Keep one-level reply threads referentially valid. Replies can be
            // removed first; deleting a root never silently orphans children.
            return false
        }

        return await performAuditedDeletion({
            targetType: 'comment',
            targetId: commentId,
            actorId: user._id.toString(),
            deleteTarget: async () => {
                if (commentToDel.atBlog) {
                    await BlogModel.updateOne(
                        { _id: toObjectId(commentToDel.atBlog) },
                        { $pull: { comments: commentToDel._id } }
                    )
                } else if (commentToDel.replyTo) {
                    await CommentModel.updateOne(
                        { _id: toObjectId(commentToDel.replyTo) },
                        { $pull: { replies: commentToDel._id } }
                    )
                }
                await commentToDel.deleteOne()
                return true
            },
        })
    }
}
