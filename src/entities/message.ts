import { index, prop, Ref } from "@typegoose/typegoose";
import { Max, Min } from "class-validator";
import { ObjectIdScalar as ObjectId } from "../utils/ObjectIdScalar";
import { Types } from "mongoose";
import { Field, ObjectType } from "type-graphql";

import { User } from "./user";
import { Conversation } from "./conversation";

@index({ conversationId: 1, createdAt: -1, _id: -1 })
@ObjectType()
export class Message {
  @Field(() => ObjectId)
  readonly _id: Types.ObjectId;

  @prop({ type: () => String, trim: true, required: true, maxlength: 2000 })
  @Field(() => String)
  @Min(1)
  @Max(2000)
  body: string;

  @prop({ ref: "Conversation" })
  conversation: Ref<Conversation>;

  @prop(() => String)
  conversationId: string;

  @prop(() => Boolean)
  isLatestIn: boolean;

  @prop({ ref: "User" })
  @Field(() => User)
  sender: Ref<User>;

  @prop(() => String)
  @Field(() => String)
  senderId: string;

  @prop(() => Date)
  @Field(() => Date)
  createdAt: Date;

  @Field(() => Date)
  updatedAt?: Date;
}
