import { getModelForClass, index, prop, Ref } from '@typegoose/typegoose'
import { TimeStamps } from '@typegoose/typegoose/lib/defaultClasses'
import { ObjectIdScalar as ObjectId } from '../utils/ObjectIdScalar'
import { Types } from 'mongoose'
import { Field, ObjectType } from 'type-graphql'

import { Blog } from './blog'
import { User } from './user'

@index({ atBlog: 1, createdAt: 1, _id: 1 })
@index({ replyTo: 1, createdAt: 1, _id: 1 })
@ObjectType()
export class Comment extends TimeStamps {
    @Field(() => ObjectId)
    readonly _id: Types.ObjectId

    @prop({ type: () => String, required: true, trim: true, minlength: 1, maxlength: 10000 })
    @Field({ nullable: false })
    content: string

    @prop({ ref: 'User' })
    @Field(() => User)
    by: Ref<User>

    @prop({ ref: 'Blog' })
    @Field(() => Blog, { nullable: true })
    atBlog?: Ref<Blog>

    @prop({ ref: 'Comment' })
    @Field(() => Comment, { nullable: true })
    replyTo?: Ref<Comment>

    @prop({ ref: 'Comment' })
    @Field(() => [Comment])
    replies: Ref<Comment>[]

    @Field(() => Date)
    createdAt: Date

    @Field(() => Date, { nullable: true })
    updatedAt?: Date
}

export const CommentModel = getModelForClass(Comment, {
    schemaOptions: {
        collection: 'comments',
        timestamps: true,
    },
})
