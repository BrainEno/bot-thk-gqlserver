import { Field, ObjectType } from 'type-graphql'
import { PopulatedCardBlog } from './blogs'
import { CursorPageInfo } from './cursorPageInfo'

@ObjectType()
export class PageUser {
    @Field(() => String)
    _id: string

    @Field(() => String)
    name: string

    @Field(() => String, { nullable: true })
    username?: string

    @Field(() => String, { nullable: true })
    photo?: string
}

@ObjectType()
export class BlogCursorPage {
    @Field(() => [PopulatedCardBlog])
    nodes: PopulatedCardBlog[]

    @Field(() => CursorPageInfo)
    pageInfo: CursorPageInfo
}

@ObjectType()
export class CommentReplyPageItem {
    @Field(() => String)
    _id: string

    @Field(() => String)
    content: string

    @Field(() => PageUser)
    by: PageUser

    @Field(() => Date)
    createdAt: Date
}

@ObjectType()
export class CommentPageItem {
    @Field(() => String)
    _id: string

    @Field(() => String)
    content: string

    @Field(() => PageUser)
    by: PageUser

    @Field(() => Date)
    createdAt: Date

    @Field(() => Date, { nullable: true })
    updatedAt?: Date
}

@ObjectType()
export class CommentCursorPage {
    @Field(() => [CommentPageItem])
    nodes: CommentPageItem[]

    @Field(() => CursorPageInfo)
    pageInfo: CursorPageInfo
}

@ObjectType()
export class CommentReplyCursorPage {
    @Field(() => [CommentReplyPageItem])
    nodes: CommentReplyPageItem[]

    @Field(() => CursorPageInfo)
    pageInfo: CursorPageInfo
}

@ObjectType()
export class MessagePageItem {
    @Field(() => String)
    _id: string

    @Field(() => String)
    body: string

    @Field(() => PageUser)
    sender: PageUser

    @Field(() => String)
    senderId: string

    @Field(() => Date)
    createdAt: Date

    @Field(() => Date, { nullable: true })
    updatedAt?: Date
}

@ObjectType()
export class MessageCursorPage {
    @Field(() => [MessagePageItem])
    nodes: MessagePageItem[]

    @Field(() => CursorPageInfo)
    pageInfo: CursorPageInfo
}

@ObjectType()
export class ConversationMemberPageItem {
    @Field(() => PageUser)
    user: PageUser

    @Field(() => Boolean)
    hasSeenLatestMessage: boolean
}

@ObjectType()
export class LatestMessagePageItem {
    @Field(() => String)
    _id: string

    @Field(() => String)
    body: string

    @Field(() => PageUser)
    sender: PageUser

    @Field(() => String)
    senderId: string

    @Field(() => Date)
    createdAt: Date
}

@ObjectType()
export class ConversationPageItem {
    @Field(() => String)
    _id: string

    @Field(() => [ConversationMemberPageItem])
    participants: ConversationMemberPageItem[]

    @Field(() => LatestMessagePageItem, { nullable: true })
    latestMessage?: LatestMessagePageItem

    @Field(() => String, { nullable: true })
    latestMessageId?: string

    @Field(() => Date)
    createdAt: Date

    @Field(() => Date, { nullable: true })
    updatedAt?: Date
}

@ObjectType()
export class ConversationCursorPage {
    @Field(() => [ConversationPageItem])
    nodes: ConversationPageItem[]

    @Field(() => CursorPageInfo)
    pageInfo: CursorPageInfo
}
