/** A new merchant account proves both its inbox (an emailed code) and its number (a phone OTP). */
import "./helpers/env";

import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, it, mock } from "node:test";

import type { DecodedIdToken } from "firebase-admin/auth";

import EmailVerification from "../src/models/EmailVerification";
import Merchant from "../src/models/Merchant";
import * as email from "../src/services/email.service";
import * as firebase from "../src/services/firebase.service";
import { Api, startApp } from "./helpers/app";
import { connect, disconnect, resetDatabase } from "./helpers/db";

let api: Api;

before(async () => {
  await connect();
  api = await startApp();
});

after(async () => {
  await api.close();
  await disconnect();
});

beforeEach(async () => {
  await resetDatabase();
  process.env.RESEND_API_KEY = "re_test_unused";
});
afterEach(() => {
  mock.restoreAll();
  delete process.env.RESEND_API_KEY;
});

/** Catches outgoing emails instead of sending them; `codes` are the six digits in each. */
const inbox = () => {
  const sent = mock.method(email, "sendEmail", async (_message: email.EmailMessage) => "email-id");
  return { codes: () => sent.mock.calls.map((c) => /(\d{6})/.exec(c.arguments[0].text ?? "")?.[1]) };
};

const ADDRESS = "rina@test.local";
const PHONE = "9876543210";

/** What Firebase Admin would decode for `uid`, with the sign-in's own claims (a phone number, or a Google email). */
const firebaseToken = (uid: string, claims: Partial<DecodedIdToken>): DecodedIdToken => {
  const now = Math.floor(Date.now() / 1000);
  return {
    uid,
    sub: uid,
    aud: "test-project",
    iss: "https://securetoken.google.com/test-project",
    iat: now,
    exp: now + 3600,
    auth_time: now,
    firebase: { identities: {}, sign_in_provider: "phone" },
    ...claims,
  };
};

/** Firebase Admin decodes "otp-token" as an OTP for PHONE and "google-token" as a Google sign-in. */
const firebaseAccepts = () =>
  mock.method(firebase, "verifyFirebaseIdToken", async (idToken: string) => ({
    ok: true as const,
    decoded:
      idToken === "google-token"
        ? firebaseToken("uid-google-rina", { email: ADDRESS, email_verified: true, name: "Rina Saikia" })
        : firebaseToken("uid-phone-rina", { phone_number: `+91${PHONE}` }),
  }));

const signup = (emailCode?: string, phoneIdToken: string | undefined = "otp-token") =>
  api.call("POST", "/merchants/register", {
    body: {
      name: "Rina Saikia",
      email: ADDRESS,
      password: "shop-2026",
      phoneNumber: PHONE,
      businessTypes: ["grocery-store"],
      emailCode,
      phoneIdToken,
    },
  });
const askForCode = (to = ADDRESS) => api.call("POST", "/merchants/register/email-code", { body: { email: to } });

describe("merchant email sign-up", () => {
  it("creates nothing without the emailed code, and the account with it", async () => {
    const mail = inbox();
    firebaseAccepts();

    const none = await signup();
    assert.equal(none.status, 400);
    assert.match(none.body.message, /code/);

    assert.equal((await askForCode()).status, 200);
    const [code] = mail.codes();
    assert.match(String(code), /^\d{6}$/);

    const wrong = await signup(code === "000000" ? "111111" : "000000");
    assert.equal(wrong.status, 400);
    assert.match(wrong.body.message, /wrong/);
    assert.equal(await Merchant.countDocuments({ email: ADDRESS }), 0);

    const right = await signup(code);
    assert.equal(right.status, 201);
    const merchant = await Merchant.findOne({ email: ADDRESS }).lean();
    assert.equal(merchant?.phoneVerified, true);
    assert.equal(merchant?.phoneNumber, PHONE);
    assert.equal(await EmailVerification.countDocuments({ email: ADDRESS }), 0, "a code works once");
  });

  it("needs the phone proved by OTP too, and keeps the email code for the retry", async () => {
    const mail = inbox();
    firebaseAccepts();
    await askForCode();
    const [code] = mail.codes();

    const noPhone = await signup(code, undefined);
    assert.equal(noPhone.status, 400);
    assert.match(noPhone.body.message, /phone/);
    assert.equal(await Merchant.countDocuments(), 0);

    assert.equal((await signup(code)).status, 201, "the email code wasn't used up by the refusal");
  });

  it("locks the code after five wrong guesses", async () => {
    const mail = inbox();
    firebaseAccepts();
    await askForCode();
    const [code] = mail.codes();
    const wrong = code === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++) await signup(wrong);
    const locked = await signup(code);
    assert.equal(locked.status, 400);
    assert.match(locked.body.message, /Too many/);
  });

  it("sends at most one code a minute, and none to an address that already has an account", async () => {
    inbox();
    assert.equal((await askForCode()).status, 200);
    assert.equal((await askForCode()).status, 429);

    await Merchant.create({ name: "Old Shop", email: "old@test.local" });
    assert.equal((await askForCode("old@test.local")).status, 409);
  });

  it("answers 503 when email isn't set up, so the app can point to OTP or Google", async () => {
    delete process.env.RESEND_API_KEY;
    assert.equal((await askForCode()).status, 503);
  });
});

describe("merchant Google sign-up", () => {
  const google = (phoneIdToken?: string) =>
    api.call("POST", "/merchants/auth/google", {
      body: { idToken: "google-token", phoneNumber: PHONE, businessTypes: ["grocery-store"], phoneIdToken },
    });

  it("a new account needs its phone proved by OTP; a returning one signs straight in", async () => {
    firebaseAccepts();

    const noPhone = await google();
    assert.equal(noPhone.status, 400);
    assert.equal(await Merchant.countDocuments(), 0);

    const created = await google("otp-token");
    assert.equal(created.status, 201);
    assert.equal((await Merchant.findById(created.body.data.id).lean())?.phoneVerified, true);

    const again = await google();
    assert.equal(again.status, 200, "an existing account isn't asked again");
  });
});
