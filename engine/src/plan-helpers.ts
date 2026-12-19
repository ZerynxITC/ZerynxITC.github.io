export function getServerPlanLimits() {
  return [
    { server_code: "DE", capacity: 5 },
    { server_code: "GB", capacity: 5 },
    { server_code: "US", capacity: 10 },
    { server_code: "TR", capacity: 20 }
  ];
}
export function getServerPlanQuotas() {
  return [
    { server_code: "DE", quota_gb: 100 },
    { server_code: "GB", quota_gb: 50 },
    { server_code: "US", quota_gb: 30 },
    { server_code: "TR", quota_gb: 15 }
  ];
}
export function resolveVipTypeFromDigest(digest: string): "unlimited" | "expiry_only" | null {
  if (digest === "a1a90343c964f4c58555d5ea78cf5e863d27e989646af0ce5b797904a2c2e8f9") return "unlimited";
  if (digest === "1f6a138f8629fe94feff829a4f3037c850b0260b2dbc13262816bf37926caf9e") return "expiry_only";
  return null;
}
export function extractClientUuidFromStoredProfiles(rows: Array<{ protocol?: unknown; config_uri?: unknown }>): string {
  for (const row of rows) {
    const protocol = String(row.protocol || "").toLowerCase();
    if (!protocol.startsWith("vless") && !protocol.startsWith("trojan")) continue;
    try {
      const parsed = new URL(String(row.config_uri || ""));
      if (parsed.protocol !== "vless:" && parsed.protocol !== "trojan:") continue;
      const credential = decodeURIComponent(parsed.username).toLowerCase();
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(credential)) return credential;
    } catch {}
  }
  return "";
}
