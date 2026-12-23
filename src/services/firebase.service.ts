import { DecodedIdToken } from "firebase-admin/auth";

import { getFirebaseAuth } from "../config/firebaseAdmin";
import logger from "../utils/logger";
import { ERROR_CODES, ErrorCode } from "../utils/errorResponse";

/**
 * Outcome of verifying a Firebase ID token.
 *
 * Returned rather than thrown so controllers can answer with their own
 * response shape — the caller decides the HTTP body, this decides what
 * happened.
 */
export type VerifyTokenResult =
  | { ok: true; decoded: DecodedIdToken }
  | { ok: false; status: number; message: string; code: ErrorCode };

/**
 * Verifies a Firebase ID token against the project's keys.
 *
 * Shared by customer phone-OTP and partner Google sign-in because both hand
 * us an ID token and neither may trust a uid, phone number or email sent in
 * the request body — only what comes back decoded here.
 */
export const verifyFirebaseIdToken = async (
  idToken: string,
): Promise<VerifyTokenResult> => {
  try {
    return { ok: true, decoded: await getFirebaseAuth().verifyIdToken(idToken) };
  } catch (err) {
    // A bad token is the client's problem; an uninitialised Admin SDK is
    // ours, and a 401 would send the client off chasing the wrong fault.
    const message = err instanceof Error ? err.message : "";
    if (message.includes("not initialized")) {
      return {
        ok: false,
        status: 503,
        message: "Authentication is unavailable right now",
        code: ERROR_CODES.FIREBASE_UNAVAILABLE,
      };
    }
    return {
      ok: false,
      status: 401,
      message: "Invalid or expired token",
      code: ERROR_CODES.TOKEN_INVALID,
    };
  }
};

/** A Firebase sign-in older than this no longer proves who is at the device. */
const FRESH_SIGN_IN_SECONDS = 5 * 60;

/** Whether an action that can't be undone may go ahead, and if not, the reply to give. */
export type ConfirmResult =
  | { ok: true }
  | { ok: false; status: number; message: string; code: ErrorCode };

export const refused = (status: number, message: string, code: ErrorCode): ConfirmResult => ({
  ok: false,
  status,
  message,
  code,
});

/**
 * Checks that `idToken` comes from a phone-OTP or Google sign-in to the
 * Firebase account `firebaseUid`, made in the last few minutes. The age check
 * is the point: the Firebase SDK can mint a token from an old sign-in without
 * asking anything, and that proves nothing.
 *
 * Wrong proof is a 403, not a 401: the session itself is still good.
 */
export const confirmFreshSignIn = async (
  idToken: string,
  firebaseUid: string | null,
): Promise<ConfirmResult> => {
  const verified = await verifyFirebaseIdToken(idToken);
  if (!verified.ok) {
    return verified.status === 503
      ? verified
      : refused(403, "That code could not be verified. Try again.", ERROR_CODES.INVALID_CREDENTIALS);
  }
  const { uid, auth_time } = verified.decoded;
  if (!firebaseUid || uid !== firebaseUid) {
    return refused(403, "That sign-in is for a different account", ERROR_CODES.INVALID_CREDENTIALS);
  }
  if (Date.now() / 1000 - auth_time > FRESH_SIGN_IN_SECONDS) {
    return refused(403, "That sign-in is too old. Verify again.", ERROR_CODES.INVALID_CREDENTIALS);
  }
  return { ok: true };
};

/**
 * Removes the phone sign-in itself. Best effort: the customer's data is
 * already gone, and a failure here only leaves an unused Firebase user, which
 * is logged rather than shown to someone whose account is already deleted.
 */
export const deleteFirebaseUser = async (uid: string): Promise<void> => {
  try {
    await getFirebaseAuth().deleteUser(uid);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (!message.includes("no user record")) {
      logger.warn(`Could not delete Firebase user ${uid}: ${message}`);
    }
  }
};
