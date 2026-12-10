import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { buildLocalBusiness, formatJsonLd } from "../src/schema.mjs";

const example = () => JSON.parse(readFileSync(new URL("../examples/business.json", import.meta.url), "utf8"));

test("builds LocalBusiness JSON-LD from the example", () => {
  const out = buildLocalBusiness(example());
  assert.equal(out["@type"], "Florist");
  assert.deepEqual(out.address, { "@type": "PostalAddress", streetAddress: "12 Example Street", addressLocality: "Amman", addressCountry: "JO" });
  assert.deepEqual(out.geo, { "@type": "GeoCoordinates", latitude: 31.9539, longitude: 35.9106 });
  assert.equal(out.openingHoursSpecification[0].opens, "09:00");
});

test("the smallest input", () => {
  const out = buildLocalBusiness({ name: "X", address: { locality: "Amman", country: "JO" } });
  assert.deepEqual(Object.keys(out), ["@context", "@type", "name", "address"]);
  assert.equal(out["@type"], "LocalBusiness");
});

test("lists every problem at once", () => {
  assert.throws(
    () => buildLocalBusiness({
      type: "not a type", phone: "1", url: "javascript:alert(1)", address: { city: "x" },
      geo: { lat: 100, lng: 0 }, hours: [{ days: ["Funday"], opens: "9", closes: "25:00" }, null], sameAs: "x",
    }),
    (err) => {
      for (const part of ["phone", "address.city", "address.locality", "address.country", '"type"', '"name"', '"url"', '"geo"', "hours[0].days", "hours[0].opens", "hours[0].closes", "hours[1]", "sameAs"]) {
        assert.ok(err.message.includes(part), part);
      }
      return true;
    },
  );
  assert.throws(() => buildLocalBusiness([]), /JSON object/);
});

test("script output cannot be closed by a value and stays valid JSON", () => {
  const out = formatJsonLd({ name: "</script><script>alert(1)" }, { script: true });
  assert.equal(out.match(/<\/script>/g).length, 1);
  assert.equal(JSON.parse(out.split("\n").slice(1, -1).join("\n")).name, "</script><script>alert(1)");
});

test("web addresses need a scheme, two slashes and a host", () => {
  const base = { name: "X", address: { locality: "Amman", country: "JO" } };
  for (const url of ["http:example.com", "https:///x", "https://", "https:/example.com", "//example.com", "https://?q"]) {
    assert.throws(() => buildLocalBusiness({ ...base, url }), /full http or https/, url);
  }
  assert.equal(buildLocalBusiness({ ...base, url: "HTTPS://example.com/x" }).url, "HTTPS://example.com/x");
});
