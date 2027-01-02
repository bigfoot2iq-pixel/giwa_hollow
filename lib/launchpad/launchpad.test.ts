import assert from "node:assert/strict";
import test from "node:test";
import { concat, keccak256, type Address, type Hex } from "viem";
import { createDbClient } from "../db/client.ts";
import { testDatabase } from "../db/testing.ts";
import { allowlistLeaf, buildAllowlist, decodeProof, encodeProof, parseWalletList } from "./allowlist.ts";
import { defaultDropTab, dropListing, dropPictures, dropTab, metadataBaseUri, normalizeArt } from "./drops.ts";
import { createDropSchema, submissionFormSchema, updateDropSchema } from "./drops-schema.ts";
import { DEFAULT_FEE, feeBps, feeOf } from "./fee.ts";
import { buildSchedule, dropState, moveStart, toDropPhases, type PhaseForm, type ScheduleForm } from "./schedule.ts";
import { earliestStart, formFromRequest, liveTime, liveTimeError, openSchedule, storeSchedule, unseenUpdates } from "./submissions.ts";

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
  assert.match(problem({ ...form(), startsAt: "" }), /first phase starts/);
});

test("schedule: every phase can be left out until later", () => {
  const off = phase({ enabled: false });
  const empty = built({ startsAt: "", phases: { 0: off, 1: off, 2: off } });
  assert.deepEqual(empty, { startTime: 0n, phases: [], allowlists: [] });
  assert.equal(dropState({ ...empty, maxSupply: 10n, totalMinted: 0n }, NOW).status, "unscheduled");
  assert.equal(dropState({ ...empty, maxSupply: 10n, totalMinted: 10n }, NOW).status, "soldout");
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

test("collections: the admin picks upcoming or open, and the contract decides sold out and ended", () => {
  assert.equal(updateDropSchema.safeParse({ status: "soldout" }).success, false);
  assert.equal(dropTab("upcoming"), "upcoming");
  assert.equal(dropTab("open", "live"), "open");
  assert.equal(dropTab("upcoming", "soldout"), "soldout");
  assert.equal(dropTab("open", "ended"), "ended");
  assert.equal(dropTab("upcoming", "ended"), "upcoming");
});

test("collections: the launchpad starts on Open only when something is open", () => {
  assert.equal(defaultDropTab(["upcoming", "ended", "open"]), "open");
  assert.equal(defaultDropTab(["soldout", "ended"]), "upcoming");
  assert.equal(defaultDropTab([]), "upcoming");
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

test("submissions: minting cannot start before the 12 hour review is over", () => {
  const at = (startsAt: number | null) => ({ ...storeSchedule(form()), startsAt });
  const limit = NOW + 12 * 3600;
  assert.match(liveTimeError(at(limit - 1), NOW) ?? "", /12 hours/);
  assert.equal(liveTimeError(at(limit), NOW), null);
  assert.match(liveTimeError(at(null), NOW) ?? "", /Pick when/);
  assert.ok(earliestStart(NOW + 1) >= limit + 1);
  assert.equal(liveTimeError(at(earliestStart(NOW + 1)), NOW + 1), null);

  // No phases means no date: nothing to check, and the collection stays Upcoming.
  const off = phase({ enabled: false });
  const none = storeSchedule({ startsAt: "2026-06-01T01:00", phases: { 0: off, 1: off, 2: off } });
  assert.equal(liveTimeError(none, NOW), null);
  assert.equal(liveTime(none), null);
});

test("submissions: the schedule survives storing, and an enabled auto_open follows it", () => {
  assert.deepEqual(openSchedule(storeSchedule(form()), form()), form());

  const info = { ...built(form()), maxSupply: 10n, totalMinted: 0n };
  const start = Number(info.startTime);
  const listing = (auto_open: boolean, now: number) => dropListing({ status: "upcoming", auto_open }, dropState(info, now));
  assert.equal(listing(true, start - 1), "upcoming");
  assert.equal(listing(true, start), "open");
  assert.equal(listing(false, start), "upcoming");
  assert.equal(dropListing({ status: "upcoming", auto_open: true }, dropState({ ...info, phases: [] }, start)), "upcoming");
  assert.equal(dropListing({ status: "upcoming", auto_open: true }, undefined), "upcoming");
});

test("submissions: access, the form and the collection are linked in D1", async () => {
  const db = createDbClient(testDatabase().d1);
  const request = {
    collection_name: "Soft Cats", symbol: "CATS", description: "Cats living on GIWA.", supply: 100, mint_price: ".5",
    launch_date: "2026-06-05T00:00:00.000Z", artwork_url: DROP.image_url, website_url: null, x_url: null, discord_url: null,
  };
  const prefilled = formFromRequest(request);
  assert.equal(prefilled.details.slug, "soft-cats");
  assert.equal(prefilled.schedule.phases[2].price, "0.5");
  // The request form does not ask for the metadata folder.
  assert.equal(submissionFormSchema.safeParse(prefilled).success, false);
  // Creators need the cover art and description an admin may leave out.
  assert.equal(
    submissionFormSchema.safeParse({ ...prefilled, details: { ...prefilled.details, description: "" }, art: { folder: `ipfs://${CID}`, suffix: ".json" } }).success,
    false,
  );
  const parsed = submissionFormSchema.parse({ ...prefilled, art: { folder: `ipfs://${CID}`, suffix: ".json" } });

  const table = () => db.from("launchpad_submissions");
  const invited = await table().insert({ wallet: wallet(1), form: prefilled }).select("*").single();
  assert.equal(invited.error, null);
  assert.equal(invited.data.status, "invited");
  assert.deepEqual(invited.data.form, prefilled);
  assert.deepEqual(invited.data.upload_roots, []);
  const claimed = await table().update({ upload_roots: ["0x1"] }).eq("id", invited.data.id).select("upload_roots").single();
  assert.deepEqual(claimed.data.upload_roots, ["0x1"]);

  const drop = await db.from("launchpad_collections").insert({ ...createDropSchema.parse(DROP), auto_open: true }).select("*").single();
  assert.equal(drop.data.auto_open, true);
  const sent = await table()
    .update({ form: parsed, status: "submitted", collection_id: drop.data.id })
    .eq("id", invited.data.id).in("status", ["invited", "changes"]).select("*").single();
  assert.deepEqual(sent.data.form, parsed);

  // Deleting the draft frees the submission to be reviewed again.
  await db.from("launchpad_collections").delete().eq("id", drop.data.id);
  const freed = await table().select("status, collection_id").eq("id", invited.data.id).single();
  assert.deepEqual(freed.data, { status: "submitted", collection_id: null });
});

test("submissions: the creator is told about each change once, and again when it is sent back again", async () => {
  const db = createDbClient(testDatabase().d1);
  const table = () => db.from("launchpad_submissions");
  const { data } = await table().insert({ wallet: wallet(1) }).select("*").single();
  const updates = async () => unseenUpdates((await table().select("status, seen_status").eq("wallet", wallet(1))).data ?? []);
  const set = (patch: object) => table().update(patch).eq("id", data.id);

  assert.deepEqual(await updates(), ["invited"]);
  await set({ status: "submitted", seen_status: "submitted" });
  assert.deepEqual(await updates(), []);
  for (let round = 0; round < 2; round++) {
    await set({ status: "changes" });
    assert.deepEqual(await updates(), ["changes"]);
    await set({ seen_status: "changes" });
    assert.deepEqual(await updates(), []);
    await set({ status: "submitted", seen_status: "submitted" });
  }
  await set({ status: "launched" });
  assert.deepEqual(await updates(), ["launched"]);
});

test("platform fee: off is zero, and only 0.01% to 10% is accepted", () => {
  const on = (percent: string) => feeBps({ on: true, percent });
  assert.equal(feeBps({ on: false, percent: "99" }), 0);
  assert.equal(on("2.5"), 250);
  assert.equal(on("0.07"), 7);
  assert.equal(on("10"), 1000);
  for (const bad of ["", "0", "10.01", "50", "-1", "1.234", "abc"]) assert.equal(on(bad), null);
  assert.equal(feeBps(DEFAULT_FEE), 1000);
  assert.equal(feeOf(0).on, false);
  assert.equal(feeBps(feeOf(725)), 725);
});

test("schedule: a start past the first end takes the phases along", () => {
  const near = moveStart(form(), "2026-06-02T11:00");
  assert.deepEqual(near.phases, form().phases);
  const far = moveStart(form(), "2026-06-05T10:00");
  assert.equal(far.phases[0].endsAt, "2026-06-05T12:00");
  assert.equal(far.phases[2].endsAt, "2026-06-06T14:00");
  built(far);
});
