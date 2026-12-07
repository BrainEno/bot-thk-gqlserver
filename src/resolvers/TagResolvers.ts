import { logFailure } from '../services/LogService'
import { Arg, Authorized, Ctx, Mutation, Query, Resolver } from 'type-graphql'
import { Blog } from '../entities/blog'
import { Tag } from '../entities/tag'
import { TContext } from '../types'
import { performAuditedDeletion } from '../services/deletionAudit'

import { BlogModel, TagModel } from '../models'
import { slugify } from '../utils/slugify'
import {
    escapeRegexLiteral,
    createWithUniqueSlug,
    normalizeTaxonomyName,
} from '../services/contentPolicy'

@Resolver()
class TagResolvers {
    @Query(() => [Tag])
    async listTags(): Promise<Tag[]> {
        try {
            const tags = await TagModel.find()
            if (tags) return tags
            return []
        } catch (error) {
            logFailure('resolver.tag.operation.failed', error)
            return []
        }
    }

    @Query(() => [Blog])
    async getTagBlogs(@Arg('slug') slug: string): Promise<Blog[]> {
        try {
            const tag = await TagModel.findOne({ slug: slug })
            if (tag) {
                const blogs = await BlogModel.find({
                    tags: { $all: [tag._id] },
                    active: true,
                })
                    .populate('categories', '_id name slug')
                    .populate('tags', '_id name slug')
                    .populate('author', 'name username profile')
                    .sort({ createdAt: -1 })
                    .select(
                        '_id title mtitle author body imageUri slug description Tagegories tags createdAt updatedAt active'
                    )
                    .exec()

                return blogs
            }
            return []
        } catch (error) {
            logFailure('resolver.tag.operation.failed', error)
            return []
        }
    }

    @Authorized('1')
    @Mutation(() => Boolean)
    async newTag(@Arg('tagName') rawName: string): Promise<boolean> {
        const tagName = normalizeTaxonomyName(rawName, 'Tag name')
        const isExist = await TagModel.findOne({
            name: { $regex: `^${escapeRegexLiteral(tagName)}$`, $options: 'i' },
        })
        if (isExist) return false

        try {
            await createWithUniqueSlug(
                slugify(tagName),
                async (candidate) => Boolean(await TagModel.exists({ slug: candidate })),
                async (slug) => TagModel.create({ name: tagName, slug })
            )
            return true
        } catch (error) {
            logFailure('resolver.tag.create.failed', error)
            return false
        }
    }

    @Authorized('1')
    @Mutation(() => Boolean)
    async deleteTag(
        @Arg('id') id: string,
        @Ctx() { user }: TContext
    ): Promise<boolean> {
        try {
            if (!id) return false
            const isReferenced = await BlogModel.exists({ tags: id })
            if (isReferenced) return false
            if (!user) return false
            return await performAuditedDeletion({
                targetType: 'tag',
                targetId: id,
                actorId: user._id.toString(),
                deleteTarget: async () => {
                    const result = await TagModel.deleteOne({ _id: id })
                    return result.deletedCount === 1
                },
            })
        } catch (error) {
            logFailure('resolver.tag.delete.failed', error)
            return false
        }
    }
}

export default TagResolvers
