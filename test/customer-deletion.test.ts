/** Deleting a customer account: what goes, what stays, and when it is refused. */
import "./helpers/env";

import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, it, mock } from "node:test";

import type { DecodedIdToken } from "firebase-admin/auth";

import Address from "../src/models/Address";
import Customer from "../src/models/Customer";
import Order from "../src/models/Order";
import * as firebase from "../src/services/firebase.service";
import { ORDER_STATUS } from "../src/types/order.types";
import { Api, startApp } from "./helpers/app";
import { connect, disconnect, makeCustomer, resetDatabase } from "./helpers/db";

let api: Api;

before(async () => {
  await connect();
  api = await startApp();
});

after(async () => {
  await api.close();
  await disconnect();
});

beforeEach(resetDatabase);
afterEach(() => mock.restoreAll());

/** What Firebase Admin would decode from a phone-OTP sign-in `ageSeconds` ago. */
const phoneSignIn = (uid: string, ageSeconds = 10): DecodedIdToken => {
  const now = Math.floor(Date.now() / 1000);
  return {
    uid,
    sub: uid,
    aud: "test-project",
    iss: "https://securetoken.google.com/test-project",
    iat: now,
    exp: now + 3600,
    auth_time: now - ageSeconds,
    phone_number: "+919000000101",
    firebase: { identities: {}, sign_in_provider: "phone" },
  };
};

/** Makes Firebase Admin accept any token as `decoded`. */
const firebaseReturns = (decoded: DecodedIdToken) =>
  mock.method(firebase, "verifyFirebaseIdToken", async (_idToken: string) => ({ ok: true as const, decoded }));

/** Deletes `c`'s account with a fresh OTP for their own phone sign-in. */
const deleteAccount = (c: { firebaseUid: string; token: string }) => {
  firebaseReturns(phoneSignIn(c.firebaseUid));
  return api.call("DELETE", "/customers/me", { token: c.token, body: { idToken: "otp-token" } });
};

let number = 0;
const makeOrder = (customerId: string, status: string) =>
  Order.create({
    number: ++number,
    customerId,
    addressLabel: "Home",
    addressLine1: "1 Test Road",
    addressCity: "Guwahati",
    addressState: "Assam",
    addressPincode: "781001",
    addressLocation: { type: "Point", coordinates: [91.75, 26.17] },
    paymentMethod: "razorpay",
    total: 100,
    status,
    items: [{ productId: "p1", name: "Onion", price: 50, quantity: 2 }],
  });

describe("DELETE /customers/me", () => {
  it("removes the profile and addresses, and strips the address off past orders", async () => {
    const c = await makeCustomer();
    const order = await makeOrder(c.id, ORDER_STATUS.DELIVERED);

    const res = await deleteAccount(c);

    assert.equal(res.status, 200);
    assert.equal(await Customer.exists({ _id: c.id }), null);
    assert.equal(await Address.countDocuments({ customerId: c.id }), 0);
    const kept = await Order.findById(order._id).lean();
    assert.ok(kept);
    assert.equal(kept.total, 100);
    assert.equal(kept.addressLine1, "Removed");
    assert.equal(kept.addressLocation, null);
    assert.equal(kept.addressPincode, "781001");
  });

  it("cancels an unpaid checkout", async () => {
    const c = await makeCustomer();
    const order = await makeOrder(c.id, ORDER_STATUS.AWAITING_PAYMENT);

    assert.equal((await deleteAccount(c)).status, 200);
    assert.equal((await Order.findById(order._id).lean())?.status, ORDER_STATUS.CANCELLED);
  });

  it("refuses while an order is with a shop or a driver, and deletes nothing", async () => {
    const c = await makeCustomer();
    await makeOrder(c.id, ORDER_STATUS.OUT_FOR_DELIVERY);

    const res = await deleteAccount(c);

    assert.equal(res.status, 409);
    assert.ok(await Customer.exists({ _id: c.id }));
    assert.equal(await Address.countDocuments({ customerId: c.id }), 1);
  });

  it("needs a fresh OTP for the customer's own number, and deletes nothing without one", async () => {
    const c = await makeCustomer();
    const remove = (body?: unknown) => api.call("DELETE", "/customers/me", { token: c.token, body });

    const none = await remove();
    assert.equal(none.status, 400, "a session alone is not enough");
    assert.equal(none.body.code, "VALIDATION_FAILED");

    firebaseReturns(phoneSignIn(c.firebaseUid, 60 * 60));
    const stale = await remove({ idToken: "otp-token" });
    assert.equal(stale.status, 403, "the app can mint a token from this morning's sign-in without asking");
    assert.match(stale.body.message, /too old/);

    mock.restoreAll();
    firebaseReturns(phoneSignIn("uid-someone-else"));
    const other = await remove({ idToken: "otp-token" });
    assert.equal(other.status, 403, "another account's OTP");
    assert.equal(other.body.code, "INVALID_CREDENTIALS");

    assert.ok(await Customer.exists({ _id: c.id }));
  });

  it("needs a signed-in customer", async () => {
    assert.equal((await api.call("DELETE", "/customers/me")).status, 401);
  });
});
