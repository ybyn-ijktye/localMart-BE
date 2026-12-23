import { Response } from "express";
import asyncHandler from "express-async-handler";

import { deleteDriverAccount, deleteMerchantAccount } from "../services/partnerAccount.service";
import { confirmPartner, driverRepo, merchantRepo, type PartnerRepo } from "../services/partner.service";
import { deleteFirebaseUser } from "../services/firebase.service";
import { AuthedRequest } from "../types/auth.types";
import ErrorResponse from "../utils/errorResponse";
import logger from "../utils/logger";

/** Refuses unless the body proves the signed-in partner is at the device (see `confirmPartner`). */
const requireConfirmation = async (repo: PartnerRepo, req: AuthedRequest): Promise<void> => {
  const confirmed = await confirmPartner(repo, String(req.auth?.id), {
    password: req.body?.password,
    idToken: req.body?.idToken,
  });
  if (!confirmed.ok) {
    throw new ErrorResponse(confirmed.message, confirmed.status, confirmed.code);
  }
};

/**
 * @desc    Delete the signed-in merchant's account, once they prove it's them:
 *          their password, or a fresh phone-OTP (or Google) sign-in token
 * @route   DELETE /api/merchants/me
 * @body    { password } | { idToken }
 * @access  Merchant
 *
 * 409 while an order is still in progress. Orders and payments stay, as for a customer.
 */
export const deleteMerchantProfile = asyncHandler(async (req: AuthedRequest, res: Response) => {
  await requireConfirmation(merchantRepo, req);

  const merchantId = String(req.auth?.id);
  const firebaseUid = await deleteMerchantAccount(merchantId);
  if (firebaseUid) await deleteFirebaseUser(firebaseUid);

  logger.info(`Merchant account deleted: ${merchantId}`);
  res.status(200).json({ success: true, message: "Account deleted" });
});

/**
 * @desc    Delete the signed-in driver's account, once they prove it's them:
 *          their password, or a fresh phone-OTP (or Google) sign-in token
 * @route   DELETE /api/drivers/me
 * @body    { password } | { idToken }
 * @access  Driver
 *
 * 409 while a delivery is in progress.
 */
export const deleteDriverProfile = asyncHandler(async (req: AuthedRequest, res: Response) => {
  await requireConfirmation(driverRepo, req);

  const driverId = String(req.auth?.id);
  const firebaseUid = await deleteDriverAccount(driverId);
  if (firebaseUid) await deleteFirebaseUser(firebaseUid);

  logger.info(`Driver account deleted: ${driverId}`);
  res.status(200).json({ success: true, message: "Account deleted" });
});
