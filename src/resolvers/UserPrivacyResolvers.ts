import { FieldResolver, Resolver, Root, Ctx } from 'type-graphql'
import { Blog } from '../entities/blog'
import { Comment } from '../entities/comment'
import { User } from '../entities/user'
import { TContext } from '../types'
import { canViewPrivateUserFields } from '../services/userFieldAccess'

@Resolver(() => User)
export default class UserPrivacyResolvers {
    @FieldResolver(() => String, { nullable: true })
    email(
        @Root() account: User,
        @Ctx() { user: viewer }: TContext
    ): string | null {
        if (!canViewPrivateUserFields(account, viewer)) return null
        return account.email ?? null
    }

    @FieldResolver(() => String, { nullable: true })
    role(
        @Root() account: User,
        @Ctx() { user: viewer }: TContext
    ): string | null {
        if (!canViewPrivateUserFields(account, viewer)) return null
        return account.role ?? null
    }

    @FieldResolver(() => [String], { nullable: true })
    followingIds(
        @Root() account: User,
        @Ctx() { user: viewer }: TContext
    ): string[] | null {
        if (!canViewPrivateUserFields(account, viewer)) return null
        return account.followingIds ?? []
    }

    @FieldResolver(() => [String], { nullable: true })
    followerIds(
        @Root() account: User,
        @Ctx() { user: viewer }: TContext
    ): string[] | null {
        if (!canViewPrivateUserFields(account, viewer)) return null
        return account.followerIds ?? []
    }

    @FieldResolver(() => [Comment], { nullable: true })
    commented(
        @Root() account: User,
        @Ctx() { user: viewer }: TContext
    ) {
        if (!canViewPrivateUserFields(account, viewer)) return null
        return account.commented ?? []
    }

    @FieldResolver(() => [Blog], { nullable: true })
    likedBlogs(
        @Root() account: User,
        @Ctx() { user: viewer }: TContext
    ) {
        if (!canViewPrivateUserFields(account, viewer)) return null
        return account.likedBlogs ?? []
    }

    @FieldResolver(() => [User], { nullable: true })
    followings(
        @Root() account: User,
        @Ctx() { user: viewer }: TContext
    ) {
        if (!canViewPrivateUserFields(account, viewer)) return null
        return account.followings ?? []
    }

    @FieldResolver(() => [User], { nullable: true })
    followers(
        @Root() account: User,
        @Ctx() { user: viewer }: TContext
    ) {
        if (!canViewPrivateUserFields(account, viewer)) return null
        return account.followers ?? []
    }
}
