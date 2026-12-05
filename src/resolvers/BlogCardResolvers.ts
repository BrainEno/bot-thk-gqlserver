import { FieldResolver, Resolver, Root, Ctx } from 'type-graphql'
import { Blog } from '../entities/blog'
import { PopulatedCardBlog } from '../dtos/blogs'
import { PopulatedTag } from '../dtos/tag'
import { PopulatedUser } from '../dtos/conversations'
import { TContext } from '../types'
import { resolveReference, resolveReferenceList } from '../services/resolveReferences'

@Resolver(() => PopulatedCardBlog)
export default class BlogCardResolvers {
    @FieldResolver(() => PopulatedUser)
    async author(
        @Root() blog: Pick<Blog, 'author'>,
        @Ctx() { loaders }: TContext
    ): Promise<PopulatedUser> {
        const author = await resolveReference(blog.author, loaders.users)
        if (!author) throw new Error('Blog author reference is unavailable')
        return author as unknown as PopulatedUser
    }

    @FieldResolver(() => [PopulatedTag])
    async tags(
        @Root() blog: Pick<Blog, 'tags'>,
        @Ctx() { loaders }: TContext
    ): Promise<PopulatedTag[]> {
        return resolveReferenceList(blog.tags, loaders.tags) as unknown as Promise<PopulatedTag[]>
    }
}
