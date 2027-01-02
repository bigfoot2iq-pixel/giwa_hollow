import assert from "node:assert/strict";
import test from "node:test";
import { concat, keccak256, type Address, type Hex } from "viem";
import { createDbClient } from "../db/client.ts";
import { testDatabase } from "../db/testing.ts";
import { allowlistLeaf, buildAllowlist, decodeProof, encodeProof, parseWalletList } from "./allowlist.ts";
import { dropPictures, dropTab, metadataBaseUri, normalizeArt } from "./drops.ts";
import { createDropSchema, updateDropSchema } from "./drops-schema.ts";
import { buildSchedule, dropState, toDropPhases, type PhaseForm, type ScheduleForm } from "./schedule.ts";

const wallet = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Address;
const CID = "bafkreigiitxozyr6evd33j7g757u3cl56qtykckoi5c3bfvclhhfdjy5li";

const verify = (address: Address, proof: Hex[]) =>
  proof.reduce((hash, sibling) => keccak256(hash < sibling ? concat([hash, sibling]) : concat([sibling, hash])), allowlistLeaf(address));

test("allowlist: every wallet's proof leads to the root, at any list size", () => {
  for (const size of [1, 2, 3, 5, 8, 33]) {
    const { root, proofs } = buildAllowlist(Array.from({ length: size }, (_, i) => wallet(i + 1)));
    assert.equal(proofs.length, size);
    for (const entry of proofs) {
      const proof = decodeProof(encodeProof(entry.proof));
      assert.deepEqual(proof, entry.proof);
      assert.equal(verify(entry.wallet, proof), root);
    }
    assert.notEqual(verify(wallet(999), proofs[0].proof), root);
  }
});

test("allowlist: pasted text is split, deduplicated and checked", () => {
  const mixed = "0x00000000000000000000000000000000000000AB";
  const parsed = parseWalletList(`${wallet(2)}\n${wallet(1)}, ${mixed};${mixed.toLowerCase()}\n\nnope.eth`);
  assert.deepEqual(parsed.wallets, [wallet(1), wallet(2), wallet(0xab)]);
  assert.equal(parsed.duplicates, 1);
  assert.deepEqual(parsed.invalid, ["nope.eth"]);
});

const NOW = Math.floor(Date.parse("2026-06-01T00:00:00") / 1000);
const phase = (patch: Partial<PhaseForm>): PhaseForm => ({ enabled: true, endsAt: "", price: "0.01", limit: "2", wallets: "", ...patch });
const form = (patch: Partial<ScheduleForm["phases"]> = {}): ScheduleForm => ({
  startsAt: "2026-06-02T10:00",
  phases: {
    0: phase({ endsAt: "2026-06-02T12:00", wallets: wallet(1) }),
    1: phase({ endsAt: "2026-06-02T14:00", wallets: `${wallet(2)} ${wallet(3)}`, limit: "1" }),
    2: phase({ endsAt: "2026-06-03T14:00", limit: "", price: "0" }),
    ...patch,
  },
});
const built = (input: ScheduleForm) => {
  const result = buildSchedule(input, 18, NOW);
  assert.ok(!("error" in result), "error" in result ? result.error : "");
  return result;
};
const problem = (input: ScheduleForm) => {
  const result = buildSchedule(input, 18, NOW);
  assert.ok("error" in result);
  return result.error;
};

test("schedule: each phase starts exactly when the previous one ends", () => {
  const schedule = built(form());
  const phases = toDropPhases(schedule);
  assert.deepEqual(phases.map((p) => p.kind), [0, 1, 2]);
  assert.equal(phases[1].startsAt, phases[0].endsAt);
  assert.equal(phases[2].startsAt, phases[1].endsAt);
  assert.equal(phases[2].maxPerWallet, 0);
  assert.equal(schedule.allowlists.length, 2);

  const info = { ...schedule, maxSupply: 10n, totalMinted: 0n };
  const at = (now: number, minted = 0n) => dropState({ ...info, totalMinted: minted }, now);
  assert.equal(at(phases[0].startsAt - 1).status, "upcoming");
  const live = at(phases[1].startsAt);
  assert.ok(live.status === "live" && live.phase.kind === 1 && live.next?.kind === 2);
  assert.equal(at(phases[2].endsAt).status, "ended");
  assert.equal(at(phases[1].startsAt, 10n).status, "soldout");
});

test("schedule: phases can be left out, and mistakes are explained", () => {
  assert.deepEqual(built(form({ 0: phase({ enabled: false }), 1: phase({ enabled: false }) })).phases.map((p) => p.kind), [2]);
  assert.match(problem(form({ 1: phase({ endsAt: "2026-06-02T11:00", wallets: wallet(2) }) })), /Waitlist phase must end after/);
  assert.match(problem(form({ 0: phase({ endsAt: "2026-06-02T12:00" }) })), /at least one wallet/);
  assert.match(problem(form({ 0: phase({ endsAt: "2026-06-02T12:00", wallets: "0x12" }) })), /not a wallet address/);
  assert.match(problem(form({ 0: phase({ endsAt: "2026-06-02T12:00", wallets: wallet(1), limit: "0" }) })), /how many NFTs/);
  assert.match(problem(form({ 2: phase({ endsAt: "2026-06-03T14:00", price: "-1" }) })), /valid Public price/);
  const off = phase({ enabled: false });
  assert.match(problem(form({ 0: off, 1: off, 2: off })), /at least one phase/);
  assert.match(problem({ ...form(), startsAt: "" }), /first phase starts/);
});

const DROP = {
  slug: "Soft-Cats", name: "Soft Cats", symbol: "CATS", description: "Cats.", image_url: `https://ipfs.io/ipfs/${CID}/1.png`,
  banner_url: "", gallery_1_url: "", gallery_2_url: `https://ipfs.io/ipfs/${CID}/2.png`, gallery_3_url: null, gallery_4_url: null, website_url: "softcats.xyz", x_url: null, discord_url: null, telegram_url: null,
};

test("collections: input is normalised and unsafe links are refused", () => {
  const drop = createDropSchema.parse(DROP);
  assert.equal(drop.slug, "soft-cats");
  assert.equal(drop.image_url, `ipfs://${CID}/1.png`);
  assert.equal(drop.banner_url, null);
  assert.equal(drop.website_url, "https://softcats.xyz/");
  assert.equal(createDropSchema.safeParse({ ...DROP, slug: "request" }).success, false);
  assert.equal(createDropSchema.safeParse({ ...DROP, x_url: "javascript:alert(1)" }).success, false);
  assert.equal(updateDropSchema.safeParse({}).success, false);
  assert.equal(updateDropSchema.safeParse({ contract_address: "0x12" }).success, false);
  assert.equal(normalizeArt("ipfs://nope"), null);
  assert.equal(metadataBaseUri(`ipfs://${CID}/`), `ipfs://${CID}/`);
  assert.equal(metadataBaseUri("https://example.com/meta/"), null);
});

test("collections: description and cover art are optional, bad links are still refused", () => {
  const blank = createDropSchema.parse({ ...DROP, symbol: "", description: "", image_url: "" });
  assert.equal(blank.symbol, "");
  assert.equal(blank.description, "");
  assert.equal(blank.image_url, "");
  const empty = createDropSchema.parse({ ...DROP, description: null, image_url: null });
  assert.equal(empty.description, "");
  assert.equal(empty.image_url, "");
  assert.equal(createDropSchema.safeParse({ ...DROP, image_url: "not a link" }).success, false);
  const https = createDropSchema.parse({ ...DROP, image_url: "https://example.com/cover.png" });
  assert.equal(https.image_url, "https://example.com/cover.png");
  assert.equal(createDropSchema.safeParse({ ...DROP, description: "x".repeat(2001) }).success, false);
});

test("collections: the artwork frame shows the admin's pictures, or the cover without any", () => {
  const drop = createDropSchema.parse(DROP);
  assert.deepEqual(dropPictures(drop), [`ipfs://${CID}/2.png`]);
  assert.deepEqual(dropPictures({ ...drop, gallery_2_url: null }), [drop.image_url]);
  assert.equal(createDropSchema.safeParse({ ...DROP, gallery_1_url: "javascript:alert(1)" }).success, false);
  // An edit to something else leaves the pictures alone.
  assert.deepEqual(updateDropSchema.parse({ name: "Cats" }), { name: "Cats" });
});

test("collections: the admin picks upcoming or open, and the supply decides sold out", () => {
  assert.equal(updateDropSchema.safeParse({ status: "soldout" }).success, false);
  assert.equal(dropTab("upcoming"), "upcoming");
  assert.equal(dropTab("open", { totalMinted: 9n, maxSupply: 10n }), "open");
  assert.equal(dropTab("upcoming", { totalMinted: 10n, maxSupply: 10n }), "soldout");
});

test("collections: stored in D1 with a unique page link; allowlist uploads can repeat", async () => {
  const db = createDbClient(testDatabase().d1);
  const row = createDropSchema.parse(DROP);
  const { data, error } = await db.from("launchpad_collections").insert(row).select("*").single();
  assert.equal(error, null);
  assert.equal(data.published, true);
  assert.equal(data.contract_address, null);
  assert.equal(data.status, "upcoming");
  const opened = await db.from("launchpad_collections").update(updateDropSchema.parse({ status: "open" })).eq("id", data.id).select("*").single();
  assert.equal(opened.data.status, "open");
  assert.equal((await db.from("launchpad_collections").insert(row).select("*").single()).error?.code, "23505");

  const { root, proofs } = buildAllowlist([wallet(1), wallet(2)]);
  const rows = proofs.map((entry) => ({ root, wallet: entry.wallet, proof: encodeProof(entry.proof) }));
  const upload = () => db.from("launchpad_allowlist").upsert(rows, { onConflict: "root,wallet", ignoreDuplicates: true });
  assert.equal((await upload()).error, null);
  assert.equal((await upload()).error, null);
  const saved = await db.from("launchpad_allowlist").select("wallet").eq("root", root).order("wallet");
  assert.deepEqual(saved.data?.map((entry) => entry.wallet), [wallet(1), wallet(2)]);
});
