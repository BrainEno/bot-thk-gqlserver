import DataLoader from 'dataloader'
import { Types } from 'mongoose'
import { Category } from '../entities/category'
import { Tag } from '../entities/tag'
import { User } from '../entities/user'
import { CategoryModel, TagModel, UserModel } from '../models'
import { toObjectId } from '../utils/toObjectId'

export type BatchReferenceLoader<T> = DataLoader<string, T | null>

export type ReferenceRepositories = {
    usersByIds(ids: Types.ObjectId[]): Promise<User[]>
    tagsByIds(ids: Types.ObjectId[]): Promise<Tag[]>
    categoriesByIds(ids: Types.ObjectId[]): Promise<Category[]>
}

export const MAX_REFERENCE_BATCH_SIZE = 500

export type RequestLoaders = {
    users: BatchReferenceLoader<User>
    tags: BatchReferenceLoader<Tag>
    categories: BatchReferenceLoader<Category>
}

const defaultRepositories: ReferenceRepositories = {
    usersByIds: (ids) =>
        UserModel.find({ _id: { $in: ids } })
            .select('_id name username photo profile')
            .exec(),
    tagsByIds: (ids) => TagModel.find({ _id: { $in: ids } }).select('_id name slug').exec(),
    categoriesByIds: (ids) =>
        CategoryModel.find({ _id: { $in: ids } }).select('_id name slug').exec(),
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
    repositories: ReferenceRepositories = defaultRepositories
): RequestLoaders => ({
    users: createBatchLoader(repositories.usersByIds),
    tags: createBatchLoader(repositories.tagsByIds),
    categories: createBatchLoader(repositories.categoriesByIds),
})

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
