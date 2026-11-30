import { logFailure } from '../services/LogService'
import { randomUUID } from 'node:crypto'
import {
    Arg,
    Authorized,
    Int,
    Ctx,
    Mutation,
    Query,
    Resolver,
    Root,
    Subscription,
} from 'type-graphql'

import { BlogInput } from '../entities/blog'
import { ApolloError, AuthenticationError, UserInputError } from '../errors/graphqlErrors'
import { BlogModel, CategoryModel, TagModel, UserModel } from '../models'
import { isEmpty } from 'class-validator'
import { TContext } from '../types'
import { smartTrim } from '../utils/smartTrim'
import {
    NewBlogResponse,
    PopulatedBlog,
    PopulatedCardBlog,
} from '../dtos/blogs'
import { slugify } from '../utils/slugify'
import mongoose from 'mongoose'
import { publishEvent, Topic } from '../topic'
import { NewBlogPayload } from '../interfaces/notification.interface'
import { Notification } from '../dtos/notification'
import { isRecipient } from '../services/subscriptionAccess'
import {
    buildCursorPage,
    buildCursorConstraint,
    combineCursorConstraint,
    normalizePageSize,
} from '../services/cursorPagination'
import { BlogCursorPage } from '../dtos/paginatedResults'
import { literalCaseInsensitiveRegex, normalizeSearchTerm } from '../services/safeSearch'

@Resolver()
class BlogResolvers {
    /**
     * get all blogs with it's categories and tags
     * @returns
     */
    @Query(() => [PopulatedCardBlog])
    async listBlogsWithCatTag(): Promise<PopulatedCardBlog[]> {
        try {
            const blogs = await BlogModel.find({ active: true })
                .populate('categories', '_id name slug')
                .populate('tags', '_id name slug')
                .populate('author', '_id name username profile')
                .sort({ createdAt: -1 })
                .select(
                    '_id title mtitle author imageUri slug description categories tags createdAt updatedAt'
                )
                .exec()
            return blogs as unknown as PopulatedCardBlog[]
        } catch (error) {
            logFailure('resolver.blog.operation.failed', error)
            return []
        }
    }

    @Query(() => BlogCursorPage)
    async blogsPage(
        @Arg('first', () => Int, { nullable: true }) first?: number,
        @Arg('after', { nullable: true }) after?: string
    ): Promise<BlogCursorPage> {
        const pageSize = normalizePageSize(first)
        const cursorFilter = buildCursorConstraint(after, 'desc')
        const filter = combineCursorConstraint({ active: true }, cursorFilter)

        try {
            const records = await BlogModel.find(filter)
                .populate('categories', '_id name slug')
                .populate('tags', '_id name slug')
                .populate('author', '_id name username photo profile')
                .select(
                    '_id title mtitle author imageUri slug description categories tags createdAt updatedAt'
                )
                .sort({ createdAt: -1, _id: -1 })
                .limit(pageSize + 1)
                .exec()
            return buildCursorPage(records, pageSize, 'createdAt', after) as unknown as BlogCursorPage
        } catch (error) {
            logFailure('resolver.blog.page.failed', error)
            throw new ApolloError('Unable to load blog page')
        }
    }

    /**
     * get a blog by it's slug
     * @param slug
     * @returns
     */
    @Query(() => PopulatedBlog)
    async getBlogBySlug(@Arg('slug') slug: string): Promise<PopulatedBlog> {
        try {
            if (slug === undefined || isEmpty(slug)) {
                throw new UserInputError('slug can not be null')
            }

            const blog = (await BlogModel.findOne({ slug })
                .populate('categories', '_id name slug')
                .populate('tags', '_id name slug')
                .populate('author', '_id name username')
                .populate('likedBy', '_id name')
                .sort({ createdAt: -1 })
                .select(
                    '_id title mtitle author body image imageUri slug description categories tags createdAt updatedAt'
                )
                .exec()) as unknown as PopulatedBlog
            if (!blog) throw new Error(`not found blog with slug ${slug}`)
            return blog
        } catch (err) {
            logFailure('resolver.blog.operation.failed', err)
            throw err
        }
    }

    /**
     * get a blog by it's id
     * @param blogId
     * @returns
     */
    @Query(() => PopulatedBlog)
    async getBlogById(@Arg('blogId') blogId: string): Promise<PopulatedBlog> {
        try {
            if (isEmpty(blogId)) {
                throw new UserInputError('blogId can not be null')
            }
            const blog = await BlogModel.findOne({ _id: blogId })
                .populate('categories', '_id name slug')
                .populate('tags', '_id name slug')
                .populate('author', '_id name username')
                .populate('likedBy', '_id name')
                .sort({ createdAt: -1 })
                .select(
                    '_id title mtitle author body imageUri slug description categories tags createdAt updatedAt active'
                )
                .exec()
            if (!blog) throw new Error(`not found blog with id ${blogId}`)
            return blog as unknown as PopulatedBlog
        } catch (err) {
            logFailure('resolver.blog.operation.failed', err)
            throw err
        }
    }

    @Query(() => [PopulatedCardBlog])
    async searchBlogs(
        @Arg('query') query: string
    ): Promise<PopulatedCardBlog[]> {
        const searchTerm = normalizeSearchTerm(query)
        if (!searchTerm) return []

        try {
            const regex = literalCaseInsensitiveRegex(searchTerm)
            const blogs = await BlogModel.find({
                active: true,
                $or: [{ title: regex }, { description: regex }],
            })
                .populate('author', 'name photo')
                .populate('tags', 'name slug')
                .select('slug title description createdAt tags imageUri')
                .sort({ createdAt: -1, _id: -1 })
                .exec()

            return blogs as unknown as PopulatedCardBlog[]
        } catch (error) {
            logFailure('resolver.blog.search.failed', error)
            throw new ApolloError('Unable to search blogs')
        }
    }

    @Query(() => BlogCursorPage)
    async searchBlogsPage(
        @Arg('query') query: string,
        @Arg('first', () => Int, { nullable: true }) first?: number,
        @Arg('after', { nullable: true }) after?: string
    ): Promise<BlogCursorPage> {
        const pageSize = normalizePageSize(first)
        const searchTerm = normalizeSearchTerm(query)
        const cursorFilter = buildCursorConstraint(after, 'desc')

        if (!searchTerm) {
            return buildCursorPage([], pageSize, 'createdAt', after) as unknown as BlogCursorPage
        }

        const regex = literalCaseInsensitiveRegex(searchTerm)
        const baseFilter = {
            active: true,
            $or: [{ title: regex }, { description: regex }],
        }
        const filter = combineCursorConstraint(baseFilter, cursorFilter)

        try {
            const records = await BlogModel.find(filter)
                .populate('tags', '_id name slug')
                .populate('author', '_id name username photo profile')
                .select(
                    '_id title mtitle author imageUri slug description categories tags createdAt updatedAt'
                )
                .sort({ createdAt: -1, _id: -1 })
                .limit(pageSize + 1)
                .exec()

            return buildCursorPage(records, pageSize, 'createdAt', after) as unknown as BlogCursorPage
        } catch (error) {
            logFailure('resolver.blog.search_page.failed', error)
            throw new ApolloError('Unable to load blog search page')
        }
    }
    /**
     *
     * @param slug
     * @param catIds
     * @param tagIds
     * @param limit
     * @returns
     */
    @Query(() => [PopulatedCardBlog])
    async getRelatedBlogs(
        @Arg('slug') slug: string,
        @Arg('catIds', () => [String]) catIds: string[],
        @Arg('tagIds', () => [String]) tagIds: string[],
        @Arg('limit', { nullable: true }) limit?: number
    ): Promise<PopulatedCardBlog[]> {
        try {
            if (isEmpty(slug)) {
                throw new UserInputError('slug can not be null')
            }

            const blogs = await BlogModel.find({
                slug: { $ne: slug },
                tags: { $in: tagIds },
                categories: { $in: catIds },
                active: true,
            })
                .limit(limit ?? 3)
                .populate('tags', 'name slug')
                .select('slug title imageUri createdAt updatedAt tags')
                .exec()

            if (!blogs)
                throw new Error(`not found blogs related with slug ${slug}`)
            return blogs as unknown as PopulatedCardBlog[]
        } catch (err) {
            logFailure('resolver.blog.operation.failed', err)
            throw err
        }
    }

    /**
     * get user blogs by userId
     * @param userId
     * @returns
     */
    @Query(() => [PopulatedBlog])
    async getUserBlogs(
        @Arg('userId', { nullable: true }) userId?: string,
        @Arg('username', { nullable: true }) username?: string
    ): Promise<PopulatedBlog[]> {
        let id = userId
        try {
            if (isEmpty(userId) && !isEmpty(username)) {
                const user = await UserModel.findOne({ username })
                if (user) id = user._id.toString()
            } else if (!isEmpty(userId)) {
                id = userId!
            } else {
                throw new Error('paramter userId or username not found')
            }

            const blogs = (await BlogModel.find({
                author: id,
            })
                .populate('tags', 'name slug')
                .populate('categories', 'name slug')
                .populate('author', 'name username')
                .select(
                    '_id slug title tags categories author imageUri createdAt description active'
                )
                .sort({ createdAt: -1 })
                .exec()) as unknown as PopulatedBlog[]

            if (!blogs)
                throw new Error(`not found blogs belongs to user: ${userId}`)
            return blogs
        } catch (err) {
            logFailure('resolver.blog.operation.failed', err)
            throw err
        }
    }

    /**
     * get user blogs by userId
     * @param userId
     * @returns
     */
    @Query(() => [PopulatedBlog])
    async getUserLikedBlogs(
        @Ctx() { user }: TContext,
        @Arg('username', { nullable: true }) username?: string
    ): Promise<PopulatedBlog[]> {
        let id = ''

        try {
            if ((!user || isEmpty(user._id)) && !isEmpty(username)) {
                const user = await UserModel.findOne({ username })
                if (user) id = user._id.toString()
            } else if (user && user._id) {
                id = user._id.toString()
            } else {
                throw new Error('paramter userId or username not found')
            }

            const blogs = (await BlogModel.find({
                likedBy: id,
            })
                .populate('tags', 'name slug')
                .populate('categories', 'name slug')
                .populate('author', 'name username')
                .select(
                    '_id slug title tags categories author imageUri createdAt description active'
                )
                .sort({ createdAt: -1 })
                .exec()) as unknown as PopulatedBlog[]

            if (!blogs) throw new Error(`not found blogs liked by user: ${id}`)
            return blogs
        } catch (err) {
            logFailure('resolver.blog.operation.failed', err)
            throw err
        }
    }

    /**
     * Create a new blog
     * @param blog
     * @returns
     */
    @Mutation(() => NewBlogResponse)
    async createBlog(
        @Ctx() { user }: TContext,
        @Arg('blogInput') blogInput: BlogInput,
        @Arg('tagIds', () => [String], { nullable: true }) tagIds?: string[]
    ): Promise<NewBlogResponse> {
        if (!user) throw new Error('用户信息不可用，请重新登录')

        const curUser = await UserModel.findOne({ _id: user._id })
        if (!curUser) throw new Error('未找到该用户,请重新登录')

        if (!blogInput) throw new Error('缺少必要信息，完善后重新提交')

        const { body, title, imageUri, active } = blogInput

        const description = smartTrim(blogInput.body, 55, ' ', '...')

        const mtitle = `${title} | ${process.env.SITE_NAME ?? 'BOT THK'}`
        const defaultTag = await TagModel.findOne({
            name: 'else',
        })

        const defaultCat = await CategoryModel.findOne({
            name: 'Recent Post',
        })

        const tags =
            tagIds && tagIds?.length ? strToRef(tagIds) : [defaultTag?._id]
        const categories = [defaultCat?._id]
        let slug = slugify(title)
        const slugExist = await BlogModel.findOne({ slug })
        if (!!slugExist) slug += '(1)'

        try {
            const newBlog = new BlogModel({
                description,
                author: user._id,
                title,
                body,
                mtitle,
                imageUri,
                active,
                tags,
                categories,
                slug,
            })

            const blog = (await newBlog.save()) as unknown as PopulatedBlog

            await publishEvent(Topic.NewNotification, {
                blogSlug: blog.slug,
                authorUsername: curUser.username,
                blogTitle: blog.title,
                authorName: curUser.name,
                authorId:
                    typeof curUser._id === 'string'
                        ? curUser._id
                        : curUser._id.toString(),
                recipientUserIds: [...new Set(curUser.followerIds ?? [])],
            })

            return { success: true, blog }
        } catch (error) {
            logFailure('resolver.blog.operation.failed', error)
            return { success: false, blog: null }
        }
    }

    @Mutation(() => NewBlogResponse)
    async updateBlog(
        @Ctx() { user }: TContext,
        @Arg('blogId') blogId: string,
        @Arg('blogInput') blogInput: BlogInput,
        @Arg('tagIds', () => [String], { nullable: true }) tagIds?: string[]
    ): Promise<NewBlogResponse> {
        if (!user) throw new Error('当前用户信息不可用，请重新登录')

        if (!blogInput) throw new Error('缺少必要信息，完善后重新提交')

        const prevBlog = await BlogModel.findOne(
            user.role === '1'
                ? { _id: blogId }
                : { _id: blogId, author: user._id }
        )

        if (!prevBlog) throw new AuthenticationError('Not authorized')

        const { body, title, imageUri, active } = blogInput

        const description = smartTrim(
            blogInput.body ? blogInput.body : prevBlog.body,
            55,
            ' ',
            '...'
        )

        const mtitle = `${title || prevBlog.title} | ${
            process.env.SITE_NAME ?? 'BOT THK'
        }`

        const defaultTag = await TagModel.findOne({
            name: 'else',
        })

        const tags =
            tagIds && tagIds?.length ? strToRef(tagIds) : [defaultTag!._id!]
        let slug = slugify(title || prevBlog.title)
        const slugExist = await BlogModel.findOne({ slug })
        if (slugExist && slugExist._id.toString() !== blogId) slug += '(1)'

        try {
            if (title) prevBlog.title = title
            if (body) prevBlog.body = body
            if (imageUri) prevBlog.imageUri = imageUri
            if (active !== prevBlog.active) prevBlog.active = active
            if (tags) prevBlog.tags = tags as any
            if (slug) prevBlog.slug = slug
            if (mtitle) prevBlog.mtitle = mtitle
            if (description) prevBlog.description = description

            const newBlog = (await prevBlog.save()) as unknown as PopulatedBlog

            return { success: true, blog: newBlog }
        } catch (error) {
            logFailure('resolver.blog.operation.failed', error)
            return { success: false, blog: null }
        }
    }

    @Mutation(() => Boolean)
    async deleteBlogById(
        @Ctx() { user }: TContext,
        @Arg('blogId') blogId: string
    ) {
        if (!user) throw new Error('当前用户信息不可用，请重新登录')
        const deleted = await BlogModel.findOneAndDelete(
            user.role === '1'
                ? { _id: blogId }
                : { _id: blogId, author: user._id }
        )
        return deleted !== null
    }

    @Authorized()
    @Subscription(() => Notification, {
        topics: Topic.NewNotification,
        filter: ({ payload, context }) =>
            'recipientUserIds' in payload &&
            isRecipient(payload.recipientUserIds, context),
    })
    blogPublished(
        @Root() payload: NewBlogPayload,
        @Arg('followingIds', () => [String]) followingIds: string[]
    ): Notification {
        // Keep the legacy subscription argument in the schema contract.
        void followingIds

        const message = `${payload.authorName}__${payload.blogTitle}`
        const linkString = `${payload.authorUsername}__${payload.blogSlug}`

        return {
            id: `blog_${randomUUID()}`,
            message,
            linkString,
            dateString: payload.dateString ?? new Date().toISOString(),
        }
    }
}

const strToRef = (ids: string[]) =>
    ids.map((id) => new mongoose.Types.ObjectId(id))

export default BlogResolvers
