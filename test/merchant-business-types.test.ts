/** A shop's business types: which aisles it picks from, and changing them after signup. */
import "./helpers/env";

import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

import Category from "../src/models/Category";
import Listing from "../src/models/Listing";
import Merchant from "../src/models/Merchant";
import Restaurant from "../src/models/Restaurant";
import { Api, startApp } from "./helpers/app";
import { connect, disconnect, makeListing, makeMerchant, makeProduct, resetDatabase } from "./helpers/db";

let api: Api;

before(async () => {
  await connect();
  api = await startApp();
});

after(async () => {
  await api.close();
  await disconnect();
});

/** The aisles: two built-in ones, and one an admin added. */
beforeEach(async () => {
  await resetDatabase();
  await Category.create([
    { slug: "livestock-vegetables", title: "Fresh", builtIn: true, position: 0 },
    { slug: "grocery", title: "Grocery", builtIn: true, position: 1 },
    { slug: "pet-care", title: "Pet care", builtIn: false, position: 2 },
  ]);
  await makeProduct({ productId: "fresh-rohu", category: "livestock-vegetables" });
  await makeProduct({ productId: "atta", category: "grocery" });
  await makeProduct({ productId: "dog-food", category: "pet-care" });
});

const setTypes = (token: string, businessTypes: unknown) =>
  api.call("PUT", "/merchants/me/business-types", { token, body: { businessTypes } });

const listed = async (merchantId: string, productId: string) => {
  const listing = await Listing.findOne({ merchantId }).lean();
  assert.ok(listing, `no listing of ${productId}`);
  return listing.isActive;
};

describe("GET /products/merchant/categories", () => {
  it("lists every aisle the shop's types open, with how many products are on sale", async () => {
    const meat = await makeMerchant({ businessTypes: ["meat-fish-shop"] });
    const res = await api.call("GET", "/products/merchant/categories", { token: meat.token });
    assert.equal(res.status, 200);
    assert.deepEqual(
      res.body.data.map((c: { slug: string; productCount: number }) => [c.slug, c.productCount]),
      [["livestock-vegetables", 1]],
    );

    const general = await makeMerchant({ businessTypes: ["general-store"] });
    const all = await api.call("GET", "/products/merchant/categories", { token: general.token });
    assert.deepEqual(
      all.body.data.map((c: { slug: string }) => c.slug),
      ["livestock-vegetables", "grocery", "pet-care"],
      "a general store gets the admin's own aisles too",
    );
  });
});

describe("PUT /merchants/me/business-types", () => {
  it("adds a type, and the shop can then pick from its aisle", async () => {
    const shop = await makeMerchant({ businessTypes: ["meat-fish-shop"] });
    const before = await api.call("POST", "/products/merchant/stock/atta", { token: shop.token, body: { price: 50 } });
    assert.equal(before.status, 403, "a meat shop can't list groceries");

    const res = await setTypes(shop.token, ["meat-fish-shop", "grocery-store"]);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.data.businessTypes, ["meat-fish-shop", "grocery-store"]);

    const after = await api.call("POST", "/products/merchant/stock/atta", { token: shop.token, body: { price: 50 } });
    assert.equal(after.status, 201);
  });

  it("dropping a type hides the listings in its aisle, and they stay off until the type is back", async () => {
    const shop = await makeMerchant({ businessTypes: ["meat-fish-shop", "grocery-store"] });
    await makeListing(shop.id, "atta", { price: 50, stockCount: 5 });

    const res = await setTypes(shop.token, ["meat-fish-shop"]);
    assert.equal(res.status, 200);
    assert.equal(res.body.data.hiddenListings, 1);
    assert.equal(await listed(shop.id, "atta"), false);

    const turnOn = () =>
      api.call("PATCH", "/products/merchant/stock/atta", { token: shop.token, body: { isActive: true } });
    assert.equal((await turnOn()).status, 403, "switching it back on is refused while the aisle is closed");

    await setTypes(shop.token, ["meat-fish-shop", "grocery-store"]);
    assert.equal((await turnOn()).status, 200);
    assert.equal(await listed(shop.id, "atta"), true);
  });

  it("needs at least one known type", async () => {
    const shop = await makeMerchant({ businessTypes: ["grocery-store"] });
    assert.equal((await setTypes(shop.token, [])).status, 400);
    assert.equal((await setTypes(shop.token, ["bakery"])).status, 400);
    assert.equal((await setTypes(shop.token, undefined)).status, 400);
    assert.deepEqual((await Merchant.findById(shop.id).lean())?.businessTypes, ["grocery-store"]);
  });

  it("refuses to drop Restaurant while the shop still has an open kitchen", async () => {
    const shop = await makeMerchant({ businessTypes: ["restaurant", "grocery-store"] });
    await Restaurant.create({
      restaurantId: "test-kitchen",
      name: "Test Kitchen",
      image: "/k.png",
      cuisine: "Assamese",
      rating: 4,
      prepMinutes: 20,
      priceForTwo: 300,
      merchantId: shop.id,
    });

    const res = await setTypes(shop.token, ["grocery-store"]);
    assert.equal(res.status, 409);
    assert.deepEqual((await Merchant.findById(shop.id).lean())?.businessTypes, ["restaurant", "grocery-store"]);
  });

  it("is open to a shop still under review, so a signup mistake can be fixed", async () => {
    const shop = await makeMerchant({ profileStatus: "under-review", businessTypes: ["pharmacy"] });
    assert.equal((await setTypes(shop.token, ["grocery-store"])).status, 200);
  });
});
