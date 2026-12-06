import { Ctx, FieldResolver, Resolver, Root } from 'type-graphql'
import { Conversation } from '../entities/conversation'
import { Participant } from '../entities/participant'
import { User } from '../entities/user'
import { resolveReference, sourceField } from '../services/resolveReferences'
import { TContext } from '../types'

/** Resolves participant accounts through the same request-local, public user loader. */
@Resolver(() => Participant)
export default class ParticipantResolvers {
    @FieldResolver(() => Conversation)
    async conversation(
        @Root() participant: Participant,
        @Ctx() { loaders }: TContext
    ): Promise<Conversation> {
        const reference = sourceField(participant, 'conversation')
        const conversation = await resolveReference(reference, loaders.conversations)
        if (!conversation) throw new Error('Participant conversation is unavailable')
        return conversation as Conversation
    }

    @FieldResolver(() => User)
    async user(
        @Root() participant: Participant,
        @Ctx() { loaders }: TContext
    ): Promise<User> {
        const reference = sourceField(participant, 'user')
        const user = await resolveReference(reference, loaders.users)
        if (!user) throw new Error('Conversation participant user is unavailable')
        return user as User
    }
}
