import DataLoader from 'dataloader'
import { Types } from 'mongoose'
import { Blog } from '../entities/blog'
import { Category } from '../entities/category'
import { Comment, CommentModel } from '../entities/comment'
import { Conversation } from '../entities/conversation'
import { Message } from '../entities/message'
import { Participant } from '../entities/participant'
import { Tag } from '../entities/tag'
import { User } from '../entities/user'
import { BlogModel, CategoryModel, ConversationModel, MessageModel, ParticipantModel, TagModel, UserModel } from '../models'
import { toObjectId } from '../utils/toObjectId'

export type BatchReferenceLoader<T> = DataLoader<string, T | null>

export type ReferenceRepositories = {
    blogsByIds(ids: Types.ObjectId[]): Promise<Blog[]>
    commentsByIds(ids: Types.ObjectId[]): Promise<Comment[]>
    usersByIds(ids: Types.ObjectId[]): Promise<User[]>
    tagsByIds(ids: Types.ObjectId[]): Promise<Tag[]>
    categoriesByIds(ids: Types.ObjectId[]): Promise<Category[]>
    conversationsByIds(ids: Types.ObjectId[]): Promise<Conversation[]>
    messagesByIds(ids: Types.ObjectId[]): Promise<Message[]>
    participantsByIds(ids: Types.ObjectId[]): Promise<Participant[]>
}

export const MAX_REFERENCE_BATCH_SIZE = 500

export type RequestLoaders = {
    blogs: BatchReferenceLoader<Blog>
    comments: BatchReferenceLoader<Comment>
    users: BatchReferenceLoader<User>
    tags: BatchReferenceLoader<Tag>
    categories: BatchReferenceLoader<Category>
    conversations: BatchReferenceLoader<Conversation>
    messages: BatchReferenceLoader<Message>
    participants: BatchReferenceLoader<Participant>
}

const defaultRepositories: ReferenceRepositories = {
    blogsByIds: (ids) =>
        BlogModel.find({ _id: { $in: ids } })
            .select('_id title')
            .setOptions({ autopopulate: false })
            .exec(),
    commentsByIds: (ids) =>
        CommentModel.find({ _id: { $in: ids } })
            .select('_id content by atBlog replyTo replies createdAt updatedAt')
            .exec(),
    usersByIds: (ids) =>
        UserModel.find({ _id: { $in: ids } })
            .select('_id name username photo profile')
            .exec(),
    tagsByIds: (ids) => TagModel.find({ _id: { $in: ids } }).select('_id name slug').exec(),
    categoriesByIds: (ids) =>
        CategoryModel.find({ _id: { $in: ids } }).select('_id name slug').exec(),
    conversationsByIds: (ids) =>
        ConversationModel.find({ _id: { $in: ids } })
            .select('_id participantUserIds participants messages latestMessage latestMessageId createdAt updatedAt')
            .exec(),
    messagesByIds: (ids) =>
        MessageModel.find({ _id: { $in: ids } })
            .select('_id body sender senderId conversationId createdAt updatedAt')
            .exec(),
    participantsByIds: (ids) =>
        ParticipantModel.find({ _id: { $in: ids } })
            .select('_id user userId conversation conversationId hasSeenLatestMessage')
            .exec(),
}

const createBatchLoader = <T extends { _id: Types.ObjectId }>(
    findByIds: (ids: Types.ObjectId[]) => Promise<T[]>
): BatchReferenceLoader<T> =>
    new DataLoader<string, T | null>(
        async (keys) => {
            const objectIds = keys.map((key) => new Types.ObjectId(key))
            const documents = await findByIds(objectIds)
            const byId = new Map(documents.map((document) => [document._id.toString(), document]))
            return keys.map((key) => byId.get(key) ?? null)
        },
        { maxBatchSize: MAX_REFERENCE_BATCH_SIZE }
    )

/** Create caches scoped to one GraphQL operation/request, never shared globally. */
export const createRequestLoaders = (
    overrides: Partial<ReferenceRepositories> = {}
): RequestLoaders => {
    const repositories: ReferenceRepositories = { ...defaultRepositories, ...overrides }
    return {
        blogs: createBatchLoader(repositories.blogsByIds),
        comments: createBatchLoader(repositories.commentsByIds),
        users: createBatchLoader(repositories.usersByIds),
        tags: createBatchLoader(repositories.tagsByIds),
        categories: createBatchLoader(repositories.categoriesByIds),
        conversations: createBatchLoader(repositories.conversationsByIds),
        messages: createBatchLoader(repositories.messagesByIds),
        participants: createBatchLoader(repositories.participantsByIds),
    }
}

/** Safely extract an identifier from either a stored ref or an already-populated document. */
export const referenceId = (reference: unknown): string | null => {
    try {
        return toObjectId(reference).toString()
    } catch {
        if (reference && typeof reference === 'object' && '_id' in reference) {
            try {
                return toObjectId((reference as { _id: unknown })._id).toString()
            } catch {
                return null
            }
        }
        return null
    }
}

export const isPopulatedReference = <T extends object>(reference: unknown): reference is T => {
    if (!reference || typeof reference !== 'object' || '_bsontype' in reference) return false

    const value = reference as Record<string, unknown>
    if (!('_id' in value)) return false
    if (typeof value.populated === 'function') return true

    return Object.keys(value).some((key) => key !== '_id')
}
