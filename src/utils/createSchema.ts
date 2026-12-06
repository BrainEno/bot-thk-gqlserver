import path from 'path'
import { buildSchemaSync } from 'type-graphql'

import { authChecker } from '../middlewares/authChecker'
import { typeGraphqlPubSub } from '../topic'
import AuthResolvers from '../resolvers/AuthResolvers'
import BlogResolvers from '../resolvers/BlogResolvers'
import CatResolvers from '../resolvers/CatResolvers'
import UserResolvers from '../resolvers/UserResolvers'
import UserPrivacyResolvers from '../resolvers/UserPrivacyResolvers'
import BlogCardResolvers from '../resolvers/BlogCardResolvers'
import BlogFullResolvers from '../resolvers/BlogFullResolvers'
import { Types } from 'mongoose'
import { ObjectIdScalar } from './ObjectIdScalar'
import TagResolvers from '../resolvers/TagResolvers'
import ConversationResolvers from '../resolvers/ConversationResolvers'
import ParticipantResolvers from '../resolvers/ParticipantResolvers'
import MessageResolvers from '../resolvers/MessageResolvers'
import LikeResolvers from '../resolvers/LikeResolvers'
import CommentResolvers from '../resolvers/CommentResolvers'


export const createSchema = () =>
    buildSchemaSync({
        pubSub: typeGraphqlPubSub,
        resolvers: [
            AuthResolvers,
            UserResolvers,
            UserPrivacyResolvers,
            BlogCardResolvers,
            BlogFullResolvers,
            BlogResolvers,
            CatResolvers,
            TagResolvers,
            ConversationResolvers,
            ParticipantResolvers,
            MessageResolvers,
            LikeResolvers,
            CommentResolvers,
        ],
        authChecker: authChecker,
        authMode: 'null',
        emitSchemaFile:
            process.env.NODE_ENV === 'development'
                ? {
                      path: path.resolve(__dirname, '../schemas/schema.graphql'),
                      sortedSchema: false,
                  }
                : false,
        scalarsMap: [{ type: Types.ObjectId, scalar: ObjectIdScalar }],
    })
