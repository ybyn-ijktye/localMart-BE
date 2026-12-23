import { Schema, model } from "mongoose";

import { id, options } from "./shared/fields";
import { type Doc } from "./db";

/**
 * A six-digit code emailed to an address before an account is created with it,
 * so nobody signs up with someone else's inbox. One per kind of account
 * (Merchant, Driver) and address; asking again replaces it. Only the hash is
 * stored, and MongoDB drops the row once it expires.
 */
export interface IEmailVerification {
  id: string;
  /** The role the account will have, e.g. "Merchant". */
  kind: string;
  email: string;
  hash: string;
  expiresAt: Date;
  attempts: number;
  sentAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

const EmailVerificationSchema = new Schema<Doc<IEmailVerification>>(
  {
    _id: id,
    kind: { type: String, required: true },
    email: { type: String, required: true },
    hash: { type: String, required: true },
    expiresAt: { type: Date, required: true },
    attempts: { type: Number, default: 0 },
    sentAt: { type: Date, required: true },
  },
  options,
);
EmailVerificationSchema.index({ kind: 1, email: 1 }, { unique: true });
// Gone once expired, so abandoned sign-ups don't pile up.
EmailVerificationSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const EmailVerification = model<Doc<IEmailVerification>>("EmailVerification", EmailVerificationSchema);

export default EmailVerification;
