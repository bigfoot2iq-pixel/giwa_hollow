/**
 * The whole creator launch, clicked through the real pages on the local rig:
 * request -> access -> form -> sent back -> resubmitted -> deployed -> OG and
 * public mints -> platform fee and creator earnings paid out.
 *
 * Needs the rig from the README running (hardhat node, setup-local.ts, next dev
 * on 3100), the rig's admin in the local `litvm_raffle_admin` table, and
 * playwright-core: PLAYWRIGHT_CORE=<path to its index.mjs>.
 * Run: node --experimental-strip-types scripts/e2e/launchpad-flow.mjs
 */
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { createPublicClient, createTestClient, formatEther, http, parseEther } from "viem";
import { LaunchpadCollectionABI as abi } from "../../lib/contracts/LaunchpadCollectionABI.ts";

const { chromium } = await import(process.env.PLAYWRIGHT_CORE || "playwright-core");
const env = Object.fromEntries(readFileSync(new URL(".env.e2e", import.meta.url), "utf8").trim().split("\n").map((line) => line.split(/=(.*)/s)));
const [admin, creator, minter, outsider] = env.NEXT_PUBLIC_E2E_ACCOUNTS.split(",");
const BASE = "http://localhost:3100";
const SHOTS = process.env.SHOTS;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const transport = http(env.RPC_URL);
const chain = createPublicClient({ transport });
const clock = createTestClient({ mode: "hardhat", transport });
const NAME = `Flow Test ${Date.now().toString(36)}`;
const SLUG = NAME.toLowerCase().replaceAll(" ", "-");
// ARIWA's own public metadata, so the art is real.
const METADATA = "ipfs://bafybeiaur5jmgea7fqpcetz5jy6xpdwllxk5dbfpzfogyxx2qsuj2d65ya";

const browser = await chromium.launch();
const open = new Set();
/** A browser signed in as one of the rig's wallets, optionally at another time. */
async function as(index, path, time) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
  await context.addInitScript((i) => localStorage.setItem("ariwa-e2e-account", String(i)), index);
  const page = await context.newPage();
  page.setDefaultTimeout(45_000);
  page.on("pageerror", (error) => console.log(`   ! page error on ${path}: ${error.message.slice(0, 200)}`));
  if (time) await page.clock.install({ time: time * 1000 });
  await page.goto(BASE + path, { waitUntil: "domcontentloaded" });
  open.add(page);
  return page;
}
const close = (page) => (open.delete(page), page.context().close());
const ok = (text) => console.log(`✔ ${text}`);
const shot = (page, name) => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
const button = (scope, name) => scope.getByRole("button", { name });

try {
  // 1. The creator asks for a launch.
  let page = await as(1, "/create");
  const field = (name) => page.locator(`[data-field="${name}"]`).locator("input, textarea").first();
  await page.waitForFunction((wallet) => document.querySelector('[data-field="creator_wallet"] input')?.value.toLowerCase() === wallet, creator.toLowerCase());
  await field("collection_name").fill(NAME);
  await field("symbol").fill("FLOW");
  await field("description").fill("An end-to-end test of the creator launch flow.");
  await field("supply").fill("50");
  await field("mint_price").fill("0.02");
  await field("contact_x").fill("@flowtest");
  await page.locator('[data-field="launch_date"] button').first().click();
  const panel = page.locator("div.fixed.z-\\[100\\]");
  await panel.locator("button").nth(1).click();
  await button(panel, /^15$/).click();
  await button(panel, "Done").click();
  await button(page, /Submit launch request/).click();
  await page.getByText("Request received").waitFor();
  await close(page);
  ok("creator sent the request, wallet prefilled");

  // 2. Without access the creator gets nowhere.
  page = await as(1, "/create/collection");
  await button(page, /^Sign in as/).click();
  await page.getByText("This wallet does not have access").waitFor();
  await close(page);
  ok("no access before the admin approves");

  // 3. The admin gives access from the request.
  page = await as(0, "/admin");
  await button(page.locator("tr").filter({ hasText: NAME }), "Review").click();
  const give = button(page, "Give access").last();
  await shot(page, "1-admin-request");
  await give.click();
  await button(page, "This request has access").waitFor();
  await close(page);
  ok("admin gave the requesting wallet access");

  // 4. Another wallet does not inherit it; the creator gets the prefilled form.
  page = await as(3, "/create/collection");
  await button(page, /^Sign in as/).click();
  await page.getByText("This wallet does not have access").waitFor();
  await close(page);

  page = await as(1, "/create/collection");
  await button(page, /^Sign in as/).click();
  const label = (text, scope = page) => scope.getByLabel(text, { exact: true });
  await label("Name").waitFor();
  assert.equal(await label("Name").inputValue(), NAME);
  assert.equal(await label("Supply").inputValue(), "50");
  ok("only that wallet sees the form, prefilled from the request");

  await page.getByLabel(/^Cover art/).fill("https://www.ariwa.xyz/brand/ariwa-icon.webp");
  await page.getByLabel(/^Metadata folder/).fill(METADATA);
  const phase = (name) => page.locator("fieldset").filter({ hasText: `${name} phase` }).first();
  await label("OG phase").check();
  await phase("OG").getByLabel(/^Price in/).fill("0.01");
  await phase("OG").getByLabel(/^NFTs per wallet/).fill("2");
  await phase("OG").locator("textarea").fill(minter);
  assert.match(await page.locator("main").innerText(), /minus the platform fee: 10% of each paid mint/);
  await shot(page, "2-creator-form");
  await button(page, "Send for review").click();
  await page.getByText("In review").waitFor();
  await close(page);
  ok("creator filled in the form with an OG and a public phase, and sent it");

  // 5. The admin sends it back once, the creator fixes it.
  page = await as(0, "/admin");
  const review = async () => {
    const row = page.locator("li").filter({ hasText: NAME }).filter({ hasText: "To review" });
    await row.getByRole("link", { name: "Review" }).click();
    await page.getByText("Review by").waitFor();
  };
  await review();
  await page.getByText("Something to change? Send it back").click();
  await page.getByLabel(/What should the creator change/).fill("Please use the final description.");
  await button(page, "Send back").click();
  await page.waitForURL(`${BASE}/admin`);
  await close(page);

  page = await as(1, "/create/collection");
  await button(page, /^Sign in as/).click();
  await page.getByText("Please use the final description.").waitFor();
  await page.getByLabel(/^Description/).fill("The final description.");
  await button(page, "Send for review").click();
  await page.getByText("In review").waitFor();
  await close(page);
  ok("sent back with a note, fixed and sent again");

  // 6. The admin checks it and deploys, leaving the fee alone.
  page = await as(0, "/admin");
  await review();
  assert.equal(await page.getByLabel("Charge a platform fee").isChecked(), true);
  assert.equal(await page.getByLabel(/^Percent of each paid mint/).inputValue(), "10");
  await shot(page, "3-admin-review");
  await button(page, "Deploy and publish").click();
  await page.waitForURL(/\/admin\/launchpad\/(?!submissions)/);
  const manageUrl = new URL(page.url()).pathname;
  await close(page);

  const { collections } = await fetch(`${BASE}/api/launchpad/collections`).then((response) => response.json());
  const drop = collections.find((entry) => entry.slug === SLUG);
  assert.ok(drop, "the collection is listed publicly");
  const address = drop.contract_address;
  const read = (functionName, args) => chain.readContract({ address, abi, functionName, args });
  const info = await read("launchInfo");
  const same = (a, b) => assert.equal(a.toLowerCase(), b.toLowerCase());
  same(info.owner, creator);
  const platform = async () => (await read("platformFee"));
  same((await platform())[0], admin);
  assert.equal((await platform())[1], 1000);
  assert.equal(info.maxSupply, 50n);
  assert.deepEqual(info.phases.map((entry) => entry.kind), [0, 2]);
  ok(`deployed ${address}: owner is the creator, the platform gets 10%`);

  // 7. OG phase: it opens by the clock, for the listed wallet only.
  const jump = async (time) => {
    await clock.setNextBlockTimestamp({ timestamp: BigInt(time) });
    await clock.mine({ blocks: 1 });
  };
  const ogTime = Number(info.startTime) + 60;
  await jump(ogTime);
  page = await as(3, `/launchpad/${SLUG}`, ogTime);
  await button(page, "Not on the OG list").waitFor();
  await close(page);
  page = await as(2, `/launchpad/${SLUG}`, ogTime);
  await button(page, /^Mint 1 ·/).waitFor();
  await button(page, "Mint one more").click();
  await button(page, /^Mint 2 · 0\.02 ETH/).click();
  await page.getByText("Your mint is confirmed.").waitFor();
  await shot(page, "4-og-mint");
  await close(page);
  assert.equal(await read("totalMinted"), 2n);
  assert.equal(await read("feesOwed"), parseEther("0.002"));
  ok("OG wallet minted 2 for 0.02 ETH, 0.002 ETH (10%) set aside; unlisted wallet refused");

  // 8. The admin lowers the fee for this collection only; old fees stay.
  page = await as(0, manageUrl);
  const tab = (name) => page.getByRole("tab", { name }).or(button(page, name)).first().click();
  await tab("Earnings");
  await page.getByLabel(/^Percent of each paid mint/).fill("5");
  await button(page, "Save fee").click();
  await page.getByText("Platform fee updated.").first().waitFor();
  await close(page);
  assert.equal((await platform())[1], 500);

  const publicTime = Math.max(Number(info.phases[0].endTime), Number((await chain.getBlock()).timestamp)) + 60;
  await jump(publicTime);
  page = await as(3, `/launchpad/${SLUG}`, publicTime);
  await button(page, /^Mint 1 · 0\.02 ETH/).click();
  await page.getByText("Your mint is confirmed.").waitFor();
  await close(page);
  assert.equal(await read("feesOwed"), parseEther("0.003"));
  ok("fee changed to 5%: a 0.02 ETH public mint added 0.001 ETH");

  // 9. A resale-style transfer costs nobody a fee.
  await clock.impersonateAccount({ address: outsider });
  const { createWalletClient } = await import("viem");
  const wallet = createWalletClient({ account: outsider, transport });
  const moved = await wallet.writeContract({ address, abi, functionName: "transferFrom", args: [outsider, minter, 3n], chain: null });
  await chain.waitForTransactionReceipt({ hash: moved });
  assert.equal(await read("feesOwed"), parseEther("0.003"));
  same(await read("ownerOf", [3n]), minter);
  ok("transferring an NFT adds no platform fee");

  // 10. Everyone takes out their own share.
  const contractBalance = () => chain.getBalance({ address });
  assert.equal(await contractBalance(), parseEther("0.04"));
  page = await as(1, "/create/collection");
  await button(page, /^Sign in as/).click();
  await page.getByText("0.037 ETH").first().waitFor();
  await shot(page, "5-creator-earnings");
  const beforeCreator = await chain.getBalance({ address: creator });
  await button(page, "Withdraw all").click();
  await page.getByText("Mint earnings sent.").first().waitFor();
  const gained = (await chain.getBalance({ address: creator })) - beforeCreator;
  assert.ok(gained > parseEther("0.0365") && gained <= parseEther("0.037"), formatEther(gained));
  assert.equal(await contractBalance(), parseEther("0.003"));
  await close(page);
  ok("creator withdrew 0.037 ETH; the platform's 0.003 ETH stayed");

  page = await as(0, manageUrl);
  await tab("Earnings");
  await button(page, "Collect fees").click();
  await page.getByText("Platform fees sent to your wallet.").first().waitFor();
  await shot(page, "6-admin-earnings");
  await close(page);
  assert.equal(await contractBalance(), 0n);
  assert.equal(await read("feesOwed"), 0n);
  ok("admin collected 0.003 ETH; the contract is empty");
  console.log("\nAll steps passed.");
} catch (error) {
  let i = 0;
  for (const page of open) await page.screenshot({ path: `${SHOTS ?? "."}/failed-${i++}.png`, fullPage: true }).catch(() => {});
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser.close();
}
