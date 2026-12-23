/** Deleting a merchant or driver account: the partner must prove it's them first. */
import "./helpers/env";

import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, it, mock } from "node:test";

import type { DecodedIdToken } from "firebase-admin/auth";

import Driver from "../src/models/Driver";
import Merchant from "../src/models/Merchant";
import * as firebase from "../src/services/firebase.service";
import { ROLES } from "../src/types/auth.types";
import { generateToken } from "../src/utils/jwt";
import { hashPassword } from "../src/utils/password";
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

beforeEach(resetDatabase);
afterEach(() => mock.restoreAll());

/** What Firebase Admin would decode from a Google sign-in `ageSeconds` ago. */
const googleSignIn = (uid: string, ageSeconds = 10): DecodedIdToken => {
  const now = Math.floor(Date.now() / 1000);
  return {
    uid,
    sub: uid,
    aud: "test-project",
    iss: "https://securetoken.google.com/test-project",
    iat: now,
    exp: now + 3600,
    auth_time: now - ageSeconds,
    email: "ravi@test.local",
    email_verified: true,
    firebase: { identities: {}, sign_in_provider: "google.com" },
  };
};

/** Makes Firebase Admin accept any token as `decoded`. */
const firebaseReturns = (decoded: DecodedIdToken) =>
  mock.method(firebase, "verifyFirebaseIdToken", async (_idToken: string) => ({ ok: true as const, decoded }));

const KINDS = [
  { label: "merchant", path: "/merchants/me", model: Merchant, role: ROLES.MERCHANT },
  { label: "driver", path: "/drivers/me", model: Driver, role: ROLES.DRIVER },
] as const;

for (const { label, path, model, role } of KINDS) {
  /** A partner of this kind, and a session token for them. */
  const makePartner = async (fields: { password?: string; firebaseUid?: string; provider?: string }) => {
    const partner = await (model as typeof Merchant).create({
      name: "Ravi Das",
      email: `ravi-${Math.random().toString(36).slice(2)}@test.local`,
      password: fields.password ? await hashPassword(fields.password) : undefined,
      firebaseUid: fields.firebaseUid,
      provider: fields.provider,
    });
    return { id: String(partner._id), token: generateToken({ id: partner._id, role }) };
  };

  const exists = (id: string) => (model as typeof Merchant).exists({ _id: id });

  describe(`DELETE ${path} needs the ${label} to prove it's them`, () => {
    it("an email account must give its password", async () => {
      const p = await makePartner({ password: "shop-2026" });
      const remove = (body?: unknown) => api.call("DELETE", path, { token: p.token, body });

      const none = await remove();
      assert.equal(none.status, 400);
      assert.equal(none.body.code, "VALIDATION_FAILED");

      const wrong = await remove({ password: "guess" });
      assert.equal(wrong.status, 403, "a wrong password is not a dead session");
      assert.equal(wrong.body.code, "INVALID_CREDENTIALS");
      assert.ok(await exists(p.id));

      const right = await remove({ password: "shop-2026" });
      assert.equal(right.status, 200);
      assert.equal(await exists(p.id), null);
    });

    it("a Google account must give a token from a sign-in in the last few minutes", async () => {
      const p = await makePartner({ firebaseUid: "uid-ravi", provider: "google" });
      const remove = () => api.call("DELETE", path, { token: p.token, body: { idToken: "google-token" } });

      firebaseReturns(googleSignIn("uid-ravi", 60 * 60));
      const stale = await remove();
      assert.equal(stale.status, 403);
      assert.match(stale.body.message, /too old/);

      mock.restoreAll();
      firebaseReturns(googleSignIn("uid-someone-else"));
      assert.equal((await remove()).status, 403, "another account's sign-in");
      assert.ok(await exists(p.id));

      mock.restoreAll();
      firebaseReturns(googleSignIn("uid-ravi"));
      assert.equal((await remove()).status, 200);
      assert.equal(await exists(p.id), null);
    });

    it("GET /me says whether there is a password, never the hash", async () => {
      const withPassword = await makePartner({ password: "shop-2026" });
      const google = await makePartner({ firebaseUid: "uid-ravi", provider: "google" });

      const a = await api.call("GET", path, { token: withPassword.token });
      assert.equal(a.body.data.hasPassword, true);
      assert.equal(a.body.data.password, undefined);
      const b = await api.call("GET", path, { token: google.token });
      assert.equal(b.body.data.hasPassword, false);
    });
  });
}
