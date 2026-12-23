import { createHash } from "node:crypto";

function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value).sort().map((key) => [key, stable(value[key])])
    );
  }
  return value;
}

// Hash the complete API binding object (resource IDs, service names,
// environment values, etc.) without writing potentially sensitive values
// into GitHub Actions logs.
export function bindingSignature(bindings) {
  if (!Array.isArray(bindings)) throw new TypeError("WORKER_BINDINGS_MUST_BE_AN_ARRAY");
  return bindings
    .map((binding) => createHash("sha256").update(JSON.stringify(stable(binding))).digest("hex"))
    .sort();
}
