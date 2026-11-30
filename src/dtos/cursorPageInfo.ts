import { Field, ObjectType } from 'type-graphql'

@ObjectType()
export class CursorPageInfo {
    @Field(() => Boolean)
    hasNextPage: boolean

    @Field(() => Boolean)
    hasPreviousPage: boolean

    @Field(() => String, { nullable: true })
    startCursor: string | null

    @Field(() => String, { nullable: true })
    endCursor: string | null
}
