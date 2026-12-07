import { logFailure } from '../services/LogService'
import { Arg, Authorized, Ctx, Mutation, Query, Resolver } from 'type-graphql'
import { Blog } from '../entities/blog'

import { BlogModel, CategoryModel } from '../models'
import { slugify } from '../utils/slugify'
import { Category } from '../entities/category'
import { TContext } from '../types'
import { performAuditedDeletion } from '../services/deletionAudit'
import {
    escapeRegexLiteral,
    createWithUniqueSlug,
    normalizeTaxonomyName,
} from '../services/contentPolicy'

@Resolver()
class CatResolvers {
    @Query(() => [Category])
    async listCats(): Promise<Category[]> {
        try {
            const cats = await CategoryModel.find()
            if (cats) return cats
            return []
        } catch (error) {
            logFailure('resolver.category.operation.failed', error)
            return []
        }
    }

    @Query(() => [Blog])
    async getCatBlogs(@Arg('slug') slug: string): Promise<Blog[]> {
        try {
            const category = await CategoryModel.findOne({ slug: slug })
            if (category) {
                const blogs = await BlogModel.find({
                    categories: { $all: [category._id] },
                    active: true,
                })
                    .populate('categories', '_id name slug')
                    .populate('tags', '_id name slug')
                    .populate('author', 'name username profile')
                    .sort({ updatedAt: -1, createdAt: -1 })
                    .select(
                        '_id title mtitle author body imageUri slug description categories tags createdAt updatedAt active'
                    )
                    .exec()

                return blogs
            }
            return []
        } catch (error) {
            logFailure('resolver.category.operation.failed', error)
            return []
        }
    }

    @Authorized('1')
    @Mutation(() => Boolean)
    async newCat(@Arg('catName') rawName: string): Promise<boolean> {
        const catName = normalizeTaxonomyName(rawName, 'Category name')
        const isExist = await CategoryModel.findOne({
            name: { $regex: `^${escapeRegexLiteral(catName)}$`, $options: 'i' },
        })
        if (isExist) return false

        try {
            await createWithUniqueSlug(
                slugify(catName),
                async (candidate) => Boolean(await CategoryModel.exists({ slug: candidate })),
                async (slug) => CategoryModel.create({ name: catName, slug })
            )
            return true
        } catch (error) {
            logFailure('resolver.category.create.failed', error)
            return false
        }
    }

    @Authorized('1')
    @Mutation(() => Boolean)
    async deleteCat(
        @Arg('id') id: string,
        @Ctx() { user }: TContext
    ): Promise<boolean> {
        if (!id) return false
        try {
            const isReferenced = await BlogModel.exists({ categories: id })
            if (isReferenced) return false
            if (!user) return false
            return await performAuditedDeletion({
                targetType: 'category',
                targetId: id,
                actorId: user._id.toString(),
                deleteTarget: async () => {
                    const result = await CategoryModel.deleteOne({ _id: id })
                    return result.deletedCount === 1
                },
            })
        } catch (error) {
            logFailure('resolver.category.delete.failed', error)
            return false
        }
    }
}

export default CatResolvers
