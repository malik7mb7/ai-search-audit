// Build schema.org LocalBusiness JSON-LD from a small input object.

const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const ADDRESS = { street: "streetAddress", locality: "addressLocality", region: "addressRegion", postalCode: "postalCode", country: "addressCountry" };
const KEYS = ["type", "name", "description", "url", "telephone", "email", "image", "priceRange", "address", "geo", "hours", "sameAs"];
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** Throws one Error that lists every problem in the input. */
export function buildLocalBusiness(input) {
  const errors = [];
  if (!isObject(input)) throw new Error("The input must be a JSON object");

  const unknown = (object, allowed, where) => {
    for (const key of Object.keys(object)) {
      if (!allowed.includes(key)) errors.push(`Unknown field "${where}${key}". Allowed: ${allowed.join(", ")}`);
    }
  };
  const text = (value, field) => {
    if (typeof value === "string" && value.trim()) return value.trim();
    errors.push(`"${field}" must be a non-empty text`);
    return undefined;
  };
  const web = (value, field) => {
    const url = text(value, field);
    // URL parsing alone accepts "http:example.com" and "https:///x".
    if (url && !(/^https?:\/\/[^/\\?#\s]/i.test(url) && URL.canParse(url))) errors.push(`"${field}" must be a full http or https address`);
    return url;
  };

  unknown(input, KEYS, "");
  const out = { "@context": "https://schema.org", "@type": "LocalBusiness" };

  if (input.type !== undefined) {
    if (typeof input.type === "string" && /^[A-Z][A-Za-z]+$/.test(input.type)) out["@type"] = input.type;
    else errors.push('"type" must be a schema.org type name such as "Florist" or "Restaurant"');
  }
  out.name = text(input.name, "name");
  for (const key of ["description", "telephone", "email", "priceRange"]) {
    if (input[key] !== undefined) out[key] = text(input[key], key);
  }
  if (input.url !== undefined) out.url = web(input.url, "url");
  if (input.image !== undefined) out.image = web(input.image, "image");

  if (!isObject(input.address)) errors.push('"address" is required and must be an object');
  else {
    unknown(input.address, Object.keys(ADDRESS), "address.");
    out.address = { "@type": "PostalAddress" };
    for (const [key, property] of Object.entries(ADDRESS)) {
      const required = key === "locality" || key === "country";
      if (input.address[key] !== undefined || required) out.address[property] = text(input.address[key], `address.${key}`);
    }
  }

  if (input.geo !== undefined) {
    const { lat, lng } = isObject(input.geo) ? input.geo : {};
    if (isObject(input.geo)) unknown(input.geo, ["lat", "lng"], "geo.");
    if (Number.isFinite(lat) && Math.abs(lat) <= 90 && Number.isFinite(lng) && Math.abs(lng) <= 180) {
      out.geo = { "@type": "GeoCoordinates", latitude: lat, longitude: lng };
    } else errors.push('"geo" needs numbers: "lat" from -90 to 90 and "lng" from -180 to 180');
  }

  if (input.hours !== undefined) {
    if (!Array.isArray(input.hours) || input.hours.length === 0) errors.push('"hours" must be a non-empty list');
    else {
      out.openingHoursSpecification = input.hours.map((slot, i) => {
        const where = `hours[${i}]`;
        if (!isObject(slot)) return void errors.push(`"${where}" must be an object`);
        unknown(slot, ["days", "opens", "closes"], `${where}.`);
        if (!Array.isArray(slot.days) || slot.days.length === 0 || !slot.days.every((d) => DAYS.includes(d))) {
          errors.push(`"${where}.days" must list day names: ${DAYS.join(", ")}`);
        }
        for (const key of ["opens", "closes"]) {
          if (typeof slot[key] !== "string" || !TIME.test(slot[key])) errors.push(`"${where}.${key}" must be a time such as "09:00"`);
        }
        return { "@type": "OpeningHoursSpecification", dayOfWeek: slot.days, opens: slot.opens, closes: slot.closes };
      });
    }
  }

  if (input.sameAs !== undefined) {
    if (!Array.isArray(input.sameAs) || input.sameAs.length === 0) errors.push('"sameAs" must be a non-empty list of addresses');
    else out.sameAs = input.sameAs.map((value, i) => web(value, `sameAs[${i}]`));
  }

  if (errors.length) throw new Error(errors.join("\n"));
  return out;
}

/** JSON text, optionally inside a script element that is safe to paste into HTML. */
export function formatJsonLd(data, { script = false } = {}) {
  const json = JSON.stringify(data, null, 2);
  if (!script) return json;
  // "<" is escaped so that a value cannot close the script element.
  return `<script type="application/ld+json">\n${json.replace(/</g, "\\u003c")}\n</script>`;
}
