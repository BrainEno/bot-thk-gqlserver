import { FieldResolver, Resolver, Root, Ctx } from 'type-graphql'
import { Blog } from '../entities/blog'
import { Comment } from '../entities/comment'
import { User } from '../entities/user'
import { TContext } from '../types'
import { canViewPrivateUserFields, readUserAccountField } from '../services/userFieldAccess'

@Resolver(() => User)
export default class UserPrivacyResolvers {
    @FieldResolver(() => String, { nullable: true })
    email(
        @Root() account: User,
        @Ctx() { user: viewer }: TContext
    ): string | null {
        if (!canViewPrivateUserFields(account, viewer)) return null
        return (readUserAccountField(account, 'email') as string | null | undefined) ?? null
    }

    @FieldResolver(() => String, { nullable: true })
    role(
        @Root() account: User,
        @Ctx() { user: viewer }: TContext
    ): string | null {
        if (!canViewPrivateUserFields(account, viewer)) return null
        return (readUserAccountField(account, 'role') as string | null | undefined) ?? null
    }

    @FieldResolver(() => [String], { nullable: true })
    followingIds(
        @Root() account: User,
        @Ctx() { user: viewer }: TContext
    ): string[] | null {
        if (!canViewPrivateUserFields(account, viewer)) return null
        return (readUserAccountField(account, 'followingIds') as string[] | null | undefined) ?? []
    }

    @FieldResolver(() => [String], { nullable: true })
    followerIds(
        @Root() account: User,
        @Ctx() { user: viewer }: TContext
    ): string[] | null {
        if (!canViewPrivateUserFields(account, viewer)) return null
        return (readUserAccountField(account, 'followerIds') as string[] | null | undefined) ?? []
    }

    @FieldResolver(() => [Comment], { nullable: true })
    commented(
        @Root() account: User,
        @Ctx() { user: viewer }: TContext
    ) {
        if (!canViewPrivateUserFields(account, viewer)) return null
        return readUserAccountField(account, 'commented') ?? []
    }

    @FieldResolver(() => [Blog], { nullable: true })
    likedBlogs(
        @Root() account: User,
        @Ctx() { user: viewer }: TContext
    ) {
        if (!canViewPrivateUserFields(account, viewer)) return null
        return readUserAccountField(account, 'likedBlogs') ?? []
    }

    @FieldResolver(() => [User], { nullable: true })
    followings(
        @Root() account: User,
        @Ctx() { user: viewer }: TContext
    ) {
        if (!canViewPrivateUserFields(account, viewer)) return null
        return readUserAccountField(account, 'followings') ?? []
    }

    @FieldResolver(() => [User], { nullable: true })
    followers(
        @Root() account: User,
        @Ctx() { user: viewer }: TContext
    ) {
        if (!canViewPrivateUserFields(account, viewer)) return null
        return readUserAccountField(account, 'followers') ?? []
    }
}
