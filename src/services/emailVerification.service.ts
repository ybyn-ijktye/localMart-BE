import { Doc, toRow } from "../models/db";
import EmailVerification, { type IEmailVerification } from "../models/EmailVerification";
import ErrorResponse, { ERROR_CODES } from "../utils/errorResponse";
import { sendEmail } from "./email.service";
import {
  RESET_CODE_TTL_MS,
  checkResetCode,
  generateResetCode,
  hashResetCode,
  resetSentTooRecently,
} from "./passwordReset.service";

/**
 * Sign-up codes: before an email-and-password account is created, a six-digit
 * code goes to the address and has to come back with the sign-up. Same rules
 * as a password-reset code (15 minutes, 5 wrong guesses, one email a minute),
 * keyed by the kind of account and the address instead of an account id.
 */

const keyOf = (kind: string, email: string) => `signup:${kind}:${email}`;

const findCode = async (kind: string, email: string): Promise<IEmailVerification | null> => {
  const doc = await EmailVerification.findOne({ kind, email }).lean<Doc<IEmailVerification>>();
  return doc && toRow(doc);
};

/**
 * Emails a fresh code to `email` (already normalised) for a `kind` sign-up,
 * replacing any earlier one. Refused (429) within a minute of the last.
 */
export const sendSignupCode = async (kind: string, email: string): Promise<void> => {
  if (resetSentTooRecently(await findCode(kind, email))) {
    throw new ErrorResponse(
      "We sent a code less than a minute ago. Check your inbox and spam folder, or wait a minute.",
      429,
      ERROR_CODES.RATE_LIMITED,
    );
  }

  const code = generateResetCode();
  const now = new Date();
  await EmailVerification.updateOne(
    { kind, email },
    {
      $set: {
        hash: hashResetCode(keyOf(kind, email), code),
        expiresAt: new Date(now.getTime() + RESET_CODE_TTL_MS),
        attempts: 0,
        sentAt: now,
      },
      $setOnInsert: { kind, email },
    },
    { upsert: true },
  );

  const minutes = RESET_CODE_TTL_MS / 60_000;
  try {
    await sendEmail({
      to: email,
      subject: `${code} is your Local Mart verification code`,
      text:
        `Your Local Mart verification code is ${code}. It works for ${minutes} minutes.\n\n` +
        "Enter it in the app to finish creating your account. If you didn't sign up, ignore this email.",
      html:
        "<p>Your Local Mart verification code is:</p>" +
        `<p style="font-size:32px;font-weight:700;letter-spacing:6px;margin:16px 0">${code}</p>` +
        `<p>It works for ${minutes} minutes. Enter it in the app to finish creating your account.</p>` +
        `<p style="color:#666">If you didn't sign up for Local Mart, ignore this email.</p>`,
    });
  } catch (error) {
    // No email went out, so don't make the next ask wait out the minute.
    await EmailVerification.deleteOne({ kind, email });
    throw error;
  }
};

/**
 * Checks the code sent to `email` for a `kind` sign-up. A wrong guess counts
 * against the code; the right one is used up. Throws with what to do next.
 */
export const consumeSignupCode = async (kind: string, email: string, code: string): Promise<void> => {
  const pending = await findCode(kind, email);
  const check = checkResetCode(keyOf(kind, email), code, pending);
  if (check === "ok") {
    await EmailVerification.deleteOne({ kind, email });
    return;
  }
  if (check === "wrong" && pending) {
    await EmailVerification.updateOne({ _id: pending.id }, { $inc: { attempts: 1 } });
  }
  const message = {
    wrong: "That code is wrong. Check the latest email from Local Mart.",
    expired: "That code has expired. Ask for a new one.",
    locked: "Too many wrong codes. Ask for a new one.",
    none: "Ask for a code first: we email it to the address you entered.",
  }[check];
  throw new ErrorResponse(message, 400, ERROR_CODES.VALIDATION_FAILED);
};
