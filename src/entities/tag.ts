import { prop } from '@typegoose/typegoose'
import { ObjectIdScalar as ObjectId } from '../utils/ObjectIdScalar'
import { Field, ObjectType } from 'type-graphql'
import { Types } from 'mongoose'
import { TimeStamps } from '@typegoose/typegoose/lib/defaultClasses'

@ObjectType()
export class Tag extends TimeStamps {
    @Field(() => ObjectId)
    readonly _id: Types.ObjectId

    @prop({ type: () => String, trim: true, required: true, maxlength: 32 })
    @Field({ nullable: false })
    name: string

    @prop({ type: () => String, required: true, trim: true, unique: true, index: true, maxlength: 96 })
    @Field({ nullable: false })
    slug: string
}
