import assert from "node:assert/strict";
import test from "node:test";
import { mediaCandidates, parseIpfsKey, parseIpfsRef, sniffMedia } from "./ipfs.ts";

const V1 = "bafkreigiitxozyr6evd33j7g757u3cl56qtykckoi5c3bfvclhhfdjy5li";
const V0 = "QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG";
const MEDIA = "https://media.ariwa.xyz";

test("ipfs refs: every common spelling of a CID maps to one mirror key", () => {
  assert.equal(parseIpfsRef(`ipfs://${V1}`)?.key, `ipfs/${V1}`);
  assert.equal(parseIpfsRef(`ipfs://ipfs/${V1}/1.json`)?.key, `ipfs/${V1}/1.json`);
  assert.equal(parseIpfsRef(`https://gateway.pinata.cloud/ipfs/${V1}`)?.key, `ipfs/${V1}`);
  assert.equal(parseIpfsRef(`https://ipfs.io/ipfs/${V0}/images/7.png`)?.key, `ipfs/${V0}/images/7.png`);
  assert.equal(parseIpfsRef(`https://${V1}.ipfs.dweb.link/meta/2.json`)?.key, `ipfs/${V1}/meta/2.json`);
  assert.equal(parseIpfsRef(`${V1}/3.json`)?.key, `ipfs/${V1}/3.json`);
  assert.equal(parseIpfsRef(`https://gateway.pinata.cloud/ipfs/${V1}#frag`)?.key, `ipfs/${V1}`);
  // http(s) URLs are normalised the way a browser would request them.
  assert.equal(parseIpfsRef(`https://ipfs.io/ipfs/${V1}/./x`)?.key, `ipfs/${V1}/x`);
  // A trailing slash names the same object.
  assert.equal(parseIpfsRef(`https://ipfs.io/ipfs/${V1}/`)?.key, `ipfs/${V1}`);
});

test("ipfs refs: anything that is not a plain content path is left alone", () => {
  assert.equal(parseIpfsRef("https://example.com/art/1.png"), null);
  assert.equal(parseIpfsRef("/marketplace/ariwa/thumbs/1.webp"), null);
  assert.equal(parseIpfsRef("https://ipfs.io/ipfs/not-a-cid/1.png"), null);
  assert.equal(parseIpfsRef(`https://ipfs.io/ipfs/${V1}/../secret`), null);
  // Raw ipfs:// paths are not normalised by URL parsing: dot segments are refused.
  assert.equal(parseIpfsRef(`ipfs://${V1}/../x`), null);
  assert.equal(parseIpfsRef(`ipfs://${V1}/./x`), null);
  assert.equal(parseIpfsRef(`https://ipfs.io/ipfs/${V1}/a%2Fb.png`), null);
  assert.equal(parseIpfsRef(`https://ipfs.io/ipfs/${V1}?filename=x.png`), null);
  assert.equal(parseIpfsRef(`https://ipfs.io/ipns/${V1}`), null);
  assert.equal(parseIpfsRef("data:image/png;base64,AAAA"), null);
  assert.equal(parseIpfsRef(`ftp://ipfs.io/ipfs/${V1}`), null);
  assert.equal(parseIpfsRef(`https://ipfs.io/ipfs/${V1}/${"a/".repeat(10)}x`), null);
});

test("ipfs keys: the Worker accepts exactly the keys the client builds", () => {
  assert.deepEqual(parseIpfsKey(`ipfs/${V1}/1.json`), { cid: V1, path: "1.json", key: `ipfs/${V1}/1.json` });
  assert.equal(parseIpfsKey(`ipfs/${V0}`)?.key, `ipfs/${V0}`);
  assert.equal(parseIpfsKey(`ipfs/${V1}/../x`), null);
  assert.equal(parseIpfsKey(`ipns/${V1}`), null);
  assert.equal(parseIpfsKey(`ipfs/nope`), null);
  assert.equal(parseIpfsKey(""), null);
});

test("media candidates: mirror, then the filling Worker, then the original", () => {
  const original = `https://gateway.pinata.cloud/ipfs/${V1}`;
  assert.deepEqual(mediaCandidates(original, MEDIA), [
    `${MEDIA}/ipfs/${V1}`,
    `/media/ipfs/${V1}`,
    original,
  ]);
  // Trailing slash on the configured base is tolerated.
  assert.equal(mediaCandidates(original, `${MEDIA}/`)[0], `${MEDIA}/ipfs/${V1}`);
  // Resized copies come first, from the same two places.
  assert.deepEqual(mediaCandidates(original, MEDIA, undefined, true), [
    `${MEDIA}/w800/ipfs/${V1}`,
    `/media/w800/ipfs/${V1}`,
    `${MEDIA}/ipfs/${V1}`,
    `/media/ipfs/${V1}`,
    original,
  ]);
  // A raw ipfs:// URL is not loadable by a browser: fall back to a gateway.
  assert.deepEqual(mediaCandidates(`ipfs://${V1}/2.png`, MEDIA, "https://gw.example/ipfs/"), [
    `${MEDIA}/ipfs/${V1}/2.png`,
    `/media/ipfs/${V1}/2.png`,
    `https://gw.example/ipfs/${V1}/2.png`,
  ]);
  // When the mirror base is the fill route itself (local preview), no duplicates.
  assert.deepEqual(mediaCandidates(original, "/media"), [`/media/ipfs/${V1}`, original]);
});

test("media candidates: no mirror configured, or not IPFS, means the URL as-is", () => {
  const original = `https://gateway.pinata.cloud/ipfs/${V1}`;
  assert.deepEqual(mediaCandidates(original, undefined), [original]);
  assert.deepEqual(mediaCandidates(original, ""), [original]);
  assert.deepEqual(mediaCandidates("https://example.com/a.png", MEDIA), ["https://example.com/a.png"]);
  assert.deepEqual(mediaCandidates("/marketplace/ariwa/1.webp", MEDIA), ["/marketplace/ariwa/1.webp"]);
});

const bytes = (...values: (number | string)[]) =>
  new Uint8Array(values.flatMap((v) => (typeof v === "string" ? [...v].map((c) => c.charCodeAt(0)) : [v])));

test("sniffing: raster images and JSON are recognised by their bytes", () => {
  assert.equal(sniffMedia(bytes(0x89, "PNG", 0x0d, 0x0a, 0x1a, 0x0a, 0, 0)), "image/png");
  assert.equal(sniffMedia(bytes(0xff, 0xd8, 0xff, 0xe0, 0, 0)), "image/jpeg");
  assert.equal(sniffMedia(bytes("GIF89a", 0, 0)), "image/gif");
  assert.equal(sniffMedia(bytes("RIFF", 0, 0, 0, 0, "WEBPVP8 ")), "image/webp");
  assert.equal(sniffMedia(bytes(0, 0, 0, 0x1c, "ftypavif", 0, 0)), "image/avif");
  assert.equal(sniffMedia(new TextEncoder().encode('  {"name":"A","image":"ipfs://x"}\n')), "application/json");
  assert.equal(sniffMedia(new TextEncoder().encode("﻿[1,2]")), "application/json");
});

test("sniffing: markup, broken JSON and unknown bytes are refused", () => {
  assert.equal(sniffMedia(new TextEncoder().encode("<!doctype html><script>alert(1)</script>")), null);
  assert.equal(sniffMedia(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>')), null);
  assert.equal(sniffMedia(new TextEncoder().encode('{"name": ')), null);
  assert.equal(sniffMedia(bytes("RIFF", 0, 0, 0, 0, "AVI LIST")), null);
  assert.equal(sniffMedia(new Uint8Array()), null);
});
