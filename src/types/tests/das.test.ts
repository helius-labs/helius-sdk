import type { Asset, Ownership, Royalty, Supply } from "../das.js";
import { Interface, OwnershipModel, RoyaltyModel } from "../enums.js";

// The DAS API sends null, not an absent key, for these three fields when
// they are unset. The types have to admit the response as it arrives.
describe("DAS nullable fields", () => {
  it("accepts null royalty target, ownership delegate, and edition nonce", () => {
    const royalty: Royalty = {
      royalty_model: RoyaltyModel.CREATORS,
      target: null,
      percent: 0.05,
      basis_points: 500,
      primary_sale_happened: true,
      locked: false,
    };
    const ownership: Ownership = {
      frozen: false,
      delegated: false,
      delegate: null,
      ownership_model: OwnershipModel.SINGLE,
      owner: "owner-address",
    };
    const supply: Supply = {
      print_max_supply: 0,
      print_current_supply: 0,
      edition_nonce: null,
    };

    expect(royalty.target).toBeNull();
    expect(ownership.delegate).toBeNull();
    expect(supply.edition_nonce).toBeNull();
  });

  it("accepts a full asset shaped like a getAsset response", () => {
    const asset: Asset = {
      interface: Interface.V1_NFT,
      id: "asset-address",
      royalty: {
        royalty_model: RoyaltyModel.CREATORS,
        target: null,
        percent: 0.05,
        basis_points: 500,
        primary_sale_happened: true,
        locked: false,
      },
      ownership: {
        frozen: false,
        delegated: false,
        delegate: null,
        ownership_model: OwnershipModel.SINGLE,
        owner: "owner-address",
      },
      supply: {
        print_max_supply: 0,
        print_current_supply: 0,
        edition_nonce: null,
      },
      mutable: true,
      burnt: false,
    };

    expect(asset.royalty?.target).toBeNull();
    expect(asset.ownership.delegate).toBeNull();
    expect(asset.supply?.edition_nonce).toBeNull();
  });

  it("still accepts set values and omitted fields", () => {
    const royalty: Royalty = {
      royalty_model: RoyaltyModel.SINGLE,
      target: "target-address",
      percent: 0.05,
      basis_points: 500,
      primary_sale_happened: false,
      locked: false,
    };
    const ownership: Ownership = {
      frozen: false,
      delegated: true,
      delegate: "delegate-address",
      ownership_model: OwnershipModel.SINGLE,
      owner: "owner-address",
    };
    const supply: Supply = {
      print_max_supply: 10,
      print_current_supply: 2,
    };

    expect(royalty.target).toBe("target-address");
    expect(ownership.delegate).toBe("delegate-address");
    expect(supply.edition_nonce).toBeUndefined();
  });
});
